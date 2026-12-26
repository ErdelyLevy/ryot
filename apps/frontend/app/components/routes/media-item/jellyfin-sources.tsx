import {
	Alert,
	Button,
	Group,
	PasswordInput,
	Stack,
	Text,
	TextInput,
} from "@mantine/core";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { PlayerEpisode } from "~/lib/player/episode";
import {
	type JellyfinSource,
	jellyfinStreamSchema,
	jellyfinStreamSource,
} from "~/lib/player/jellyfin-stream";

type Props = {
	ownerId: string;
	metadataId: string;
	episode: PlayerEpisode;
	onSelect: (source: JellyfinSource) => void;
};

const linkSchema = z.object({
	linked: z.boolean(),
	configured: z.literal(false).optional(),
	username: z.string().optional(),
});
const searchSchema = z.object({
	searchLimited: z.boolean().optional(),
	items: z.array(
		z.object({
			id: z.string(),
			title: z.string(),
			detail: z.string().optional(),
		}),
	),
});
const sourceSchema = jellyfinStreamSchema.transform(jellyfinStreamSource);
const variantsSchema = z.object({
	truncated: z.boolean(),
	variants: z
		.array(
			z.object({
				id: z.string().min(1).max(128),
				label: z.string().min(1).max(128),
				playable: z.boolean(),
				reason: z
					.enum([
						"NO_MEDIA_SOURCE",
						"UNSUPPORTED_CONTAINER",
						"UNSUPPORTED_VIDEO",
						"UNSUPPORTED_AUDIO",
						"DIRECT_PLAY_UNAVAILABLE",
					])
					.optional(),
			}),
		)
		.max(32),
});

const variantReason: Record<string, string> = {
	NO_MEDIA_SOURCE: "The video file is unavailable.",
	UNSUPPORTED_CONTAINER: "Only MP4 containers are supported.",
	UNSUPPORTED_VIDEO: "Only H.264 video is supported.",
	UNSUPPORTED_AUDIO: "Only AAC audio is supported.",
	DIRECT_PLAY_UNAVAILABLE: "Direct playback is unavailable.",
};

async function requestJellyfin<Result>(
	ownerId: string,
	path: "link" | "search" | "variants" | "play",
	schema: z.ZodType<Result>,
	options: {
		method?: "GET" | "POST" | "DELETE";
		body?: object;
		signal: AbortSignal;
	},
) {
	const response = await fetch(`/api/player/jellyfin/${path}`, {
		cache: "no-store",
		headers: {
			"X-Ryot-Player-Owner": ownerId,
			...(options.body ? { "Content-Type": "application/json" } : {}),
		},
		method: options.method,
		body: options.body ? JSON.stringify(options.body) : undefined,
		signal: options.signal,
	});
	const result = await response.json().catch(() => null);
	if (!response.ok) {
		switch (response.status) {
			case 401:
			case 403:
				throw new Error(
					path === "link" && options.method === "POST"
						? "Could not link the account. Check your Ryot session and Jellyfin credentials."
						: "Jellyfin access is unavailable. Check your session and account connection.",
				);
			case 404:
				throw new Error("The source is unavailable. Refresh the search results.");
			case 422:
				throw new Error(
					typeof result?.error === "string" && result.error.length <= 256
						? result.error
						: "This version currently requires a compatible MP4 for direct playback.",
				);
			default:
				throw new Error("The Jellyfin request failed.");
		}
	}
	const parsed = schema.safeParse(result);
	if (!parsed.success) throw new Error("Jellyfin returned an unexpected response.");
	return parsed.data;
}

function message(error: unknown) {
	return error instanceof Error
		? error.message
		: "Could not connect to Jellyfin.";
}

