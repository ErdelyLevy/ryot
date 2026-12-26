import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createJellyfin, safeId, ServiceError } from "./jellyfin.mjs";
import { createHlsSession, prepareHls, segmentParams } from "./jellyfin-hls.mjs";
import { createLinkStore, encryptionKey } from "./link-store.mjs";
import { createSelectionStore, createTorznab, publicMagnet, TorznabError } from "./torznab.mjs";
import { createJacred } from "./jacred.mjs";

const internal = process.env.RYOT_PLAYER_INTERNAL_KEY;
if (!internal || internal.length < 32) throw new Error("RYOT_PLAYER_INTERNAL_KEY must be at least 32 characters");
const trusted = Buffer.from(internal);
const jellyfin = process.env.JELLYFIN_URL ? createJellyfin(process.env.JELLYFIN_URL) : null;
const links = jellyfin ? createLinkStore(process.env.RYOT_PLAYER_DATA_DIR || "/data", encryptionKey(process.env.RYOT_PLAYER_LINK_KEY), jellyfin.base) : null;
const torznabUrl = process.env.TORZNAB_URL || "";
const torznabKey = process.env.TORZNAB_API_KEY || "";
if (!!torznabUrl !== !!torznabKey) throw new Error("TORZNAB_URL and TORZNAB_API_KEY must both be configured");
const torznab = torznabUrl ? createTorznab({ url: torznabUrl, apiKey: torznabKey }) : null;
const jacred = createJacred();
const manualTorrentSelections = createSelectionStore();
const selectionTtl = 5 * 60_000;
const streamTtl = 8 * 60 * 60_000;

function expiring(limit) {
	const map = new Map();
	return {
		put(value, period) {
			const now = Date.now();
			for (const [id, entry] of map) if (entry.expires <= now) map.delete(id);
			while (map.size >= limit) map.delete(map.keys().next().value);
			const id = randomBytes(24).toString("base64url");
			map.set(id, { ...value, expires: now + period });
			return id;
		},
		take(id, owner, binding) {
			const entry = map.get(id);
			if (!entry || entry.expires <= Date.now() || entry.owner !== owner || entry.binding !== binding)
				throw new ServiceError(404);
			return entry;
		},
		remove(id) { map.delete(id); },
		has(id) { return map.has(id); },
	};
}

const selections = expiring(1024);
const variants = expiring(1024);
const grants = expiring(1024);
const localGrants = expiring(1024);
const linkAttempts = new Map();
const ownerWrites = new Map();
const hlsSessions = new Map();
const hlsIdleTtl = 10 * 60_000;

async function closeHls(id, session) {
	if (hlsSessions.get(id) !== session) return true;
	if (!session.closedAt) {
		session.closedAt = Date.now();
		grants.remove(id);
		session.abort.abort();
	}
	if (session.closing) return session.closing;
	if (session.nextStopAttempt > Date.now()) return false;
	session.closing = (async () => {
		try {
			if (session.encodingStarted) await jellyfin.stopHls(session.owner, session.account, session);
			hlsSessions.delete(id);
			return true;
		} catch {
			// Retain the quota reservation while an upstream encoder might still run.
			session.nextStopAttempt = Date.now() + 60_000;
			return false;
		}
	})();
	try { return await session.closing; }
	finally { session.closing = null; }
}

async function closeOwnerHls(owner) {
	await Promise.all([...hlsSessions].filter(([, session]) => session.owner === owner)
		.map(([id, session]) => closeHls(id, session)));
}

setInterval(() => {
	for (const [id, session] of hlsSessions) {
		if (session.closedAt && !session.closing && Date.now() - session.closedAt >= hlsIdleTtl) {
			hlsSessions.delete(id);
			continue;
		}
		if (Date.now() - session.lastUsed > hlsIdleTtl || Date.now() >= session.expires || !grants.has(id))
			void closeHls(id, session);
	}
}, 60_000).unref();

function playbackSource(grant, streamId) {
	return { id: grant.sourceId, streamId, type: grant.hls ? "hls" : "mp4", subtitles: grant.subtitles,
		audioTracks: grant.audioTracks, selectedAudioIndex: grant.selectedAudioIndex ?? null };
}

