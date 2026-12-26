import { createHash, randomBytes } from "node:crypto";
import { ServiceError } from "./jellyfin.mjs";

const MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;
const MAX_SEGMENTS = 10_000;

export function createHlsSession(owner, mediaSourceId, index) {
	return {
		abort: new AbortController(),
		params: {
			MediaSourceId: mediaSourceId,
			DeviceId: createHash("sha256").update(owner).digest("hex").slice(0, 32),
			PlaySessionId: randomBytes(16).toString("hex"),
			VideoCodec: "h264",
			AudioCodec: "aac",
			AudioStreamIndex: String(index),
			TranscodingMaxAudioChannels: "2",
			SegmentContainer: "ts",
			EnableAutoStreamCopy: "true",
			AllowVideoStreamCopy: "true",
			AllowAudioStreamCopy: "true",
			MinSegments: "1",
			SegmentLength: "4",
			BreakOnNonKeyFrames: "false",
		},
		activeRequests: 0,
		lastUsed: Date.now(),
	};
}

function invalidPlaylist() {
	throw new ServiceError(422, "UNSUPPORTED_HLS_PLAYLIST");
}

async function playlistText(response) {
	const type = response.headers.get("content-type") ?? "";
	if (!/^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl)|audio\/mpegurl)(?:;|$)/i.test(type)) {
		await response.body?.cancel();
		invalidPlaylist();
	}
	if (Number(response.headers.get("content-length")) > MAX_PLAYLIST_BYTES) {
		await response.body?.cancel();
		invalidPlaylist();
	}
	const chunks = [];
	let size = 0;
	for await (const chunk of response.body ?? []) {
		size += chunk.length;
		if (size > MAX_PLAYLIST_BYTES) invalidPlaylist();
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function queryFor(uri, path) {
	const prefix = `${path}?`;
	if (!uri.startsWith(prefix) || uri.includes("#")) invalidPlaylist();
	return new URLSearchParams(uri.slice(prefix.length));
}

function verifyParams(query, expected) {
	if (query.size !== Object.keys(expected).length) invalidPlaylist();
	for (const [key, value] of Object.entries(expected)) {
		if (query.getAll(key).length !== 1 || query.get(key) !== value) invalidPlaylist();
	}
}

function ticks(query, name, minimum) {
	const raw = query.get(name);
	if (raw === null || !/^\d{1,15}$/.test(raw)) invalidPlaylist();
	const number = Number(raw);
	if (!Number.isSafeInteger(number) || number < minimum) invalidPlaylist();
	return number;
}

export async function prepareHls(jellyfin, owner, account, grant, session, runtimeTicks) {
	const signal = session.abort.signal;
	const master = await playlistText(await jellyfin.hls(owner, account, grant, "master.m3u8", session.params, signal));
	if (master.length !== 3 || master[0] !== "#EXTM3U" || !master[1].startsWith("#EXT-X-STREAM-INF:")) invalidPlaylist();
	const params = { ...session.params, AudioCodec: "copy" };
	verifyParams(queryFor(master[2], "main.m3u8"), params);
	const main = await playlistText(await jellyfin.hls(owner, account, grant, "main.m3u8", params, signal));
	if (main[0] !== "#EXTM3U" || !main.includes("#EXT-X-PLAYLIST-TYPE:VOD") ||
		!main.includes("#EXT-X-MEDIA-SEQUENCE:0") || main.at(-1) !== "#EXT-X-ENDLIST") invalidPlaylist();
	const segments = [];
	let totalTicks = 0;
	let declaredDuration = null;
	let targetDuration = null;
	for (const line of main.slice(1, -1)) {
		if (["#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-VERSION:3", "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-INDEPENDENT-SEGMENTS"].includes(line)) continue;
		if (/^#EXT-X-TARGETDURATION:[1-9]\d?$/.test(line)) {
			if (targetDuration !== null) invalidPlaylist();
			targetDuration = Number(line.split(":")[1]);
			continue;
		}
		const duration = /^#EXTINF:(\d{1,2}(?:\.\d{1,9})?),[^\r\n]*$/.exec(line);
		if (duration) {
			if (declaredDuration !== null) invalidPlaylist();
			declaredDuration = Number(duration[1]);
			if (declaredDuration <= 0) invalidPlaylist();
			continue;
		}
		if (declaredDuration === null || segments.length >= MAX_SEGMENTS || targetDuration === null) invalidPlaylist();
		const query = queryFor(line, `hls1/main/${segments.length}.ts`);
		const start = ticks(query, "runtimeTicks", 0);
		const length = ticks(query, "actualSegmentLengthTicks", 1);
		verifyParams(query, { ...params, runtimeTicks: String(start), actualSegmentLengthTicks: String(length) });
		if (start !== totalTicks || Math.abs(length / 10_000_000 - declaredDuration) > 0.001 || Math.round(declaredDuration) > targetDuration) invalidPlaylist();
		segments.push({ start, length, duration: declaredDuration });
		totalTicks += length;
		declaredDuration = null;
	}
	if (!segments.length || declaredDuration !== null || targetDuration === null ||
		!Number.isSafeInteger(runtimeTicks) || runtimeTicks <= 0 || Math.abs(totalTicks - runtimeTicks) > 10_000_000) invalidPlaylist();
	session.params = params;
	session.segments = segments;
	session.playlist = ["#EXTM3U", "#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-VERSION:3", `#EXT-X-TARGETDURATION:${targetDuration}`, "#EXT-X-MEDIA-SEQUENCE:0",
		...segments.flatMap((segment, index) => [`#EXTINF:${segment.duration},`, `segment-${index}.ts`]), "#EXT-X-ENDLIST", ""].join("\n");
}

export function segmentParams(session, index) {
	const segment = session.segments?.[index];
	if (!segment) throw new ServiceError(404);
	return { ...session.params, runtimeTicks: String(segment.start), actualSegmentLengthTicks: String(segment.length) };
}
