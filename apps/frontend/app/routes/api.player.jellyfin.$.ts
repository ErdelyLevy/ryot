import {
	MediaLot,
	MediaSource,
	MetadataDetailsDocument,
} from "@ryot/generated/graphql/backend/graphql";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";
import { playerEpisodeSchema } from "~/lib/player/episode";
import {
	jellyfinAudioInput,
	jellyfinMediaContentType,
	jellyfinStreamSchema,
	jellyfinStreamSource,
} from "~/lib/player/jellyfin-stream";
import {
	callPlayerService,
	getPlayerAccount,
	getPlayerServiceAvailable,
	isPlayerJson,
	playerJson,
	readPlayerJson,
} from "~/lib/player-service.server";
import { serverGqlService } from "~/lib/utilities.server";

const credentials = z.object({
	username: z.string().trim().min(1).max(128),
	password: z.string().max(512),
});
const opaqueId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const searchInput = z.object({
	metadataId: opaqueId,
	episode: playerEpisodeSchema,
});
const playInput = z.object({
	selectionId: opaqueId,
	variantId: opaqueId.optional(),
});
const variantList = z.object({
	truncated: z.boolean(),
	variants: z
		.array(
			z.object({
				id: opaqueId,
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
const link = z.object({
	linked: z.boolean(),
	username: z.string().max(128).optional(),
});
const items = z.object({
	searchLimited: z.boolean().optional(),
	items: z
		.array(
			z.object({
				id: opaqueId,
				title: z.string().max(512),
				detail: z.string().max(512).optional(),
			}),
		)
		.max(100),
});
const kindLots = {
	movie: MediaLot.Movie,
	show: MediaLot.Show,
	anime: MediaLot.Anime,
};
const origins: Partial<Record<MediaSource, string>> = {
	[MediaSource.Tmdb]: "Tmdb",
	[MediaSource.Myanimelist]: "Mal",
	[MediaSource.Anilist]: "AniList",
};

function upstreamError(status: number, op: string) {
	if (op === "link" && status === 401)
		return playerJson(
			{ error: "Jellyfin rejected the username or password." },
			401,
		);
	if (status === 401 || status === 403)
		return playerJson(
			{
				error:
					"Access to this Jellyfin source is unavailable. Check your account connection.",
			},
			403,
		);
	if (status === 404 || status === 410)
		return playerJson(
			{ error: "The source has expired or is unavailable. Search again." },
			404,
		);
	if (status === 422 || status === 415)
		return playerJson(
			{ error: "This version has no stream available for the browser." },
			422,
		);
	if (status === 429)
		return playerJson(
			{ error: "Too many requests. Try again later." },
			429,
		);
	return playerJson({ error: "The Player service is temporarily unavailable." }, 503);
}

export async function loader({ request, params }: LoaderFunctionArgs) {
	if (!getPlayerServiceAvailable()) return new Response(null, { status: 404 });
	const path = params["*"];
	const media = /^stream\/([\w-]{32})\/([\w.-]{1,128})$/.exec(path ?? "");
	if (media && media[0] === path) {
		const contentTypePattern = jellyfinMediaContentType(media[2]);
		if (!contentTypePattern || new URL(request.url).search)
			return new Response(null, { status: 404 });
		const account = await getPlayerAccount(request);
		if (!account) return new Response(null, { status: 401 });
		const upstream = await callPlayerService(
			request,
			account.id,
			`/v1/${path}`,
			{
				method: request.method === "HEAD" ? "HEAD" : "GET",
				stream: true,
			},
		);
		const contentType = upstream.headers.get("Content-Type") ?? "";
		if (
			upstream.ok &&
			!contentTypePattern.test(contentType)
		) {
			await upstream.body?.cancel();
			return new Response(null, { status: 502 });
		}
		const headers = new Headers({
			"Cache-Control": "private, no-store",
			"X-Content-Type-Options": "nosniff",
		});
		for (const name of [
			"Content-Type",
			"Content-Length",
			"Content-Range",
			"Accept-Ranges",
		]) {
			const value = upstream.headers.get(name);
			if (value) headers.set(name, value);
		}
		if (upstream.status >= 400) {
			await upstream.body?.cancel();
			headers.delete("Content-Length");
			return new Response(null, { status: upstream.status, headers });
		}
		return new Response(upstream.body, { status: upstream.status, headers });
	}
	if (path !== "link") return new Response(null, { status: 404 });
	const expected = request.headers.get("X-Ryot-Player-Owner");
	const account = expected ? await getPlayerAccount(request, expected) : null;
	if (!account) return playerJson({ error: "Your Ryot session has changed." }, 403);
	const upstream = await callPlayerService(request, account.id, "/v1/link");
	if (upstream.status === 503) {
		const result = await upstream.json().catch(() => null);
		if (result?.code === "not_configured")
			return playerJson({ linked: false, configured: false });
	}
	if (!upstream.ok) return upstreamError(upstream.status, "read");
	const value = link.safeParse(await upstream.json().catch(() => null));
	return value.success ? playerJson(value.data) : upstreamError(502, "read");
}

export async function action({ request, params }: ActionFunctionArgs) {
	if (!getPlayerServiceAvailable()) return new Response(null, { status: 404 });
	const op = params["*"];
	const streamAction = /^stream\/([\w-]{32})\/(audio|stop)$/.exec(op ?? "");
	const valid =
		(request.method === "POST" &&
			(["link", "search", "variants", "play"].includes(op ?? "") ||
				(streamAction !== null && streamAction[0] === op))) ||
		(request.method === "DELETE" && op === "link");
	if (!valid) return new Response(null, { status: 405 });
	const expected = request.headers.get("X-Ryot-Player-Owner");
	const account =
		expected && request.headers.get("origin") === new URL(request.url).origin
			? await getPlayerAccount(request, expected)
			: null;
	if (!account) return playerJson({ error: "Your Ryot session has changed." }, 403);

	if (request.method === "DELETE") {
		const upstream = await callPlayerService(request, account.id, "/v1/link", {
			method: "DELETE",
		});
		return upstream.ok
			? playerJson({ linked: false })
			: upstreamError(upstream.status, "unlink");
	}
	if (!isPlayerJson(request)) return new Response(null, { status: 415 });
	const body = await readPlayerJson(request, 8_192);
	if (body.tooLarge) return new Response(null, { status: 413 });
	if (streamAction) {
		if (new URL(request.url).search) return new Response(null, { status: 400 });
		const operation = streamAction[2];
		const input = (operation === "audio" ? jellyfinAudioInput : z.object({}).strict()).safeParse(body.value);
		if (!input.success) return new Response(null, { status: 400 });
		const upstream = await callPlayerService(request, account.id, `/v1/${streamAction[0]}`, {
			method: "POST",
			body: input.data,
		});
		if (!upstream.ok) return upstreamError(upstream.status, operation);
		if (operation === "stop") return playerJson({ stopped: true });
		const value = jellyfinStreamSchema.safeParse(await upstream.json().catch(() => null));
		return value.success ? playerJson(jellyfinStreamSource(value.data)) : upstreamError(502, operation);
	}
	if (op === "link") {
		const input = credentials.safeParse(body.value);
		if (!input.success)
			return playerJson({ error: "Check your Jellyfin username and password." }, 400);
		const upstream = await callPlayerService(request, account.id, "/v1/link", {
			method: "POST",
			body: input.data,
		});
		if (!upstream.ok) return upstreamError(upstream.status, "link");
		const value = link.safeParse(await upstream.json().catch(() => null));
		return value.success ? playerJson(value.data) : upstreamError(502, "link");
	}
	if (op === "search") {
		const input = searchInput.safeParse(body.value);
		if (!input.success) return new Response(null, { status: 400 });
		const { metadataId, episode } = input.data;
		const result = await serverGqlService
			.request(MetadataDetailsDocument, { metadataId }, account.headers)
			.catch(() => null);
		const metadata = result?.metadataDetails.response;
		if (!metadata || metadata.lot !== kindLots[episode.kind])
			return new Response(null, { status: 404 });
		if (
			episode.kind === "show" &&
			!metadata.showSpecifics?.seasons.some(
				(season) =>
					season.seasonNumber === episode.season &&
					season.episodes.some(
						(item) => item.episodeNumber === episode.episode,
					),
			)
		)
			return new Response(null, { status: 404 });
		if (
			episode.kind === "anime" &&
			metadata.animeSpecifics?.episodes &&
			episode.episode > metadata.animeSpecifics.episodes
		)
			return new Response(null, { status: 404 });
		const provider = origins[metadata.source];
		const upstream = await callPlayerService(
			request,
			account.id,
			"/v1/search",
			{
				method: "POST",
				body: {
					metadataId,
					title: metadata.title,
					year: metadata.publishYear ?? undefined,
					...episode,
					providerIds: provider
						? { [provider]: metadata.identifier }
						: undefined,
				},
			},
		);
		if (!upstream.ok) return upstreamError(upstream.status, "search");
		const value = items.safeParse(await upstream.json().catch(() => null));
		return value.success
			? playerJson(value.data)
			: upstreamError(502, "search");
	}
	const input = playInput.safeParse(body.value);
	if (!input.success) return new Response(null, { status: 400 });
	if (op === "variants") {
		const upstream = await callPlayerService(
			request,
			account.id,
			"/v1/variants",
			{
				method: "POST",
				body: { selectionId: input.data.selectionId },
			},
		);
		if (!upstream.ok) return upstreamError(upstream.status, "variants");
		const value = variantList.safeParse(
			await upstream.json().catch(() => null),
		);
		return value.success
			? playerJson(value.data)
			: upstreamError(502, "variants");
	}
	const upstream = await callPlayerService(request, account.id, "/v1/play", {
		method: "POST",
		body: input.data,
	});
	if (upstream.status === 422) {
		const payload = await upstream.json().catch(() => null);
		const explanations: Record<string, string> = {
			NO_MEDIA_SOURCE:
				"There is no available Jellyfin video file for this version.",
			UNSUPPORTED_CONTAINER:
				"Only MP4 containers are currently supported. Choose another file.",
			UNSUPPORTED_VIDEO:
				"Only H.264 video is currently supported in MP4. Choose another file.",
			UNSUPPORTED_AUDIO:
				"Only AAC audio is currently supported in MP4. Choose another file.",
			DIRECT_PLAY_UNAVAILABLE:
				"Jellyfin does not allow direct playback of this file.",
		};
		const code = typeof payload?.code === "string" ? payload.code : "";
		return playerJson(
			{
				error: Object.hasOwn(explanations, code)
					? explanations[code]
					: "No compatible stream is available for this version.",
			},
			422,
		);
	}
	if (!upstream.ok) return upstreamError(upstream.status, "play");
	const value = jellyfinStreamSchema.safeParse(await upstream.json().catch(() => null));
	if (!value.success) return upstreamError(502, "play");
	return playerJson(jellyfinStreamSource(value.data));
}
