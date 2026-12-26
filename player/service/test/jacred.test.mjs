import test from "node:test";
import assert from "node:assert/strict";
import { createJacred } from "../jacred.mjs";

const scope = { owner: "alice", metadataId: "card", episodeKey: "show:1:5" };
const magnet = `magnet:?xt=urn:btih:${"a".repeat(40)}`;

test("JacRed normalizes actual JSON fields and keeps selections scoped", async () => {
	const adapter = createJacred({ fetchImpl: async (url, options) => {
		assert.equal(url.origin + url.pathname, "https://jac-red.ru/api/v2.0/indexers/all/results");
		assert.equal(url.searchParams.get("query"), "Film & season");
		assert.equal(options.redirect, "error");
		const privateMagnet = `${magnet}&tr=${encodeURIComponent("https://private.example/secret")}&dn=private`;
		return Response.json({ Results: [
			{ Title: "Film", MagnetUri: privateMagnet, Seeders: 8, Peers: "2", Size: 100, Details: "https://private.example/secret", Tracker: "rutor, kinozal", info: { voices: ["Studio"], quality: 1080, seasons: [1, 2] } },
			{ Title: "https://private.example/secret", MagnetUri: magnet },
			{ Title: "Invalid magnet", MagnetUri: "https://private.example/secret" },
			{ Title: "Another film", MagnetUri: magnet, Seeders: -1, Peers: false, Size: "invalid" },
		] });
	} });
	const found = await adapter.search({ query: "Film & season" }, scope);
	assert.deepEqual(found.map(({ title, seeders, peers, size }) => ({ title, seeders, peers, size })), [
		{ title: "Film", seeders: 8, peers: 2, size: 100 },
		{ title: "Another film", seeders: null, peers: null, size: null },
	]);
	assert.doesNotMatch(JSON.stringify(found), /private|magnet:/);
	assert.deepEqual(found[0].tracker, ["rutor", "kinozal"]);
	assert.deepEqual(found[0].voices, ["Studio"]);
	assert.deepEqual(found[0].quality, ["1080"]);
	assert.deepEqual(found[0].season, ["1", "2"]);
	assert.equal(adapter.resolveSelection(found[0].id, scope), magnet);
	for (const other of [{ ...scope, owner: "bob" }, { ...scope, metadataId: "other" }, { ...scope, episodeKey: "show:1:6" }])
		assert.throws(() => adapter.resolveSelection(found[0].id, other), { code: "selection_unavailable" });
});

test("JacRed rejects malformed responses and bounds payloads", async () => {
	let response;
	const adapter = createJacred({ fetchImpl: async () => response() });
	response = () => Response.json({ unexpected: [] });
	await assert.rejects(adapter.search({ query: "Film" }, scope), { code: "invalid_response" });
	response = () => new Response("x".repeat(2 * 1024 * 1024 + 1));
	await assert.rejects(adapter.search({ query: "Film" }, scope), { code: "response_too_large" });
	response = () => new Response(null, { status: 401 });
	await assert.rejects(adapter.search({ query: "Film" }, scope), { code: "upstream_error" });
	await assert.rejects(adapter.search({ query: " " }, scope), { code: "invalid_query" });
});
