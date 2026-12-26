import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("Player isolates selections and streams and enforces source scope", async t => {
	const dataDir = await mkdtemp(join(tmpdir(), "ryot-player-isolation-"));
	t.after(() => rm(dataDir, { recursive: true, force: true }));
	let allowed = true;
	let itemType = "Movie";
	let searchBroken = false;
	let episodeNumber = 5;
	let episodeSeries = "series1";
	let audioCodec = "aac";
	let extraVersions = false;
	let subtitlePayload = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n";
	let badManifest = false;
	let badSegmentQuery = false;
	let stopStatus = 204;
	let holdItem = null;
	let itemRequests = 0;
	const subtitleRequests = [];
	const segmentRequests = [];
	const jellyfin = createServer(async (request, response) => {
		const url = new URL(request.url, "http://localhost");
		const send = value => {
			response.setHeader("content-type", "application/json");
			response.end(JSON.stringify(value));
		};
		if (url.pathname === "/Users/AuthenticateByName") {
			const chunks = [];
			for await (const chunk of request) chunks.push(chunk);
			const { Username } = JSON.parse(Buffer.concat(chunks).toString());
			return send({ User: { Id: `jf_${Username}`, Name: Username }, AccessToken: `token_${Username}_123456789` });
		}
		if (url.pathname === "/Sessions/Logout") return response.writeHead(204).end();
		if (url.pathname === "/Videos/ActiveEncodings" && request.method === "DELETE") return response.writeHead(stopStatus).end();
		if (url.pathname === "/Videos/movie1/master.m3u8") {
			assert.equal(url.searchParams.get("AudioStreamIndex"), "9");
			url.searchParams.set("AudioCodec", "copy");
			return response.writeHead(200, {"content-type":"application/vnd.apple.mpegurl"}).end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=128000\n${badManifest ? "https://attacker.invalid/" : "main.m3u8"}?${url.searchParams}\n`);
		}
		if (url.pathname === "/Videos/movie1/main.m3u8") {
			url.searchParams.set("runtimeTicks", "0");
			url.searchParams.set("actualSegmentLengthTicks", "40000000");
			if (badSegmentQuery) url.searchParams.append("MediaSourceId", "different");
			return response.writeHead(200, {"content-type":"application/vnd.apple.mpegurl"}).end(`#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:4.000000, nodesc\nhls1/main/0.ts?${url.searchParams}\n#EXT-X-ENDLIST\n`);
		}
		if (url.pathname === "/Videos/movie1/hls1/main/0.ts") {
			segmentRequests.push(url.searchParams.get("AudioStreamIndex"));
			return response.writeHead(200, {"content-type":"video/mp2t"}).end("segment-data");
		}
		if (url.pathname === "/Items") {
			if (searchBroken) return response.writeHead(503).end();
			if (url.searchParams.get("includeItemTypes") === "Series") return send({ Items: [{ Id: "series1", Name: "Series", Type: "Series" }] });
			return send({ Items: url.searchParams.get("searchTerm") === "No matching title" ? [] : [{ Id: "movie1", Name: "Example", Type: "Movie" }] });
		}
		// Jellyfin can return text subtitles even when the item is no longer visible.
		if (/^\/Videos\/movie1\/source1\/Subtitles\/\d+\/Stream\.vtt$/.test(url.pathname)) {
			subtitleRequests.push({ path: url.pathname, auth: request.headers.authorization });
			return response.writeHead(200, { "content-type": "text/vtt" }).end(subtitlePayload);
		}
		if (!allowed) return response.writeHead(404).end();
		if (url.pathname === "/Shows/series1/Episodes") return send({ Items: [{ Id: "episode5", Name: "Five", SeriesId: "series1", Type: "Episode", ParentIndexNumber: 1, IndexNumber: 5 }] });
		if (url.pathname === "/Items/movie1") {
			itemRequests++;
			if (holdItem) await holdItem;
			return send({ Id: "movie1", Type: itemType, Name: "Example" });
		}
		if (url.pathname === "/Items/episode5") return send({ Id: "episode5", Name: "Five", SeriesName: "Series", SeriesId: episodeSeries, Type: "Episode", ParentIndexNumber: 1, IndexNumber: episodeNumber });
		if (["/Items/movie1/PlaybackInfo", "/Items/episode5/PlaybackInfo"].includes(url.pathname)) return send({ MediaSources: [{
			Id: "source1", Container: "mp4", SupportsDirectPlay: true, RunTimeTicks: 40000000,
			MediaStreams: [{ Type: "Video", Codec: "h264" }, { Type: "Audio", Codec: audioCodec, Index: 1, Channels: 2, Language: "eng" },
				{ Type: "Audio", Codec: "aac", Index: 9, Channels: 2, Language: "jpn" },
				{ Type: "Subtitle", Codec: "srt", IsExternal: true, Index: 2, Language: "eng" },
				{ Type: "Subtitle", Codec: "pgs", IsExternal: true, Index: 3 },
				{ Type: "Subtitle", Codec: "mov_text", IsExternal: false, IsTextSubtitleStream: true, SupportsExternalStream: true, Index: 4, Language: "rus" },
				{ Type: "Subtitle", Codec: "mov_text", IsExternal: false, IsTextSubtitleStream: true, SupportsExternalStream: true, Index: 4 },
				{ Type: "Subtitle", Codec: "mov_text", IsExternal: false, IsTextSubtitleStream: true, SupportsExternalStream: false, Index: 5 },
				{ Type: "Subtitle", Codec: "mov_text", IsExternal: false, SupportsExternalStream: true, Index: 6 },
				{ Type: "Subtitle", Codec: "mov_text", IsTextSubtitleStream: true, SupportsExternalStream: true, Index: 7 },
				{ Type: "Subtitle", Codec: "ass", IsExternal: false, IsTextSubtitleStream: true, SupportsExternalStream: true, Index: 8 },
				{ Type: "Subtitle", Codec: "mov_text", IsExternal: false, IsTextSubtitleStream: true, SupportsExternalStream: true, Index: 10000 }],
		}, ...(extraVersions ? [{ Id: "source2", Name: "C:\\private\\video.mkv", Container: "mkv", SupportsDirectPlay: true,
			MediaStreams: [{ Type: "Video", Codec: "h264", Height: 1080 }, { Type: "Audio", Codec: "aac" }] }] : [])] });
		if (url.pathname === "/Videos/movie1/stream.mp4") {
			assert.equal(request.headers.range, "bytes=0-3");
			return response.writeHead(206, { "content-type": "video/mp4", "content-range": "bytes 0-3/4", "content-length": "4" }).end("data");
		}
		response.writeHead(404).end();
	});
	jellyfin.listen(0, "127.0.0.1");
	await once(jellyfin, "listening");
	t.after(() => new Promise(resolve => jellyfin.close(resolve)));
	const reserved = createServer();
	reserved.listen(0, "127.0.0.1");
	await once(reserved, "listening");
	const port = reserved.address().port;
	await new Promise(resolve => reserved.close(resolve));
	const key = "test-internal-key-0123456789-abcdefgh";
	const child = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
		env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), JELLYFIN_URL: `http://127.0.0.1:${jellyfin.address().port}`,
			RYOT_PLAYER_INTERNAL_KEY: key, RYOT_PLAYER_LINK_KEY: "ab".repeat(32), RYOT_PLAYER_DATA_DIR: dataDir },
		stdio: "ignore", windowsHide: true,
	});
	t.after(async () => {
		if (child.exitCode === null) {
			child.kill();
			await once(child, "exit");
		}
	});
	const base = `http://127.0.0.1:${port}`;
	let ready = false;
	for (let i = 0; i < 100 && !ready; i++) {
		ready = await fetch(`${base}/health`).then(response => response.ok).catch(() => false);
		if (!ready) await delay(50);
	}
	assert.ok(ready, "Player failed to start");
	const call = (path, owner, { method = "GET", body, range } = {}) => fetch(`${base}/v1/${path}`, {
		method,
		headers: { "x-player-key": key, "x-ryot-user-id": owner, ...(body && { "content-type": "application/json" }), ...(range && { range }) },
		body: body && JSON.stringify(body),
	});
	assert.equal((await fetch(`${base}/v1/link`)).status, 403);
	assert.equal((await fetch(`${base}/v1/link`, { headers: { "x-player-key": "wrong", "x-ryot-user-id": "alice" } })).status, 403);
	for (const owner of ["alice", "bob"]) {
		const result = await call("link", owner, { method: "POST", body: { username: owner, password: "test" } });
		assert.equal(result.status, 200);
	}
	const scope = { metadataId: "metadata1", title: "Example", kind: "movie" };
	const search = await call("search", "alice", { method: "POST", body: scope });
	const { items } = await search.json();
	assert.equal(items.length, 1);
	const selectionId = items[0].id;
	assert.equal((await call("play", "bob", { method: "POST", body: { selectionId } })).status, 404);
	extraVersions = true;
	const versionResponse = await call("variants", "alice", { method: "POST", body: { selectionId } });
	const versions = (await versionResponse.json()).variants;
	assert.equal(versions.length, 2);
	assert.equal(versions[0].playable, true);
	assert.equal(versions[1].reason, "UNSUPPORTED_CONTAINER");
	assert.match(versions[1].label, /1080p/);
	assert.doesNotMatch(versions[1].label, /private|video\.mkv/);
	assert.equal((await call("variants", "bob", { method: "POST", body: { selectionId } })).status, 404);
	const anotherSelection = (await (await call("search", "alice", { method: "POST", body: { ...scope, metadataId: "another" } })).json()).items[0].id;
	assert.equal((await call("play", "alice", { method: "POST", body: { selectionId: anotherSelection, variantId: versions[0].id } })).status, 404);
	const unsupportedVersion = await call("play", "alice", { method: "POST", body: { selectionId, variantId: versions[1].id } });
	assert.equal(unsupportedVersion.status, 422);
	assert.equal((await unsupportedVersion.json()).code, "UNSUPPORTED_CONTAINER");
	assert.equal((await call("play", "bob", { method: "POST", body: { selectionId, variantId: versions[0].id } })).status, 404);
	extraVersions = false;
	itemType = "Episode";
	assert.equal((await call("play", "alice", { method: "POST", body: { selectionId } })).status, 404);
	itemType = "Movie";
	audioCodec = "ac3";
	const incompatible = await call("play", "alice", { method: "POST", body: { selectionId } });
	assert.equal(incompatible.status, 422);
	assert.equal((await incompatible.json()).code, "UNSUPPORTED_AUDIO");
	audioCodec = "aac";
	const play = await call("play", "alice", { method: "POST", body: { selectionId, variantId: versions[0].id } });
	assert.equal(play.status, 200);
	const source = await play.json();
	assert.deepEqual(source.audioTracks.map(track => track.index), [1, 9]);
	assert.equal(source.selectedAudioIndex, null);
	const audio = `stream/${source.streamId}/audio`;
	const chooseAudio = (owner, index) => call(audio, owner, { method: "POST", body: { index } });
	assert.equal((await chooseAudio("bob", 9)).status, 404);
	assert.equal((await chooseAudio("alice", 99)).status, 404);
	badManifest = true;
	assert.equal((await chooseAudio("alice", 9)).status, 422);
	badManifest = false;
	badSegmentQuery = true;
	assert.equal((await chooseAudio("alice", 9)).status, 422);
	badSegmentQuery = false;
	const hlsResponse = await chooseAudio("alice", 9);
	assert.equal(hlsResponse.status, 200);
	const hls = await hlsResponse.json();
	assert.equal(hls.id, source.id);
	assert.notEqual(hls.streamId, source.streamId);
	assert.equal(hls.type, "hls");
	assert.equal(hls.selectedAudioIndex, 9);
	assert.deepEqual(hls.subtitles, source.subtitles);
	const hlsStream = `stream/${hls.streamId}`;
	assert.equal((await call(`${hlsStream}/media.m3u8`, "bob")).status, 404);
	const playlist = await (await call(`${hlsStream}/media.m3u8`, "alice")).text();
	assert.match(playlist, /#EXTINF:4,\nsegment-0\.ts/);
	assert.doesNotMatch(playlist, /MediaSourceId|PlaySessionId|source1|https?:|DeviceId/);
	assert.equal((await call(`${hlsStream}/segment-0.ts`, "bob")).status, 404);
	assert.equal((await call(`${hlsStream}/segment-1.ts`, "alice")).status, 404);
	assert.equal((await (await call(`${hlsStream}/segment-0.ts`, "alice")).text()), "segment-data");
	assert.deepEqual(segmentRequests, ["9"]);
	let releaseItem;
	holdItem = new Promise(resolve => { releaseItem = resolve; });
	const priorItemRequests = itemRequests;
	const pendingManifests = Array.from({ length: 6 }, () => call(`${hlsStream}/media.m3u8`, "alice"));
	try {
		for (let i = 0; i < 100 && itemRequests < priorItemRequests + 6; i++) await delay(10);
		assert.equal(itemRequests, priorItemRequests + 6);
		assert.equal((await call(`${hlsStream}/media.m3u8`, "alice")).status, 429);
		assert.equal(itemRequests, priorItemRequests + 6);
	} finally { holdItem = null; releaseItem(); }
	assert.deepEqual((await Promise.all(pendingManifests)).map(result => result.status), Array(6).fill(200));

	holdItem = new Promise(resolve => { releaseItem = resolve; });
	const beforeSwitch = itemRequests;
	const pendingSwitch = call(`${hlsStream}/audio`, "alice", { method: "POST", body: { index: 9 } });
	try {
		for (let i = 0; i < 100 && itemRequests === beforeSwitch; i++) await delay(10);
		assert.equal(itemRequests, beforeSwitch + 1);
		assert.equal((await call(`${hlsStream}/stop`, "alice", { method: "POST", body: {} })).status, 200);
	} finally { holdItem = null; releaseItem(); }
	assert.equal((await pendingSwitch).status, 404);
	assert.equal((await call(`${hlsStream}/segment-0.ts`, "alice")).status, 404);
	const activeHls = await (await chooseAudio("alice", 9)).json();
	const activeStream = `stream/${activeHls.streamId}`;
	assert.equal((await call(`${activeStream}/stop`, "bob", { method: "POST", body: {} })).status, 404);
	assert.equal((await call(`${activeStream}/stop`, "alice", { method: "POST", body: {} })).status, 200);
	assert.equal((await call(`${activeStream}/segment-0.ts`, "alice")).status, 404);
	const revokedHls = await (await chooseAudio("alice", 9)).json();
	const revokedStream = `stream/${revokedHls.streamId}`;
	allowed = false;
	assert.equal((await call(`${revokedStream}/segment-0.ts`, "alice")).status, 404);
	assert.equal((await call(`${revokedStream}/media.m3u8`, "alice")).status, 404);
	assert.deepEqual(segmentRequests, ["9"]);
	allowed = true;
	assert.equal((await call(`${revokedStream}/segment-0.ts`, "alice")).status, 404);
	const reservedHls = await (await chooseAudio("alice", 9)).json();
	const otherHls = await (await chooseAudio("alice", 9)).json();
	stopStatus = 503;
	assert.equal((await call(`stream/${reservedHls.streamId}/stop`, "alice", { method: "POST", body: {} })).status, 503);
	assert.equal((await chooseAudio("alice", 9)).status, 429);
	stopStatus = 204;
	assert.equal((await call(`stream/${otherHls.streamId}/stop`, "alice", { method: "POST", body: {} })).status, 200);
	assert.deepEqual(source.subtitles.map(track => track.index), [2, 4]);
	assert.equal(source.subtitles[1].language, "rus");
	assert.match(source.subtitles[1].label, /embedded/);
	const saved = await (await call("search", "alice", { method: "POST", body: { ...scope, title: "No matching title" } })).json();
	assert.equal(saved.items.length, 1);
	assert.equal(saved.items[0].detail, "Previously selected");
	searchBroken = true;
	const fallback = await (await call("search", "alice", { method: "POST", body: scope })).json();
	assert.equal(fallback.items[0]?.detail, "Previously selected");
	assert.equal(fallback.searchLimited, true);
	searchBroken = false;
	const otherOwner = await (await call("search", "bob", { method: "POST", body: { ...scope, title: "No matching title" } })).json();
	assert.deepEqual(otherOwner.items, []);
	const otherCard = await (await call("search", "alice", { method: "POST", body: { ...scope, metadataId: "metadata2", title: "No matching title" } })).json();
	assert.deepEqual(otherCard.items, []);
	const selectionsForConcurrentCards = await Promise.all(["metadata2", "metadata3"].map(async metadataId => {
		const result = await (await call("search", "alice", { method: "POST", body: { ...scope, metadataId } })).json();
		return result.items[0].id;
	}));
	const simultaneous = await Promise.all(selectionsForConcurrentCards.map(id => call("play", "alice", { method: "POST", body: { selectionId: id } })));
	assert.deepEqual(simultaneous.map(response => response.status), [200, 200]);
	for (const metadataId of ["metadata1", "metadata2", "metadata3"]) {
		const found = await (await call("search", "alice", { method: "POST", body: { ...scope, metadataId, title: "No matching title" } })).json();
		assert.equal(found.items[0]?.detail, "Previously selected");
	}
	const verify = (owner, input) => call("validate-source", owner, { method: "POST", body: input });
	assert.equal((await (await verify("alice", { ...scope, sourceId: source.id, streamId: source.streamId })).json()).valid, true);
	assert.equal((await (await verify("alice", { ...scope, metadataId: "other", sourceId: source.id, streamId: source.streamId })).json()).valid, false);
	assert.equal((await verify("bob", { ...scope, sourceId: source.id, streamId: source.streamId })).status, 404);
	const showScope = { metadataId: "show1", title: "Series", kind: "show", season: 1, episode: 5 };
	const showSearch = await (await call("search", "alice", { method: "POST", body: showScope })).json();
	const showSelection = showSearch.items[0].id;
	episodeNumber = 6;
	assert.equal((await call("play", "alice", { method: "POST", body: { selectionId: showSelection } })).status, 404);
	episodeNumber = 5;
	episodeSeries = "different_series";
	assert.equal((await call("play", "alice", { method: "POST", body: { selectionId: showSelection } })).status, 404);
	episodeSeries = "series1";
	const showSource = await (await call("play", "alice", { method: "POST", body: { selectionId: showSelection } })).json();
	episodeNumber = 6;
	assert.equal((await verify("alice", { ...showScope, sourceId: showSource.id, streamId: showSource.streamId })).status, 404);
	assert.equal((await call(`stream/${showSource.streamId}/media.mp4`, "alice", { range: "bytes=0-3" })).status, 404);
	episodeNumber = 5;
	const stream = `stream/${source.streamId}/media.mp4`;
	const subtitles = `stream/${source.streamId}/subtitle-2.vtt`;
	const embeddedSubtitles = `stream/${source.streamId}/subtitle-4.vtt`;
	assert.equal((await call(subtitles, "bob")).status, 404);
	assert.equal((await call(embeddedSubtitles, "bob")).status, 404);
	for (const index of [3, 5, 6, 7, 8, 10000]) {
		assert.equal((await call(`stream/${source.streamId}/subtitle-${index}.vtt`, "alice")).status, 404);
	}
	assert.equal(subtitleRequests.length, 0);
	const captions = await call(subtitles, "alice");
	assert.equal(captions.status, 200);
	assert.match(captions.headers.get("content-type"), /^text\/vtt/);
	assert.match(await captions.text(), /WEBVTT/);
	const embeddedCaptions = await call(embeddedSubtitles, "alice");
	assert.equal(embeddedCaptions.status, 200);
	assert.match(embeddedCaptions.headers.get("content-type"), /^text\/vtt/);
	assert.match(await embeddedCaptions.text(), /WEBVTT/);
	assert.equal(subtitleRequests[1].path, "/Videos/movie1/source1/Subtitles/4/Stream.vtt");
	assert.match(subtitleRequests[1].auth, /Token="token_alice_123456789"/);
	subtitlePayload = "<html>not a subtitle</html>";
	assert.equal((await call(subtitles, "alice")).status, 422);
	subtitlePayload = "WEBVTT\n" + "x".repeat(1_048_576);
	assert.equal((await call(subtitles, "alice")).status, 422);
	subtitlePayload = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n";
	assert.equal((await call(stream, "bob", { range: "bytes=0-3" })).status, 404);
	const video = await call(stream, "alice", { range: "bytes=0-3" });
	assert.equal(video.status, 206);
	assert.equal(await video.text(), "data");
	itemType = "Episode";
	assert.equal((await call(stream, "alice", { range: "bytes=0-3" })).status, 404);
	assert.equal((await verify("alice", { ...scope, sourceId: source.id, streamId: source.streamId })).status, 404);
	itemType = "Movie";
	allowed = false;
	assert.equal((await call(stream, "alice", { range: "bytes=0-3" })).status, 404);
	const subtitleRequestsBeforeRevocationCheck = subtitleRequests.length;
	assert.equal((await call(subtitles, "alice")).status, 404);
	assert.equal((await call(embeddedSubtitles, "alice")).status, 404);
	assert.equal(subtitleRequests.length, subtitleRequestsBeforeRevocationCheck);
	assert.deepEqual((await (await call("search", "alice", { method: "POST", body: { ...scope, title: "No matching title" } })).json()).items, []);
	allowed = true;
	assert.equal((await call("link", "alice", { method: "POST", body: { username: "alice", password: "test" } })).status, 200);
	assert.equal((await call(stream, "alice", { range: "bytes=0-3" })).status, 404);
	assert.equal((await (await call("search", "alice", { method: "POST", body: { ...scope, title: "No matching title" } })).json()).items[0]?.detail, "Previously selected");
	assert.equal((await call("link", "alice", { method: "POST", body: { username: "bob", password: "test" } })).status, 200);
	assert.deepEqual((await (await call("search", "alice", { method: "POST", body: { ...scope, title: "No matching title" } })).json()).items, []);
	assert.equal((await call("link", "alice", { method: "DELETE" })).status, 200);
	assert.equal((await call(stream, "alice", { range: "bytes=0-3" })).status, 401);
});
