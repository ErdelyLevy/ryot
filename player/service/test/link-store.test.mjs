import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLinkStore, encryptionKey } from "../link-store.mjs";

test("links are encrypted, persist, and are bound to owner and server", async t => {
	const directory = await mkdtemp(join(tmpdir(), "ryot-player-links-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const key = encryptionKey("ab".repeat(32));
	const store = createLinkStore(directory, key, "https://jellyfin.example/");
	const account = { username: "alice", token: "secret-token", userId: "user-a" };
	assert.equal(await store.get("owner-a"), null);
	await store.put("owner-a", account);
	const [filename] = await readdir(directory);
	const encrypted = await readFile(join(directory, filename), "utf8");
	assert.doesNotMatch(encrypted, /alice|secret-token|user-a/);
	assert.deepEqual(await createLinkStore(directory, key, "https://jellyfin.example/").get("owner-a"), account);
	assert.equal(await store.get("owner-b"), null);
	await assert.rejects(createLinkStore(directory, key, "https://other.example/").get("owner-a"));
	await assert.rejects(createLinkStore(directory, encryptionKey("cd".repeat(32)), "https://jellyfin.example/").get("owner-a"));
	const envelope = JSON.parse(encrypted);
	envelope.body = (envelope.body[0] === "A" ? "B" : "A") + envelope.body.slice(1);
	await writeFile(join(directory, filename), JSON.stringify(envelope));
	await assert.rejects(store.get("owner-a"));
	await store.remove("owner-a");
	assert.equal(await store.get("owner-a"), null);
});

test("link encryption requires a 32-byte key", () => {
	assert.throws(() => encryptionKey(""));
	assert.throws(() => encryptionKey("short"));
	assert.equal(encryptionKey(Buffer.alloc(32).toString("base64url")).length, 32);
});