export function JellyfinSources({
	ownerId,
	metadataId,
	episode,
	onSelect,
}: Props) {
	const [link, setLink] = useState<z.infer<typeof linkSchema> | null>(null);
	const [items, setItems] = useState<z.infer<typeof searchSchema>["items"]>([]);
	const [status, setStatus] = useState<"loading" | "ready" | "error">(
		"loading",
	);
	const [linkRevision, setLinkRevision] = useState(0);
	const [searchRevision, setSearchRevision] = useState(0);
	const [searching, setSearching] = useState(false);
	const [searchLimited, setSearchLimited] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState<string | null>(null);
	const [filter, setFilter] = useState("");
	const [versions, setVersions] = useState<{
		selectionId: string;
		items: z.infer<typeof variantsSchema>["variants"];
		truncated: boolean;
	} | null>(null);
	const activeAction = useRef<AbortController | null>(null);

	useEffect(() => () => activeAction.current?.abort(), []);

	useEffect(() => {
		const controller = new AbortController();
		void requestJellyfin(ownerId, "link", linkSchema, {
			signal: controller.signal,
		})
			.then((result) => {
				if (controller.signal.aborted) return;
				setLink(result);
				setSearching(result.linked);
				setStatus("ready");
			})
			.catch((reason) => {
				if (controller.signal.aborted) return;
				setStatus("error");
				setError(message(reason));
			});
		return () => controller.abort();
	}, [ownerId, linkRevision]);

	useEffect(() => {
		if (!link?.linked) return;
		const controller = new AbortController();
		void requestJellyfin(ownerId, "search", searchSchema, {
			method: "POST",
			body: { metadataId, episode },
			signal: controller.signal,
		})
			.then((result) => {
				if (controller.signal.aborted) return;
				setItems(result.items);
				setSearchLimited(result.searchLimited ?? false);
			})
			.catch((reason) => {
				if (!controller.signal.aborted) setError(message(reason));
			})
			.finally(() => {
				if (!controller.signal.aborted) setSearching(false);
			});
		return () => controller.abort();
	}, [ownerId, metadataId, episode, link?.linked, searchRevision]);

	const run = async (
		operation: string,
		work: (signal: AbortSignal) => Promise<void>,
	) => {
		if (activeAction.current) return;
		const controller = new AbortController();
		activeAction.current = controller;
		setError(null);
		setPending(operation);
		try {
			await work(controller.signal);
		} catch (reason) {
			if (!controller.signal.aborted) setError(message(reason));
		} finally {
			activeAction.current = null;
			if (!controller.signal.aborted) setPending(null);
		}
	};

	const login = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const fields = event.currentTarget.elements;
		const usernameField = fields.namedItem("username");
		const passwordField = fields.namedItem("password");
		if (
			!(usernameField instanceof HTMLInputElement) ||
			!(passwordField instanceof HTMLInputElement)
		)
			return;
		const username = usernameField.value.trim();
		const password = passwordField.value;
		passwordField.value = "";
		if (!username || !password) return;
		void run("link", async (signal) => {
			const result = await requestJellyfin(ownerId, "link", linkSchema, {
				method: "POST",
				body: { username, password },
				signal,
			});
			if (signal.aborted) return;
			setLink(result);
			setSearching(result.linked);
		});
	};

	const unlink = () => {
		void run("unlink", async (signal) => {
			const result = await requestJellyfin(ownerId, "link", linkSchema, {
				method: "DELETE",
				signal,
			});
			if (signal.aborted) return;
			setLink(result);
			setItems([]);
			setSearchLimited(false);
			setVersions(null);
			setFilter("");
		});
	};

	const play = async (
		selectionId: string,
		variantId: string,
		signal: AbortSignal,
	) => {
		const source = await requestJellyfin(ownerId, "play", sourceSchema, {
			method: "POST",
			body: { selectionId, variantId },
			signal,
		});
		if (signal.aborted) return;
		onSelect(source);
	};

	const select = (selectionId: string) => {
		void run(`play:${selectionId}`, async (signal) => {
			const result = await requestJellyfin(
				ownerId,
				"variants",
				variantsSchema,
				{
					method: "POST",
					body: { selectionId },
					signal,
				},
			);
			if (signal.aborted) return;
			if (!result.variants.length)
				throw new Error(
					"There is no available Jellyfin video file for this version.",
				);
			if (result.variants.length === 1) {
				const variant = result.variants[0];
				if (!variant.playable)
					throw new Error(
						variantReason[variant.reason ?? ""] ??
							"No compatible stream is available for this version.",
					);
				await play(selectionId, variant.id, signal);
			} else {
				setVersions({
					selectionId,
					items: result.variants,
					truncated: result.truncated,
				});
			}
		});
	};
	const selectVersion = (variantId: string) => {
		if (!versions) return;
		void run(`variant:${variantId}`, (signal) =>
			play(versions.selectionId, variantId, signal),
		);
	};

	const filtered = items.filter(({ title, detail }) =>
		[title, detail].some((value) =>
			value?.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
		),
	);
	if (status === "ready" && link?.configured === false) return null;

	return (
		<Stack gap="sm">
			{error ? <Alert color="red">{error}</Alert> : null}
			{status === "loading" ? (
				<Text size="sm" role="status">
					Checking Jellyfin account…
				</Text>
			) : null}
			{status === "error" ? (
				<Button
					size="xs"
					variant="default"
					onClick={() => {
						setError(null);
						setStatus("loading");
						setLinkRevision((value) => value + 1);
					}}
				>
					Retry connection
				</Button>
			) : null}
			{status === "ready" && !link?.linked ? (
				<form onSubmit={login} autoComplete="off">
					<Stack gap="xs">
						<TextInput
							name="username"
							label="Jellyfin username"
							required
							maxLength={128}
							disabled={pending !== null}
						/>
						<PasswordInput
							name="password"
							label="Jellyfin password"
							required
							maxLength={512}
							autoComplete="off"
							disabled={pending !== null}
						/>
						<Button type="submit" size="xs" loading={pending === "link"}>
							Link account
						</Button>
					</Stack>
				</form>
			) : null}
			{link?.linked ? (
				<>
					<Group justify="space-between">
						<Text size="sm">
							Jellyfin{link.username ? ` · ${link.username}` : ""}
						</Text>
						<Button
							size="xs"
							variant="subtle"
							loading={pending === "unlink"}
							disabled={pending !== null && pending !== "unlink"}
							onClick={unlink}
						>
							Unlink account
						</Button>
					</Group>
					{!versions ? (
						<Text size="xs" c="dimmed">
							Selecting a different file resets the playback position and watched time.
						</Text>
					) : null}
					{searching ? (
						<Text size="sm" role="status">
							Searching the Jellyfin library…
						</Text>
					) : null}
					{searchLimited && !searching ? (
						<Text size="xs" c="dimmed">
							Search results are incomplete. Some matches may be missing.
						</Text>
					) : null}
					{!versions && items.length > 1 ? (
						<TextInput
							size="xs"
							label="Filter Jellyfin results"
							value={filter}
							onChange={(event) => setFilter(event.currentTarget.value)}
						/>
					) : null}
					{versions ? (
						<Stack gap="xs">
							<Text size="sm" fw={500}>
								Select a version
							</Text>
							<Text size="xs" c="dimmed">
								Changing the version resets the playback position and watched time.
							</Text>
							{versions.truncated ? (
								<Text size="xs" c="dimmed">
									Showing the first 32 versions.
								</Text>
							) : null}
							{versions.items.map((variant) => (
								<Group key={variant.id} justify="space-between" wrap="nowrap">
									<div>
										<Text size="sm">{variant.label}</Text>
										{!variant.playable ? (
											<Text size="xs" c="dimmed">
												{variantReason[variant.reason ?? ""] ??
													"Incompatible format."}
											</Text>
										) : null}
									</div>
									<Button
										size="xs"
										variant="light"
										aria-label={`Select version ${variant.label}`}
										disabled={!variant.playable || pending !== null}
										loading={pending === `variant:${variant.id}`}
										onClick={() => selectVersion(variant.id)}
									>
										Select
									</Button>
								</Group>
							))}
							<Button
								size="xs"
								variant="default"
								disabled={pending !== null}
								onClick={() => {
									setVersions(null);
									setError(null);
								}}
							>
								Back to results
							</Button>
						</Stack>
					) : (
						filtered.map((item) => (
							<Group key={item.id} justify="space-between" wrap="nowrap">
								<div>
									<Text size="sm" fw={500}>
										{item.title}
									</Text>
									{item.detail ? (
										<Text size="xs" c="dimmed">
											{item.detail}
										</Text>
									) : null}
								</div>
								<Button
									size="xs"
									variant="light"
									aria-label={`Select ${item.title}`}
									loading={pending === `play:${item.id}`}
									disabled={pending !== null && pending !== `play:${item.id}`}
									onClick={() => select(item.id)}
								>
									Select
								</Button>
							</Group>
						))
					)}
					{!versions && !searching && filtered.length === 0 && !error ? (
						<Text size="sm" c="dimmed">
							{items.length > 0
								? "No results match the filter."
								: "No matching result in your Jellyfin library."}
						</Text>
					) : null}
					{!versions ? (
						<Button
							size="xs"
							variant="default"
							disabled={pending !== null || searching}
							onClick={() => {
								setError(null);
								setSearching(true);
								setItems([]);
								setSearchRevision((value) => value + 1);
							}}
						>
							Retry search
						</Button>
					) : null}
				</>
			) : null}
		</Stack>
	);
}
