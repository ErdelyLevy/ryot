import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { createJellyfin, ServiceError } from "../jellyfin.mjs";

test("Jellyfin searches the requested episode with the user's token", async t => {
	const calls = [];
	const server = createServer((request, response) => {
		const url = new URL(request.url, "http://localhost");
		calls.push({ path: url.pathname, params: url.searchParams, auth: request.headers.authorization });
		response.setHeader("content-type", "application/json");
		if (url.pathname === "/jf/Items") {
			response.end(JSON.stringify({ Items: [{ Id: "series1", Name: "Example", Type: "Series" }] }));
		} else if (url.pathname === "/jf/Shows/series1/Episodes") {
			response.end(JSON.stringify({ Items: [
				{ Id: "ep4", SeriesId: "series1", Type: "Episode", ParentIndexNumber: 1, IndexNumber: 4, Name: "Four" },
				{ Id: "ep5", SeriesId: "actual_series", Type: "Episode", ParentIndexNumber: 1, IndexNumber: 5, Name: "Five" },
				{ Id: "multi", SeriesId: "series1", Type: "Episode", ParentIndexNumber: 1, IndexNumber: 5, IndexNumberEnd: 6, Name: "Five and six" },
			] }));
		} else {
			response.writeHead(404).end();
		}
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise(resolve => server.close(resolve)));
	const adapter = createJellyfin(`http://127.0.0.1:${server.address().port}/jf`);
	const result = await adapter.search("ryot-user", { userId: "jf-user", token: "individual-token" }, {
		title: "Example", kind: "show", season: 1, episode: 5,
	});
	assert.deepEqual(result.items.map(item => item.itemId), ["ep5"]);
	assert.equal(result.items[0].seriesId, "actual_series");
	assert.match(result.items[0].detail, /S1E5/);
	assert.equal(calls.length, 2);
	assert.ok(calls.every(call => call.auth.includes('Token="individual-token"')));
	assert.ok(calls.every(call => call.params.get("userId") === "jf-user"));
	assert.equal(calls[0].params.get("searchTerm"), "Example");
});

test("Jellyfin accepts only browser-compatible direct sources and refuses redirects", async t => {
	let mode = "valid";
	const server = createServer((request, response) => {
		const path = new URL(request.url, "http://localhost").pathname;
		if (mode === "redirect") return response.writeHead(302, { location: "http://127.0.0.1:1/" }).end();
		response.setHeader("content-type", "application/json");
		if (path === "/Items/item1") return response.end(JSON.stringify({ Id: "item1" }));
		if (path === "/Items/item1/PlaybackInfo") return response.end(JSON.stringify({ MediaSources: [{
			Id: "source1", Container: mode === "container" ? "mkv" : "mp4", SupportsDirectPlay: mode !== "disabled",
			MediaStreams: [{ Type: "Video", Codec: mode === "video" ? "hevc" : "h264" }, { Type: "Audio", Codec: mode === "audio" ? "ac3" : "aac" }],
		}] }));
		response.writeHead(404).end();
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise(resolve => server.close(resolve)));
	const adapter = createJellyfin(`http://127.0.0.1:${server.address().port}`);
	const account = { userId: "user1", token: "individual-token" };
	assert.equal((await adapter.resolve("owner1", account, "item1")).id, "source1");
	for (const [next, code] of [["container", "UNSUPPORTED_CONTAINER"], ["video", "UNSUPPORTED_VIDEO"], ["audio", "UNSUPPORTED_AUDIO"], ["disabled", "DIRECT_PLAY_UNAVAILABLE"]]) {
		mode = next;
		await assert.rejects(adapter.resolve("owner1", account, "item1"), error => error instanceof ServiceError && error.status === 422 && error.code === code);
	}
	mode = "redirect";
	await assert.rejects(adapter.item("owner1", account, "item1"), error => error instanceof ServiceError && error.status === 503);
});

test("provider ID can match a differently named movie without exposing other results", async t => {
	const calls = [];
	const server = createServer((request, response) => {
		const url = new URL(request.url, "http://localhost");
		calls.push(url.searchParams);
		response.setHeader("content-type", "application/json");
		if (url.searchParams.has("searchTerm")) return response.end(JSON.stringify({ Items: [] }));
		return response.end(JSON.stringify({ Items: [
			{ Id: "wrong", Type: "Movie", Name: "Other", ProviderIds: { Tmdb: "99" } },
			{ Id: "match", Type: "Movie", Name: "Localized name", ProviderIds: { Tmdb: "42" } },
		] }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise(resolve => server.close(resolve)));
	const adapter = createJellyfin(`http://127.0.0.1:${server.address().port}`);
	const result = await adapter.search("owner", { userId: "user", token: "individual-token" }, {
		kind: "movie", title: "Original name", providerIds: { Tmdb: "42" },
	});
	assert.deepEqual(result.items.map(item => item.itemId), ["match"]);
	assert.equal(result.searchLimited, false);
	assert.equal(calls.length, 2);
	assert.equal(calls[1].get("userId"), "user");
	assert.equal(calls[1].get("limit"), "128");
});

test("provider scan is bounded and reports incomplete results", async t => {
	let scans = 0;
	const server = createServer((request, response) => {
		const url = new URL(request.url, "http://localhost");
		response.setHeader("content-type", "application/json");
		if (url.searchParams.has("searchTerm")) return response.end(JSON.stringify({ Items: [] }));
		scans++;
		return response.end(JSON.stringify({ Items: Array.from({ length: 128 }, (_, i) => ({
			Id: `item${scans}_${i}`, Name: "Other", Type: "Movie", ProviderIds: { Tmdb: "99" },
		})) }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise(resolve => server.close(resolve)));
	const adapter = createJellyfin(`http://127.0.0.1:${server.address().port}`);
	const result = await adapter.search("owner", { userId: "user", token: "individual-token" }, {
		kind: "movie", title: "Missing", providerIds: { Tmdb: "42" },
	});
	assert.equal(scans, 4);
	assert.equal(result.searchLimited, true);
	assert.deepEqual(result.items, []);
});

test("MAL IDs match Jellyfin's MyAnimeList provider name", async t => {
	const server = createServer((request, response) => {
		const url = new URL(request.url, "http://localhost");
		response.setHeader("content-type", "application/json");
		if (url.pathname === "/Items") return response.end(JSON.stringify({ Items: url.searchParams.has("searchTerm") ? [] : [
			{ Id: "series", Name: "Different name", Type: "Series", ProviderIds: { MyAnimeList: "123" } },
		] }));
		return response.end(JSON.stringify({ Items: [{ Id: "episode", SeriesId: "series", Type: "Episode", ParentIndexNumber: 1, IndexNumber: 5 }] }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise(resolve => server.close(resolve)));
	const adapter = createJellyfin(`http://127.0.0.1:${server.address().port}`);
	const result = await adapter.search("owner", { userId: "user", token: "individual-token" }, {
		kind: "anime", title: "Original name", episode: 5, providerIds: { Mal: "123" },
	});
	assert.deepEqual(result.items.map(item => item.itemId), ["episode"]);
});

test("failed provider scan keeps name matches and reports incomplete results", async t => {
	const server = createServer((request, response) => {
		const url = new URL(request.url, "http://localhost");
		if (!url.searchParams.has("searchTerm")) return response.writeHead(503).end();
		response.setHeader("content-type", "application/json");
		response.end(JSON.stringify({ Items: [{ Id: "named", Name: "Example", Type: "Movie" }] }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise(resolve => server.close(resolve)));
	const adapter = createJellyfin(`http://127.0.0.1:${server.address().port}`);
	const result = await adapter.search("owner", { userId: "user", token: "individual-token" }, {
		kind: "movie", title: "Example", providerIds: { Tmdb: "42" },
	});
	assert.deepEqual(result.items.map(item => item.itemId), ["named"]);
	assert.equal(result.searchLimited, true);
});

test("search respects the caller's deadline when Jellyfin stalls", async t => {
	const server = createServer((request, response) => {
		request.on("close", () => response.destroy());
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise(resolve => server.close(resolve)));
	const adapter = createJellyfin(`http://127.0.0.1:${server.address().port}`);
	await assert.rejects(adapter.search("owner", { userId: "user", token: "individual-token" }, {
		kind: "movie", title: "Example",
	}, AbortSignal.timeout(100)), error => error instanceof ServiceError && error.status === 503);
});
