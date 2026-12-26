import assert from "node:assert/strict";
import test from "node:test";
import { createTorrentSelections } from "../torrent-selections.mjs";

const scope = { owner: "alice", metadataId: "card", episodeKey: "show:1:5" };
const hash = "ab".repeat(20);
test("normalizes magnet and binds short-lived handle to owner, card and episode", async () => {
	let time = 10;
	let sent;
	let calls = 0;
	const manager = createTorrentSelections({ now: () => time, ttl: 100, limit: 1,
		resolveSelection: async (id, received) => { assert.equal(id, "selection"); assert.deepEqual(received, scope); return `magnet:?xt=urn:btih:${hash}&tr=http://internal/&xs=http://internal/`; },
		add: async magnet => { sent = magnet; return { hash }; },
		files: async () => { calls++; return { pending: true, files: [] }; },
	});
	const started = await manager.start("selection", scope);
	assert.equal(sent, `magnet:?xt=urn%3Abtih%3A${hash}`);
	assert.doesNotMatch(JSON.stringify(started), /magnet|internal|abababab/);
	for (const changed of [{ owner: "bob" }, { metadataId: "other" }, { episodeKey: "show:1:6" }])
		await assert.rejects(manager.poll(started.handle, { ...scope, ...changed }), { code: "selection_unavailable" });
	assert.equal(calls, 1);
	assert.deepEqual(await manager.poll(started.handle, scope), started);
	time = 110;
	await assert.rejects(manager.poll(started.handle, scope), { code: "selection_unavailable" });
});

test("rejects remote links and malformed magnets before contacting TorrServer", async () => {
	for (const link of ["http://127.0.0.1/secret", "magnet:?xt=invalid", `magnet:?xt=urn:btih:${hash}&xt=urn:btih:${hash}`]) {
		const manager = createTorrentSelections({ resolveSelection: async () => link, add: async () => assert.fail("unexpected add"), files: async () => assert.fail("unexpected files") });
		await assert.rejects(manager.start("selection", scope), { code: "unsupported_selection" });
	}
});

test("returns only safe file fields and evicts old handles", async () => {
	const manager = createTorrentSelections({ limit: 1, resolveSelection: async () => `magnet:?xt=urn:btih:${hash}`,
		add: async () => ({ hash }), files: async () => ({ pending: false, files: [{ id: 1, path: "Episode.mp4", length: 19, hash, secret: "hidden" }] }) });
	const first = await manager.start("one", scope);
	assert.deepEqual(first.files, [{ id: 1, path: "Episode.mp4", length: 19 }]);
	await manager.start("two", scope);
	await assert.rejects(manager.poll(first.handle, scope), { code: "selection_unavailable" });
});