async function checkGrantItem(id, owner, account, grant) {
	try {
		if (!savedItemMatches(await jellyfin.item(owner, account, grant.itemId), grant.episode, grant.seriesId))
			throw new ServiceError(404);
	} catch (error) {
		if (grant.hls && error instanceof ServiceError && [401, 403, 404].includes(error.status)) await closeHls(id, grant.hls);
		throw error;
	}
}

function serializeOwner(owner, work) {
	const previous = ownerWrites.get(owner) ?? Promise.resolve();
	const current = previous.catch(() => undefined).then(work);
	ownerWrites.set(owner, current);
	return current.finally(() => {
		if (ownerWrites.get(owner) === current) ownerWrites.delete(owner);
	});
}

function savedItemMatches(item, input, seriesId) {
	if (input.kind === "movie") return item.Type === "Movie";
	if (input.kind === "anime" && input.episode === 1 && item.Type === "Movie") return true;
	const season = input.kind === "anime" ? 1 : input.season;
	return item.Type === "Episode" && safeId(seriesId) && item.SeriesId === seriesId && item.ParentIndexNumber === season &&
		item.IndexNumber === input.episode &&
		(item.IndexNumberEnd == null || item.IndexNumberEnd === item.IndexNumber);
}

function rateLimitLink(owner) {
	const now = Date.now();
	for (const [key, value] of linkAttempts) if (value.expires <= now) linkAttempts.delete(key);
	const attempts = linkAttempts.get(owner) ?? { count: 0, expires: now + 60_000 };
	if (++attempts.count > 5) throw new ServiceError(429);
	linkAttempts.set(owner, attempts);
}

function writeJson(response, payload, status = 200) {
	response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
	response.end(JSON.stringify(payload));
}

