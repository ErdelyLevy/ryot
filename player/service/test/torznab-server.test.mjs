import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("Torznab search requires Ryot identity and keeps upstream links secret", async t => {
	const hash = "0123456789abcdef0123456789abcdef01234567";
	const magnet = `magnet:?xt=urn:btih:${hash}`;
	const tracker = encodeURIComponent("udp://tracker.opentrackr.org:1337/announce");
	let includeTrackers = true;
	const upstream = createServer((req, res) => {
		const url = new URL(req.url, "http://localhost");
		assert.equal(url.searchParams.get("apikey"), "private-key");
		const parameters = includeTrackers ? `&amp;tr=${tracker}&amp;tr=${encodeURIComponent("udp://tracker.opentrackr.org:1337/announce?secret=1")}` : "";
		res.end(url.searchParams.get("t") === "caps" ? '<caps><searching><search available="yes" supportedParams="q"/></searching></caps>' : `<rss><channel><item><title>Film</title><link>https://private.example/file?secret=1</link><torznab:attr name="magneturl" value="${magnet}${parameters}"/></item></channel></rss>`);
	});
	upstream.listen(0, "127.0.0.1"); await once(upstream, "listening");
	t.after(() => new Promise(resolve => upstream.close(resolve)));
	const reserved = createServer(); reserved.listen(0, "127.0.0.1"); await once(reserved, "listening");
	const port = reserved.address().port; await new Promise(resolve => reserved.close(resolve));
	const key = "test-internal-key-0123456789-abcdefgh";
	const child = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], { env: {
		...process.env, HOST: "127.0.0.1", PORT: String(port), JELLYFIN_URL: "http://127.0.0.1:1234",
		RYOT_PLAYER_INTERNAL_KEY: key, RYOT_PLAYER_LINK_KEY: "ab".repeat(32), TORZNAB_API_KEY: "private-key",
		TORZNAB_URL: `http://127.0.0.1:${upstream.address().port}/api`,
	}, stdio: "ignore", windowsHide: true });
	t.after(async () => { if (child.exitCode === null) { child.kill(); await once(child, "exit"); } });
	const base = `http://127.0.0.1:${port}`;
	let ready = false; for (let i = 0; i < 100 && !ready; i++) { ready = await fetch(`${base}/health`).then(r => r.ok).catch(() => false); if (!ready) await delay(50); }
	assert.ok(ready);
	const call = (owner, internalKey, body = { query: "Film", metadataId: "card", kind: "movie" }) => fetch(`${base}/v1/torznab/search`, { method: "POST", headers: { "content-type": "application/json", "x-player-key": internalKey, "x-ryot-user-id": owner }, body: JSON.stringify(body) });
	assert.equal((await call("alice", "wrong")).status, 403);
	assert.equal((await call("bad user", key)).status, 403);
	assert.equal((await call("alice", key, { query: "Film", url: "http://attacker" })).status, 400);
	for (const input of [{ query: "Film" }, { query: "Film", metadataId: "card", kind: "show", season: 1 }, { query: "Film", metadataId: "card", kind: "anime", episode: 0 }, { query: "Film", metadataId: "bad id", kind: "movie" }, { query: "Film", metadataId: "card", kind: "movie", owner: "bob" }]) assert.equal((await call("alice", key, input)).status, 400);
	for (const owner of ["alice", "bob"]) {
		const response = await call(owner, key); assert.equal(response.status, 200);
		const text = await response.text(); assert.doesNotMatch(text, /private|secret|https/); assert.equal(JSON.parse(text).items[0].title, "Film");
	}
	const selection = (await (await call("alice", key)).json()).items[0].id;
	const post = (path, owner, body) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-player-key": key, "x-ryot-user-id": owner }, body: JSON.stringify(body) });
	const resolveInput = { selectionId: selection, metadataId: "card", kind: "movie" };
	assert.equal((await post("/v1/torznab/resolve", "bob", resolveInput)).status, 404);
	assert.deepEqual(await (await post("/v1/torznab/resolve", "alice", resolveInput)).json(), { magnet: `${magnet}&tr=${tracker}` });
	const input = { selectionId: selection, metadataId: "card", kind: "movie", fileId: 1 };
	assert.equal((await post("/v1/torznab/source", "bob", input)).status, 404);
	assert.equal((await post("/v1/torznab/source", "alice", { ...input, metadataId: "other" })).status, 404);
	assert.equal((await post("/v1/torznab/source", "alice", { ...input, fileId: -1 })).status, 400);
	const first = await (await post("/v1/torznab/source", "alice", input)).json();
	const second = await (await post("/v1/torznab/source", "alice", input)).json();
	const different = await (await post("/v1/torznab/source", "alice", { ...input, fileId: 2 })).json();
	assert.equal(first.sourceId, second.sourceId); assert.notEqual(first.streamId, second.streamId); assert.notEqual(first.sourceId, different.sourceId);
	includeTrackers = false;
	const hashOnlySelection = (await (await call("alice", key)).json()).items[0].id;
	assert.deepEqual(await (await post("/v1/torznab/resolve", "alice", { ...resolveInput, selectionId: hashOnlySelection })).json(), { magnet });
	const hashOnlySource = await (await post("/v1/torznab/source", "alice", { ...input, selectionId: hashOnlySelection })).json();
	assert.equal(hashOnlySource.sourceId, first.sourceId);
	assert.doesNotMatch(JSON.stringify(first), /0123456789abcdef|magnet|secret/);
	const validation = { metadataId: "card", kind: "movie", ...first };
	assert.deepEqual(await (await post("/v1/validate-source", "alice", validation)).json(), { valid: true });
	assert.deepEqual(await (await post("/v1/validate-source", "alice", { ...validation, metadataId: "other" })).json(), { valid: false });
	assert.equal((await post("/v1/validate-source", "bob", validation)).status, 404);
	assert.equal((await post("/v1/validate-source", "alice", { ...validation, streamId: `t_${"a".repeat(30)}` })).status, 401);
	assert.equal((await post("/v1/validate-source", "alice", { ...validation, streamId: `t_${"a".repeat(32)}` })).status, 404);
});
