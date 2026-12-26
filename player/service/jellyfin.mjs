import { createHash } from "node:crypto";

export class ServiceError extends Error {
	constructor(status, code) {
		super("Jellyfin request failed");
		this.status = status;
		this.code = code;
	}
}

export const safeId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const normalized = value => String(value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const sameTitle = (a, b) => normalized(a) !== "" && normalized(a) === normalized(b);
const mediaName = item => String(item.Name ?? "").slice(0, 512);
const providerName = value => {
	const name = String(value).toLowerCase();
	return name === "myanimelist" ? "mal" : name;
};

function providerMatch(item, providerIds) {
	const upstream = Object.entries(item.ProviderIds ?? {});
	return Object.entries(providerIds ?? {}).some(([key, value]) => upstream.some(
		([name, id]) => providerName(name) === providerName(key) && String(value) === String(id),
	));
}

function ranked(items, input) {
	return items.filter(item => safeId(item.Id) && mediaName(item))
		.sort((a, b) => score(b, input) - score(a, input));
}

function score(item, input) {
	return Number(providerMatch(item, input.providerIds)) * 20 +
		Number(sameTitle(item.Name, input.title)) * 8 +
		Number(input.year != null && item.ProductionYear === input.year) * 2;
}

function incompatibility(media) {
	if (!String(media.Container).split(",").some(container => container === "mp4" || container === "m4v")) return "UNSUPPORTED_CONTAINER";
	const streams = Array.isArray(media.MediaStreams) ? media.MediaStreams : [];
	if (!streams.some(track => track.Type === "Video" && track.Codec === "h264")) return "UNSUPPORTED_VIDEO";
	if (!streams.filter(track => track.Type === "Audio").every(track => track.Codec === "aac")) return "UNSUPPORTED_AUDIO";
	if (media.SupportsDirectPlay === false) return "DIRECT_PLAY_UNAVAILABLE";
	return null;
}

function variantLabel(media, index) {
	const video = (Array.isArray(media.MediaStreams) ? media.MediaStreams : []).find(track => track.Type === "Video");
	const height = video?.Height;
	const resolution = Number.isSafeInteger(height) && height > 0 && height <= 16_384 ? `${height}p` : null;
	const rawName = typeof media.Name === "string" ? media.Name.trim() : "";
	const name = rawName && !/[\\/\x00-\x1f\x7f]/.test(rawName) && !/^[a-z]:/i.test(rawName) ? rawName.slice(0, 48) : null;
	const codec = typeof video?.Codec === "string" && /^[a-z0-9._-]{1,24}$/i.test(video.Codec) ? video.Codec.toUpperCase() : null;
	const size = Number.isSafeInteger(media.Size) && media.Size > 0 ?
		media.Size >= 1024 ** 3 ? `${(media.Size / 1024 ** 3).toFixed(2)} GB` : `${Math.max(1, Math.round(media.Size / 1024 ** 2))} MB` : null;
	return [`Version ${index + 1}`, name, resolution, codec, size].filter(Boolean).join(" · ");
}

function playableSubtitles(media) {
	const streams = Array.isArray(media.MediaStreams) ? media.MediaStreams : [];
	const isMp4 = String(media.Container).split(",").includes("mp4");
	const seen = new Set();
	return streams.filter(track => {
		const codec = String(track.Codec ?? "").toLowerCase();
		const external = track.IsExternal === true && ["srt", "subrip", "vtt", "webvtt"].includes(codec);
		const embedded = isMp4 && track.IsExternal === false && codec === "mov_text" &&
			track.IsTextSubtitleStream === true && track.SupportsExternalStream === true;
		const valid = track.Type === "Subtitle" && (external || embedded) &&
			Number.isSafeInteger(track.Index) && track.Index >= 0 && track.Index <= 9999 && !seen.has(track.Index);
		if (valid) seen.add(track.Index);
		return valid;
	}).slice(0, 16).map((track, i) => {
		const language = typeof track.Language === "string" && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(track.Language) ? track.Language.toLowerCase() : "und";
		return { index: track.Index, language, label: `Subtitle ${i + 1}${language === "und" ? "" : ` · ${language.toUpperCase()}`}${track.IsExternal === false ? " · embedded" : ""}${track.IsForced ? " · forced" : ""}` };
	});
}

function audioTracks(media) {
	if (!String(media.Container).split(",").includes("mp4")) return [];
	const video = media.MediaStreams.filter(track => track.Type === "Video");
	if (video.length !== 1 || video[0].Codec !== "h264") return [];
	const tracks = media.MediaStreams.filter(track => track.Type === "Audio");
	if (tracks.length < 2 || tracks.length > 16 || tracks.some(track =>
		track.Codec !== "aac" || !Number.isSafeInteger(track.Index) || track.Index < 0 || track.Index > 9999 ||
		!Number.isSafeInteger(track.Channels) || track.Channels < 1 || track.Channels > 2 || track.IsExternal === true)) return [];
	if (new Set(tracks.map(track => track.Index)).size !== tracks.length) return [];
	return tracks.map((track, i) => {
		const language = typeof track.Language === "string" && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(track.Language) ? track.Language.toLowerCase() : "und";
		return { index: track.Index, language, label: `Audio track ${i + 1}${language === "und" ? "" : ` · ${language.toUpperCase()}`}` };
	});
}

export function createJellyfin(base) {
	const url = new URL(base);
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
		throw new Error("JELLYFIN_URL must be an HTTP(S) base URL");
	url.pathname = url.pathname.replace(/\/*$/, "/");

	async function request(path, { owner, account, method = "GET", params, body, range, signal, media } = {}) {
		const target = new URL(path, url);
		for (const [name, value] of Object.entries(params ?? {})) {
			if (value != null) target.searchParams.set(name, String(value));
		}
		const device = createHash("sha256").update(owner).digest("hex").slice(0, 32);
		const identity = `MediaBrowser Client="Ryot Player", Device="Ryot", DeviceId="${device}", Version="0.1.0"`;
		const headers = new Headers({ Authorization: account ? `${identity}, Token="${account.token}"` : identity });
		if (body) headers.set("Content-Type", "application/json");
		if (range) headers.set("Range", range);
		let response;
		try {
			const deadline = media ? signal : AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(10_000)]);
			response = await fetch(target, {
				method, headers, body: body ? JSON.stringify(body) : undefined,
				redirect: "manual", signal: deadline,
			});
		} catch {
			throw new ServiceError(503);
		}
		if (response.ok || media && response.status === 416) return response;
		await response.body?.cancel();
		throw new ServiceError([400, 401, 403, 404, 429].includes(response.status) ? response.status : 503);
	}

	async function json(path, options) {
		try {
			return await (await request(path, options)).json();
		} catch (error) {
			if (error instanceof ServiceError) throw error;
			throw new ServiceError(503);
		}
	}

	async function item(owner, account, id) {
		const item = await json(`Items/${id}`, { owner, account, params: { userId: account.userId } });
		if (item.Id !== id) throw new ServiceError(404);
		return item;
	}

	async function mediaSources(owner, account, itemId, matches) {
		if (!matches(await item(owner, account, itemId))) throw new ServiceError(404);
		const info = await json(`Items/${itemId}/PlaybackInfo`, { owner, account, params: { userId: account.userId } });
		return (Array.isArray(info.MediaSources) ? info.MediaSources : []).filter(media => media && safeId(media.Id));
	}

	return {
		base: url.href,
		async link(owner, username, password) {
			const result = await json("Users/AuthenticateByName", { owner, method: "POST", body: { Username: username, Pw: password } });
			if (!safeId(result.User?.Id) || typeof result.AccessToken !== "string" ||
				!/^[A-Za-z0-9._~-]{12,256}$/.test(result.AccessToken))
				throw new ServiceError(503);
			if (result.User.Policy?.IsDisabled) throw new ServiceError(403);
			return { token: result.AccessToken, userId: result.User.Id, username: String(result.User.Name ?? username).slice(0, 128) };
		},
		async logout(owner, account) {
			await request("Sessions/Logout", { owner, account, method: "POST" }).catch(() => undefined);
		},
		item,
		async search(owner, account, input, signal) {
			const options = { owner, account, signal };
			const types = input.kind === "movie" ? "Movie" :
				input.kind === "anime" && input.episode === 1 ? "Series,Movie" : "Series";
			const found = await json("Items", {
				...options,
				params: {
					userId: account.userId, recursive: true, fields: "ProviderIds", limit: 32,
					searchTerm: input.title, includeItemTypes: types,
				},
			});
			const named = Array.isArray(found.Items) ? found.Items : [];
			const providerMatches = [];
			let searchLimited = named.length >= 32;
			if (Object.keys(input.providerIds ?? {}).length && !named.some(item => providerMatch(item, input.providerIds))) {
				// Jellyfin 10.11 has no exact provider-ID filter. Inspect a bounded
				// slice of this account's visible library; never return unrelated items.
				const scanDeadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(4_000)]) : AbortSignal.timeout(4_000);
				for (let startIndex = 0; startIndex < 512; startIndex += 128) {
					const page = await json("Items", { ...options, signal: scanDeadline, params: {
						userId: account.userId, recursive: true, fields: "ProviderIds", includeItemTypes: types,
						sortBy: "SortName", startIndex, limit: 128,
					} }).catch(() => null);
					if (!Array.isArray(page?.Items)) { searchLimited = true; break; }
					providerMatches.push(...page.Items.filter(item => providerMatch(item, input.providerIds)));
					if (page.Items.length < 128) break;
					if (startIndex === 384) searchLimited = true;
				}
			}
			const distinct = new Map([...providerMatches, ...named].filter(item => safeId(item.Id)).map(item => [item.Id, item]));
			const candidates = ranked([...distinct.values()], input).slice(0, 8);
			if (input.kind === "movie") return { searchLimited, items: candidates.filter(item => item.Type === "Movie").map(item => ({ itemId: item.Id, title: mediaName(item), detail: String(item.ProductionYear ?? "") || undefined })) };
			const season = input.kind === "anime" ? 1 : input.season;
			const episodes = await Promise.allSettled(candidates.map(async series => {
				if (series.Type === "Movie" && input.kind === "anime" && input.episode === 1)
					return [{ itemId: series.Id, title: mediaName(series), detail: "Movie" }];
				if (series.Type !== "Series") return [];
				const result = await json(`Shows/${series.Id}/Episodes`, {
					...options,
					params: { userId: account.userId, season, fields: "ProviderIds" },
				});
				return (Array.isArray(result.Items) ? result.Items : []).filter(episode =>
					safeId(episode.Id) && safeId(episode.SeriesId) && episode.Type === "Episode" && episode.ParentIndexNumber === season &&
					episode.IndexNumber === input.episode && (episode.IndexNumberEnd == null || episode.IndexNumberEnd === episode.IndexNumber),
				).map(episode => ({
					itemId: episode.Id,
					seriesId: episode.SeriesId,
					title: mediaName(series),
					detail: `S${season}E${input.episode} · ${mediaName(episode)}`.slice(0, 512),
				}));
			}));
			if (episodes.length && episodes.every(result => result.status === "rejected"))
				throw episodes[0].reason;
			if (episodes.some(result => result.status === "rejected")) searchLimited = true;
			return { searchLimited, items: episodes.flatMap(result => result.status === "fulfilled" ? result.value : []).slice(0, 32) };
		},
		async variants(owner, account, itemId, matches = () => true) {
			const sources = await mediaSources(owner, account, itemId, matches);
			const items = sources.slice(0, 32).map((media, index) => {
				const reason = incompatibility(media);
				return { mediaSourceId: media.Id, label: variantLabel(media, index), playable: !reason, ...(reason ? { reason } : {}) };
			});
			return { items, truncated: sources.length > 32 };
		},
		async resolve(owner, account, itemId, matches = () => true, requestedSourceId) {
			const available = await mediaSources(owner, account, itemId, matches);
			const sources = requestedSourceId ? available.filter(media => media.Id === requestedSourceId) : available;
			if (requestedSourceId && !sources.length) throw new ServiceError(404);
			if (!sources.length) throw new ServiceError(422, "NO_MEDIA_SOURCE");
			const mp4 = sources.filter(media => String(media.Container).split(",").some(container => container === "mp4" || container === "m4v"));
			if (!mp4.length) throw new ServiceError(422, "UNSUPPORTED_CONTAINER");
			const video = mp4.filter(media => Array.isArray(media.MediaStreams) && media.MediaStreams.some(track => track.Type === "Video" && track.Codec === "h264"));
			if (!video.length) throw new ServiceError(422, "UNSUPPORTED_VIDEO");
			const audio = video.filter(media => media.MediaStreams.filter(track => track.Type === "Audio").every(track => track.Codec === "aac"));
			if (!audio.length) throw new ServiceError(422, "UNSUPPORTED_AUDIO");
			const source = audio.find(media => media.SupportsDirectPlay !== false);
			if (!source) throw new ServiceError(422, "DIRECT_PLAY_UNAVAILABLE");
			return { id: source.Id, subtitles: playableSubtitles(source), audioTracks: audioTracks(source), runtimeTicks: source.RunTimeTicks };
		},
		subtitle(owner, account, grant, index) {
			return request(`Videos/${grant.itemId}/${grant.mediaSourceId}/Subtitles/${index}/Stream.vtt`, { owner, account });
		},
		video(owner, account, grant, { method, range, signal }) {
			return request(`Videos/${grant.itemId}/stream.mp4`, {
				owner, account, method, range, signal, media: true,
				params: { static: true, mediaSourceId: grant.mediaSourceId },
			});
		},
		hls(owner, account, grant, file, params, signal, media = false) {
			return request(`Videos/${grant.itemId}/${file}`, { owner, account, params, signal, media });
		},
		async stopHls(owner, account, session) {
			const response = await request("Videos/ActiveEncodings", { owner, account, method: "DELETE", params: {
				deviceId: session.params.DeviceId, playSessionId: session.params.PlaySessionId,
			} });
			await response.body?.cancel();
		},
	};
}
