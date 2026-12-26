import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createTorrServer } from "/torrserver.mjs";

const base = "http://torrserver:8090";
let ready = false;
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(`${base}/echo`); if (r.ok) { console.log(`TorrServer version: ${(await r.text()).trim()}`); ready = true; break; } } catch {}
  await delay(1000);
}
assert.ok(ready, "TorrServer did not start");
const bytes = Buffer.from("synthetic test data");
const piece = createHash("sha1").update(bytes).digest();
const info = Buffer.concat([
  Buffer.from(`d6:lengthi${bytes.length}e4:name16:Ryot Fixture.mp412:piece lengthi16384e6:pieces20:`),
  piece,
  Buffer.from("e"),
]);
const torrent = Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]);
const hash = createHash("sha1").update(info).digest("hex");
const client = createTorrServer({ url: base, timeoutMs: 20000 });
const added = await client.add(`magnet:?xt=urn:btih:${hash}`);
assert.equal(added.hash, hash);
const pending = await client.files(hash);
assert.equal(pending.pending, true);
assert.deepEqual(pending.files, []);
const form = new FormData();
form.append("file", new Blob([torrent], { type: "application/x-bittorrent" }), "fixture.torrent");
const upload = await fetch(`${base}/torrent/upload`, { method: "POST", body: form });
assert.ok(upload.ok, `upload status ${upload.status}`);
const value = await upload.json();
assert.match(value.hash, /^[a-f0-9]{40}$/i);
assert.deepEqual(value.file_stats, [{ id: 1, path: "Ryot Fixture.mp4", length: bytes.length }]);
const get = await fetch(`${base}/torrents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "get", hash: value.hash }) });
assert.ok(get.ok, `get status ${get.status}`);
const found = await get.json();
assert.equal(found.hash, value.hash);
assert.deepEqual(found.file_stats, value.file_stats);
const list = await fetch(`${base}/torrents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "list" }) });
assert.ok(list.ok, `list status ${list.status}`);
assert.ok((await list.json()).some(item => item.hash === value.hash));
const files = await client.files(hash);
assert.equal(files.pending, false);
assert.deepEqual(files.files, value.file_stats);
console.log("PASS TorrServer: magnet add pending; synthetic torrent upload, file list, get and list");
