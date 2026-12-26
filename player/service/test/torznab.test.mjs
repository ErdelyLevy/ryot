import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createSelectionStore, createTorznab, publicMagnet } from "../torznab.mjs";

test("only public btih and exactly allowed trackers leave the service", () => {
	const hash = "0123456789abcdef0123456789abcdef01234567";
	const magnet = `magnet:?xt=urn:btih:${hash}`;
	const allowed = [
		"udp://tracker.opentrackr.org:1337/announce",
		"udp://open.demonii.com:1337/announce",
		"udp://open.stealth.si:80/announce",
		"udp://tracker.torrent.eu.org:451/announce",
	];
	const rejected = [
		"udp://user:secret@tracker.opentrackr.org:1337/announce",
		"udp://tracker.opentrackr.org:1337/announce?token=secret",
		"udp://tracker.opentrackr.org:1337/announce#secret",
		"udp://tracker.opentrackr.org.attacker.test:1337/announce",
		"udp://tracker.opentrackr.org:1337/announce/secret",
		"udp://tracker.opentrackr.org:1338/announce",
		"udp://127.0.0.1:1337/announce",
		"http://tracker.opentrackr.org:1337/announce",
		"udp://tracker.opentrackr.org:1337/announce%00",
	];
	const parameters = values => values.map(tracker => `&tr=${encodeURIComponent(tracker)}`).join("");
	assert.equal(publicMagnet(magnet + parameters([...allowed, ...rejected, allowed[0]]) + "&xs=https%3A%2F%2Fprivate.test%2Fsecret&dn=secret"), magnet + parameters(allowed));
	assert.equal(publicMagnet(magnet + parameters(rejected)), magnet);
	assert.equal(publicMagnet(magnet), magnet);
	assert.equal(publicMagnet(`magnet:?xt=urn:btih:${hash}&tr=https%3A%2F%2Ftracker%2Fsecret`), `magnet:?xt=urn:btih:${hash}`);
	assert.equal(publicMagnet(`magnet:?xt=urn:btih:${"A".repeat(32)}`), `magnet:?xt=urn:btih:${"0".repeat(40)}`);
	for (const value of ["https://example.test/secret", "magnet:?xt=urn:btih:bad", `magnet:?xt=urn:btih:${hash}&xt=urn:btih:${hash}`]) assert.throws(() => publicMagnet(value), { code: "unsupported_selection" });
});

const caps = '<caps><searching><search available="yes" supportedParams="q"/><tv-search available="yes" supportedParams="q,season,ep"/></searching></caps>';
test("caps, supported parameters and opaque search results", async t => {
	const requests = [];
	const server = createServer((req, res) => {
		const url = new URL(req.url, "http://localhost"); requests.push(url);
		res.end(url.searchParams.get("t") === "caps" ? caps : '<rss><channel><item><title>Episode 5</title><link>https://private.example/download?apikey=secret</link><torznab:attr name="seeders" value="9"/></item></channel></rss>');
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => server.close());
	const client = createTorznab({ url: `http://127.0.0.1:${server.address().port}/api`, apiKey: "secret" });
	const found = await client.search({ mode: "tvsearch", query: "show", season: 1, ep: 5 });
	assert.equal(found[0].seeders, 9); assert.doesNotMatch(JSON.stringify(found), /secret|https|magnet/);
	assert.equal(requests[1].searchParams.get("season"), "1");
	const scope = { owner: "alice", metadataId: "card", episodeKey: "show:1:5" };
	const scoped = await client.search({ query: "show" }, scope);
	assert.doesNotMatch(JSON.stringify(scoped), /secret|https|magnet/);
	assert.equal(client.resolveSelection(scoped[0].id, scope), "https://private.example/download?apikey=secret");
	assert.throws(() => client.resolveSelection(scoped[0].id, { ...scope, owner: "bob" }), { code: "selection_unavailable" });
	assert.throws(() => client.resolveSelection(found[0].id, scope), { code: "selection_unavailable" });
	await assert.rejects(client.search({ query: "show", season: 1 }), { code: "invalid_query" });
});
test("Internet Archive results omit placeholder peer counts", async t => {
	const rss = `<rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
		<item><title>Archive film</title><link>https://example.test/one</link>
			<jackettindexer id="internetarchive">Internet Archive</jackettindexer>
			<torznab:attr name="seeders" value="1"/><torznab:attr name="peers" value="2"/>
		</item>
		<item><title>Other film</title><link>https://example.test/two</link>
			<jackettindexer id="otherindexer">Other Indexer</jackettindexer>
			<torznab:attr name="seeders" value="1"/><torznab:attr name="peers" value="2"/>
		</item>
		<item><title>Unknown indexer film</title><link>https://example.test/three</link>
			<torznab:attr name="seeders" value="1"/><torznab:attr name="peers" value="2"/>
		</item>
	</channel></rss>`;
	const server = createServer((req, res) => {
		const url = new URL(req.url, "http://localhost");
		res.end(url.searchParams.get("t") === "caps" ? caps : rss);
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => server.close());
	const client = createTorznab({ url: `http://127.0.0.1:${server.address().port}/api`, apiKey: "secret" });
	const found = await client.search({ query: "film" });
	assert.deepEqual(found.map(({ title, seeders, peers }) => ({ title, seeders, peers })), [
		{ title: "Archive film", seeders: null, peers: null },
		{ title: "Other film", seeders: 1, peers: 2 },
		{ title: "Unknown indexer film", seeders: 1, peers: 2 },
	]);
});

test("rejects unsafe XML, redirects and oversize responses", async t => {
	let response = '<!DOCTYPE x [<!ENTITY x "boom">]><caps/>';
	const server = createServer((req, res) => { if (response === "redirect") { res.writeHead(302, { location: "http://example.org" }); res.end(); } else res.end(response); });
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => server.close());
	const client = createTorznab({ url: `http://127.0.0.1:${server.address().port}/api`, apiKey: "secret" });
	await assert.rejects(client.capabilities(), { code: "invalid_xml" });
	response = "redirect"; await assert.rejects(client.capabilities(), { code: "unavailable" });
	response = "x".repeat(2 * 1024 * 1024 + 1); await assert.rejects(client.capabilities(), { code: "response_too_large" });
});

test("selection handles require owner, card and episode and expire or evict", () => {
	let time = 10;
	const store = createSelectionStore({ limit: 2, ttl: 100, now: () => time });
	const scope = { owner: "alice", metadataId: "card", episodeKey: "show:1:5" };
	const link = "magnet:?xt=private";
	const first = store.put(scope, link);
	assert.equal(store.resolve(first, scope), link);
	for (const other of [{ ...scope, owner: "bob" }, { ...scope, metadataId: "other" }, { ...scope, episodeKey: "show:1:6" }, { owner: "alice", metadataId: "card" }])
		assert.throws(() => store.resolve(first, other), { code: "selection_unavailable" });
	assert.throws(() => store.resolve("forged", scope), { code: "selection_unavailable" });
	store.put(scope, link); const third = store.put(scope, link);
	assert.throws(() => store.resolve(first, scope), { code: "selection_unavailable" });
	time = 110;
	assert.throws(() => store.resolve(third, scope), { code: "selection_unavailable" });
	assert.throws(() => store.put({ owner: "alice", metadataId: "card" }, link), { code: "invalid_selection" });
});