async function body(request) {
	if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
		throw new ServiceError(415);
	const data = [];
	let length = 0;
	if (Number(request.headers["content-length"]) > 8192) throw new ServiceError(413);
	for await (const chunk of request) {
		length += chunk.length;
		if (length > 8192) throw new ServiceError(413);
		data.push(chunk);
	}
	try {
		const parsed = JSON.parse(Buffer.concat(data).toString("utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
		return parsed;
	} catch {
		throw new ServiceError(400);
	}
}

function episode(input) {
	if (!safeId(input.metadataId)) throw new ServiceError(400);
	const number = value => Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647;
	switch (input.kind) {
		case "movie":
			return "movie";
		case "show":
			if (number(input.season) && number(input.episode)) return `show:${input.season}:${input.episode}`;
			break;
		case "anime":
			if (number(input.episode) && input.episode > 0) return `anime:${input.episode}`;
			break;
	}
	throw new ServiceError(400);
}

function resolveTorrentSelection(id, scope) {
	if (id.startsWith("j_")) return jacred.resolveSelection(id.slice(2), scope);
	if (id.startsWith("b_")) return manualTorrentSelections.resolve(id.slice(2), scope);
	if (!torznab) throw new ServiceError(503);
	return torznab.resolveSelection(id, scope);
}

const supported = new Set([
	"GET /v1/link", "POST /v1/link", "DELETE /v1/link",
	"POST /v1/search", "POST /v1/variants", "POST /v1/play", "POST /v1/validate-source",
	"POST /v1/torznab/search",
	"POST /v1/torznab/register",
	"POST /v1/torznab/resolve",
	"POST /v1/torznab/source",
]);

const server = createServer(async (request, response) => {
	try {
		const path = new URL(request.url, "http://player.local").pathname;
		const route = `${request.method} ${path}`;
		if (route === "GET /health") return writeJson(response, { ok: true });

		const key = Buffer.from(String(request.headers["x-player-key"] ?? ""));
		const owner = request.headers["x-ryot-user-id"];
		if (key.length !== trusted.length || !timingSafeEqual(key, trusted) || !safeId(owner))
			throw new ServiceError(403);
		const stream = /^\/v1\/stream\/([\w-]{32})\/media\.mp4$/.exec(path);
		const subtitle = /^\/v1\/stream\/([\w-]{32})\/subtitle-(0|[1-9]\d{0,3})\.vtt$/.exec(path);
		const hls = /^\/v1\/stream\/([\w-]{32})\/(media\.m3u8|segment-(0|[1-9]\d{0,3})\.ts)$/.exec(path);
		const audio = /^\/v1\/stream\/([\w-]{32})\/(audio|stop)$/.exec(path);
		if (!supported.has(route) && !((stream || subtitle || hls) && ["GET", "HEAD"].includes(request.method)) && !(audio && request.method === "POST"))
			throw new ServiceError(404);
		if (route === "POST /v1/torznab/source") {
			const input = await body(request);
			if (Object.keys(input).some(key => !["selectionId", "metadataId", "kind", "season", "episode", "fileId"].includes(key)) || typeof input.selectionId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.selectionId) || !Number.isSafeInteger(input.fileId) || input.fileId < 0 || input.fileId > 2147483647) throw new ServiceError(400);
			const episodeKey = episode(input);
			const magnet = publicMagnet(resolveTorrentSelection(input.selectionId, { owner, metadataId: input.metadataId, episodeKey }));
			const hash = new URL(magnet).searchParams.get("xt").slice(9);
			const sourceId = createHmac("sha256", trusted).update("ryot-player-local-torrent-source-v1\0").update(JSON.stringify([owner, input.metadataId, episodeKey, hash, input.fileId])).digest("base64url");
			const streamId = "t_" + localGrants.put({ owner, binding: "local", metadataId: input.metadataId, episodeKey, sourceId }, streamTtl);
			return writeJson(response, { sourceId, streamId });
		}
		if (route === "POST /v1/validate-source") {
			const input = await body(request);
			const episodeKey = episode(input);
			if (typeof input.streamId === "string" && /^t_[A-Za-z0-9_-]{32}$/.test(input.streamId)) {
				const grant = localGrants.take(input.streamId.slice(2), owner, "local");
				return writeJson(response, { valid: input.sourceId === grant.sourceId && input.metadataId === grant.metadataId && episodeKey === grant.episodeKey });
			}
			if (!jellyfin) throw new ServiceError(401);
			const account = await links.get(owner);
			if (!account) throw new ServiceError(401);
			const grant = grants.take(input.streamId, owner, account.binding);
			if (input.sourceId !== grant.sourceId || input.metadataId !== grant.metadataId || episodeKey !== grant.episodeKey) return writeJson(response, { valid: false });
			await checkGrantItem(input.streamId, owner, account, grant);
			return writeJson(response, { valid: true });
		}
		if (route === "POST /v1/torznab/resolve") {
			const input = await body(request);
			if (Object.keys(input).some(key => !["selectionId", "metadataId", "kind", "season", "episode"].includes(key)) || typeof input.selectionId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.selectionId)) throw new ServiceError(400);
			const episodeKey = episode(input);
			const link = resolveTorrentSelection(input.selectionId, { owner, metadataId: input.metadataId, episodeKey });
			return writeJson(response, { magnet: publicMagnet(link) });
		}
		if (route === "POST /v1/torznab/register") {
			const input = await body(request);
			if (Object.keys(input).some(key => !["magnet", "metadataId", "kind", "season", "episode"].includes(key)) || typeof input.magnet !== "string") throw new ServiceError(400);
			const episodeKey = episode(input);
			const magnet = publicMagnet(input.magnet);
			const id = manualTorrentSelections.put({ owner, metadataId: input.metadataId, episodeKey }, magnet);
			return writeJson(response, { id: `b_${id}` });
		}
		if (route === "POST /v1/torznab/search") {
			const input = await body(request);
			const allowed = new Set(["query", "mode", "limit", "offset", "season", "episode", "kind", "metadataId", "ep", "imdbid", "tmdbid", "tvdbid", "rid", "year", "source"]);
			if (Object.keys(input).some(key => !allowed.has(key))) throw new ServiceError(400);
			const episodeKey = episode(input);
			const { metadataId, kind, episode: episodeNumber, season, source = "configured", ...query } = input;
			if (source !== "configured" && source !== "jacred") throw new ServiceError(400);
			const adapter = source === "jacred" ? jacred : torznab;
			if (!adapter) return writeJson(response, { error: "Source unavailable", code: "not_configured" }, 503);
			const items = await adapter.search(query, { owner, metadataId, episodeKey });
			return writeJson(response, { items: source === "jacred" ? items.map(item => ({ ...item, id: `j_${item.id}` })) : items });
		}
		if (!jellyfin) return writeJson(response, { error: "Source unavailable", code: "not_configured" }, 503);
		const account = await links.get(owner);

		if (route === "GET /v1/link") return writeJson(response, { linked: !!account, username: account?.username });
		if (route === "DELETE /v1/link") {
			await serializeOwner(owner, async () => {
				const current = await links.get(owner);
				await links.remove(owner);
				await closeOwnerHls(owner);
				if (current) await jellyfin.logout(owner, current);
			});
			return writeJson(response, { linked: false });
		}
		if (route === "POST /v1/link") {
			const input = await body(request);
			if (typeof input.username !== "string" || !input.username.trim() || input.username.length > 128 ||
				typeof input.password !== "string" || input.password.length > 512) throw new ServiceError(400);
			rateLimitLink(owner);
			const next = await serializeOwner(owner, async () => {
				const current = await links.get(owner);
				const next = await jellyfin.link(owner, input.username.trim(), input.password);
				await links.put(owner, { ...next, binding: randomBytes(16).toString("hex"),
					...(current?.userId === next.userId && Array.isArray(current.matches) ? { matches: current.matches } : {}),
				});
				await closeOwnerHls(owner);
				if (current && current.token !== next.token) await jellyfin.logout(owner, current);
				return next;
			});
			return writeJson(response, { linked: true, username: next.username });
		}
		if (!account) throw new ServiceError(401);

		if (route === "POST /v1/search") {
			const input = await body(request);
			const episodeKey = episode(input);
			if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 512)
				throw new ServiceError(400);
			const saved = Array.isArray(account.matches) ? account.matches.find(match =>
				match.metadataId === input.metadataId && match.episodeKey === episodeKey && safeId(match.itemId)) : null;
			const [searchResult, savedResult] = await Promise.allSettled([
				jellyfin.search(owner, account, input, AbortSignal.timeout(12_000)),
				saved ? jellyfin.item(owner, account, saved.itemId) : Promise.resolve(null),
			]);
			const item = savedResult.status === "fulfilled" ? savedResult.value : null;
			const title = item && savedItemMatches(item, input, saved?.seriesId) ? String(item.SeriesName || item.Name || "").slice(0, 512) : "";
			if (searchResult.status === "rejected" && !title) throw searchResult.reason;
			const result = searchResult.status === "fulfilled" ? searchResult.value : { items: [], searchLimited: true };
			if (title) {
				const detail = item.Type === "Episode" ? `S${item.ParentIndexNumber}E${item.IndexNumber} · Previously selected` : "Previously selected";
				result.items = [{ itemId: saved.itemId, seriesId: saved.seriesId, title, detail },
					...result.items.filter(candidate => candidate.itemId !== saved.itemId)];
			}
			const candidates = result.items.map(({ itemId, seriesId, title, detail }) => ({
				id: selections.put({ itemId, owner, binding: account.binding, metadataId: input.metadataId, episodeKey,
					seriesId, episode: { kind: input.kind, season: input.season, episode: input.episode } }, selectionTtl),
				title, detail,
			}));
			return writeJson(response, { items: candidates, searchLimited: result.searchLimited });
		}
		if (route === "POST /v1/variants" || route === "POST /v1/play") {
			const { selectionId, variantId } = await body(request);
			if (!safeId(selectionId)) throw new ServiceError(400);
			const selection = selections.take(selectionId, owner, account.binding);
			if (route === "POST /v1/variants") {
				const result = await jellyfin.variants(owner, account, selection.itemId,
					item => savedItemMatches(item, selection.episode, selection.seriesId));
				return writeJson(response, { truncated: result.truncated, variants: result.items.map(({ mediaSourceId, ...detail }) => ({
					...detail, id: variants.put({ owner, binding: account.binding, selectionId, mediaSourceId }, selectionTtl),
				})) });
			}
			let requestedSourceId;
			if (variantId !== undefined) {
				if (!safeId(variantId)) throw new ServiceError(400);
				const selected = variants.take(variantId, owner, account.binding);
				if (selected.selectionId !== selectionId) throw new ServiceError(404);
				requestedSourceId = selected.mediaSourceId;
			}
			const media = await jellyfin.resolve(owner, account, selection.itemId,
				item => savedItemMatches(item, selection.episode, selection.seriesId), requestedSourceId);
			const mediaSourceId = media.id;
			await serializeOwner(owner, async () => {
				const current = await links.get(owner);
				if (!current || current.binding !== account.binding) throw new ServiceError(404);
				const matches = Array.isArray(current.matches) ? current.matches : [];
				current.matches = [...matches.filter(match => match.metadataId !== selection.metadataId ||
					match.episodeKey !== selection.episodeKey), {
					metadataId: selection.metadataId, episodeKey: selection.episodeKey, itemId: selection.itemId, seriesId: selection.seriesId,
				}].slice(-256);
				await links.put(owner, current);
			});
			const id = createHmac("sha256", trusted).update(JSON.stringify([
				jellyfin.base, account.userId, selection.itemId, mediaSourceId,
			])).digest("base64url");
			const grant = { ...selection, mediaSourceId, sourceId: id, subtitles: media.subtitles, audioTracks: media.audioTracks };
			const streamId = grants.put(grant, streamTtl);
			return writeJson(response, playbackSource(grant, streamId));
		}
		const grant = grants.take((stream || subtitle || hls || audio)[1], owner, account.binding);
		if (audio?.[2] === "stop") {
			const input = await body(request);
			if (Object.keys(input).length) throw new ServiceError(400);
			if (grant.hls && !await closeHls(audio[1], grant.hls)) throw new ServiceError(503);
			return writeJson(response, { stopped: true });
		}
		if (audio) {
			const input = await body(request);
			if (Object.keys(input).length !== 1 || !Number.isSafeInteger(input.index)) throw new ServiceError(400);
			if (!grant.audioTracks.some(track => track.index === input.index)) throw new ServiceError(404);
			if (hlsSessions.size >= 32 || [...hlsSessions.values()].filter(session => session.owner === owner).length >= 2)
				throw new ServiceError(429);
			const session = createHlsSession(owner, grant.mediaSourceId, input.index);
			Object.assign(session, { owner, account, expires: Date.now() + streamTtl });
			const next = { ...grant, hls: session, selectedAudioIndex: input.index };
			const streamId = grants.put(next, streamTtl);
			hlsSessions.set(streamId, session);
			try {
				await checkGrantItem(audio[1], owner, account, grant);
				const media = await jellyfin.resolve(owner, account, grant.itemId,
					item => savedItemMatches(item, grant.episode, grant.seriesId), grant.mediaSourceId);
				if (!media.audioTracks.some(track => track.index === input.index)) throw new ServiceError(404);
				const details = { subtitles: media.subtitles, audioTracks: media.audioTracks };
				Object.assign(next, details);
				Object.assign(grants.take(streamId, owner, account.binding), details);
				grants.take(audio[1], owner, account.binding);
				session.abort.signal.throwIfAborted();
				session.encodingStarted = true;
				await prepareHls(jellyfin, owner, account, next, session, media.runtimeTicks);
				grants.take(audio[1], owner, account.binding);
				grants.take(streamId, owner, account.binding);
				if ((await links.get(owner))?.binding !== account.binding) throw new ServiceError(404);
				grants.take(audio[1], owner, account.binding);
				grants.take(streamId, owner, account.binding);
				if (response.destroyed) throw new ServiceError(503);
				return writeJson(response, playbackSource(next, streamId));
			} catch (error) {
				await closeHls(streamId, session);
				throw error;
			}
		}
		if (hls) {
			const session = grant.hls;
			if (!session || hlsSessions.get(hls[1]) !== session || !session.playlist || session.abort.signal.aborted)
				throw new ServiceError(404);
			session.lastUsed = Date.now();
			if (session.activeRequests >= 6) throw new ServiceError(429);
			session.activeRequests++;
			const abort = new AbortController();
			response.once("close", () => abort.abort());
			try {
				await checkGrantItem(hls[1], owner, account, grant);
				session.abort.signal.throwIfAborted();
				const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
				if (hls[2] === "media.m3u8") {
					response.writeHead(200, { ...headers, "Content-Type": "application/vnd.apple.mpegurl" });
					return response.end(request.method === "HEAD" ? undefined : session.playlist);
				}
				const index = Number(hls[3]);
				const params = segmentParams(session, index);
				const signal = AbortSignal.any([abort.signal, session.abort.signal, AbortSignal.timeout(60_000)]);
				const upstream = await jellyfin.hls(owner, account, grant, `hls1/main/${index}.ts`, params, signal, true);
				if (upstream.status !== 200 || !/^video\/mp2t(?:;|$)/i.test(upstream.headers.get("content-type") ?? "") ||
					Number(upstream.headers.get("content-length")) > 64 * 1024 * 1024) {
					await upstream.body?.cancel();
					throw new ServiceError(422);
				}
				response.writeHead(200, { ...headers, "Content-Type": "video/mp2t" });
				if (request.method === "HEAD" || !upstream.body) {
					await upstream.body?.cancel();
					return response.end();
				}
				let size = 0;
				await pipeline(Readable.fromWeb(upstream.body), async function* (chunks) {
					for await (const chunk of chunks) {
						size += chunk.length;
						if (size > 64 * 1024 * 1024) throw new ServiceError(422);
						yield chunk;
					}
				}, response);
				return;
			} finally { session.activeRequests--; abort.abort(); }
		}
		await checkGrantItem((stream || subtitle)[1], owner, account, grant);
		if (stream && grant.hls) throw new ServiceError(404);
		if (subtitle) {
			const index = Number(subtitle[2]);
			if (!grant.subtitles.some(track => track.index === index)) throw new ServiceError(404);
			const upstream = await jellyfin.subtitle(owner, account, grant, index);
			const declaredSize = Number(upstream.headers.get("content-length"));
			if (Number.isFinite(declaredSize) && declaredSize > 1_048_576) {
				await upstream.body?.cancel();
				throw new ServiceError(422);
			}
			const chunks = [];
			let size = 0;
			for await (const chunk of upstream.body ?? []) {
				size += chunk.length;
				if (size > 1_048_576) throw new ServiceError(422);
				chunks.push(chunk);
			}
			const content = Buffer.concat(chunks).toString("utf8").replace(/^\uFEFF/, "");
			if (!/^WEBVTT(?:\s|$)/.test(content)) throw new ServiceError(422);
			response.writeHead(200, { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
			return response.end(request.method === "HEAD" ? undefined : content);
		}
		const abort = new AbortController();
		response.once("close", () => abort.abort());
		const upstream = await jellyfin.video(owner, account, grant, { range: request.headers.range, signal: abort.signal });
		const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
		for (const name of ["content-type", "content-length", "content-range", "accept-ranges"]) {
			const value = upstream.headers.get(name);
			if (value) headers[name] = value;
		}
		// Static video is the only supported stream. Prevent Jellyfin's
		// unexpected error pages from being served as application HTML.
		if (upstream.ok && !/^video\/mp4(?:;|$)/i.test(headers["content-type"] ?? "")) {
			await upstream.body?.cancel();
			throw new ServiceError(422);
		}
		if (upstream.status === 416) delete headers["content-length"];
		response.writeHead(upstream.status, headers);
		if (request.method === "HEAD" || !upstream.body || upstream.status === 416) {
			await upstream.body?.cancel();
			response.end();
		} else {
			await pipeline(Readable.fromWeb(upstream.body), response);
		}
	} catch (error) {
		if (response.headersSent || response.destroyed) {
			response.destroy();
		} else {
			if (error instanceof TorznabError) return writeJson(response, { error: "Source request failed", code: error.code }, error.code === "selection_unavailable" ? 404 : error.code === "unsupported_selection" ? 422 : ["invalid_query", "unsupported_search"].includes(error.code) ? 400 : 503);
			writeJson(response, { error: "Jellyfin request failed", ...(error instanceof ServiceError && error.code ? { code: error.code } : {}) }, error instanceof ServiceError ? error.status : 503);
		}
	}
});

server.listen(Number(process.env.PORT ?? 3010), process.env.HOST ?? "0.0.0.0", () => {
	console.log("Ryot Player service ready");
});
