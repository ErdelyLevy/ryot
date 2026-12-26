import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

test("Registration and playback grants work without configured indexes, with strict owner/episode scope", async t => {
	const reserved = createServer().listen(0, "127.0.0.1");
	await once(reserved, "listening");
	const port = reserved.address().port;
	await new Promise(resolve => reserved.close(resolve));
	const key = "test-internal-key-0123456789-abcdefgh";
	const child = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], { env: {
		...process.env, HOST: "127.0.0.1", PORT: String(port), RYOT_PLAYER_INTERNAL_KEY: key,
		JELLYFIN_URL: "", TORZNAB_API_KEY: "", TORZNAB_URL: "",
	}, stdio: "ignore", windowsHide: true });
	t.after(async () => { if (child.exitCode === null) { child.kill(); await once(child, "exit"); } });
	const base = `http://127.0.0.1:${port}`;
	let ready = false;
	for (let i = 0; i < 100 && !ready; i++) {
		ready = await fetch(`${base}/health`).then(r => r.ok).catch(() => false);
		if (!ready) await delay(50);
	}
	assert.ok(ready);
	const post = (path, body, owner = "alice", internalKey = key) => fetch(`${base}/v1/${path}`, { method: "POST", headers: { "content-type": "application/json", "x-player-key": internalKey, "x-ryot-user-id": owner }, body: JSON.stringify(body) });
	const episode = { metadataId: "card", kind: "show", season: 1, episode: 5 };
	const magnet = `magnet:?xt=urn:btih:${"a".repeat(40)}`;
	const registration = { ...episode, magnet: magnet + "&tr=https%3A%2F%2Fprivate.example%2Fsecret" };
	assert.equal((await post("torznab/search", { ...episode, query: "Film" })).status, 503);
	assert.equal((await post("torznab/search", { ...episode, query: "Film", source: "http://attacker" })).status, 400);
	assert.equal((await post("torznab/register", registration, "alice", "wrong")).status, 403);
	assert.equal((await post("torznab/register", { ...registration, magnet: "https://private.example/secret" })).status, 422);
	const response = await post("torznab/register", registration);
	assert.equal(response.status, 200);
	const { id } = await response.json();
	assert.match(id, /^b_[a-z0-9-]+$/);
	const input = { ...episode, selectionId: id };
	assert.equal((await post("torznab/resolve", input, "bob")).status, 404);
	assert.equal((await post("torznab/resolve", { ...input, episode: 6 })).status, 404);
	assert.equal((await post("torznab/resolve", { ...input, selectionId: id.replace(/^b_/, "j_") })).status, 404);
	assert.deepEqual(await (await post("torznab/resolve", input)).json(), { magnet });
	const grantResponse = await post("torznab/source", { ...input, fileId: 2 });
	assert.equal(grantResponse.status, 200);
	const grant = await grantResponse.json();
	assert.deepEqual(await (await post("validate-source", { ...episode, ...grant })).json(), { valid: true });
	assert.deepEqual(await (await post("validate-source", { ...episode, episode: 6, ...grant })).json(), { valid: false });
});
