import { UserDetailsDocument } from "@ryot/generated/graphql/backend/graphql";
import {
	getAuthorizationCookie,
	serverGqlService,
} from "~/lib/utilities.server";

function playerConfig() {
	const service = process.env.RYOT_PLAYER_SERVICE_URL;
	const key = process.env.RYOT_PLAYER_INTERNAL_KEY;
	if (!service || !key || key.length < 32) return null;
	try {
		const url = new URL(service);
		if (
			!["http:", "https:"].includes(url.protocol) ||
			url.username ||
			url.password ||
			url.search ||
			url.hash
		)
			return null;
		return { url, key };
	} catch {
		return null;
	}
}

export const getPlayerServiceAvailable = () => playerConfig() !== null;

export async function getPlayerAccount(request: Request, expected?: string) {
	const cookie = getAuthorizationCookie(request);
	if (!cookie) return null;
	const headers = { Authorization: `Bearer ${cookie}` };
	const result = await serverGqlService
		.request(UserDetailsDocument, undefined, headers)
		.catch(() => null);
	const user = result?.userDetails;
	if (
		user?.__typename !== "UserDetails" ||
		user.isDisabled ||
		user.accessLinkId ||
		(expected !== undefined && user.id !== expected)
	)
		return null;
	return { id: user.id, headers };
}

export async function callPlayerService(
	request: Request,
	userId: string,
	path: string,
	options: { method?: string; body?: object; stream?: boolean } = {},
) {
	const config = playerConfig();
	if (!config) return new Response(null, { status: 503 });
	const target = new URL(config.url);
	target.pathname = `${target.pathname.replace(/\/$/, "")}${path}`;
	const headers = new Headers({
		"X-Player-Key": config.key,
		"X-Ryot-User-Id": userId,
	});
	const range = request.headers.get("Range");
	if (options.stream && range) headers.set("Range", range);
	if (options.body) headers.set("Content-Type", "application/json");
	const signal = options.stream
		? request.signal
		: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
	return fetch(target, {
		method: options.method ?? "GET",
		headers,
		body: options.body ? JSON.stringify(options.body) : undefined,
		redirect: "error",
		signal,
	}).catch(() => new Response(null, { status: 503 }));
}

export async function readPlayerJson(request: Request, maxBodyBytes: number) {
	const reader = request.body?.getReader();
	if (!reader) return { value: null, tooLarge: false };
	const decoder = new TextDecoder();
	let size = 0;
	let text = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBodyBytes) {
				await reader.cancel();
				return { value: null, tooLarge: true };
			}
			text += decoder.decode(value, { stream: true });
		}
		return {
			value: JSON.parse(text + decoder.decode()) as unknown,
			tooLarge: false,
		};
	} catch {
		return { value: null, tooLarge: false };
	} finally {
		reader.releaseLock();
	}
}

export const playerJson = (value: object, status = 200) =>
	Response.json(value, {
		status,
		headers: {
			"Cache-Control": "private, no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});

export const isPlayerJson = (request: Request) =>
	request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ===
	"application/json";
