import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const base = "http://torrserver:8090";
const torrent = await readFile("/data/fixture.torrent");
const video = await readFile("/data/fixture.mp4");
const authorization = `Basic ${Buffer.from("probe:probe-pass").toString("base64")}`;
let ready = false;
for (let i = 0; i < 60 && !ready; i++) {
  try { ready = (await fetch(`${base}/echo`, { signal: AbortSignal.timeout(1000) })).ok; } catch {}
  if (!ready) await delay(1000);
}
assert.ok(ready, "TorrServer did not start");
const form = new FormData();
form.append("file", new Blob([torrent], { type: "application/x-bittorrent" }), "fixture.torrent");
const upload = await fetch(`${base}/torrent/upload`, { method: "POST", headers: { authorization }, body: form });
assert.equal(upload.status, 200);
const item = await upload.json();
assert.match(item.hash, /^[a-f0-9]{40}$/i);
console.log("Fixture torrent uploaded");
const target = new URL(`${base}/stream`);
target.searchParams.set("link", item.hash);
target.searchParams.set("index", "1");
target.searchParams.set("play", "1");
const response = await fetch(target, { headers: { authorization, Range: "bytes=0-99" }, signal: AbortSignal.timeout(60000) });
assert.equal(response.status, 206);
assert.match(response.headers.get("content-range"), /^bytes 0-99\//);
assert.deepEqual(Buffer.from(await response.arrayBuffer()), video.subarray(0, 100));
await writeFile("/data/result.json", JSON.stringify({ hash: item.hash, length: video.length }));
console.log("PASS TorrServer: authenticated synthetic video from isolated Transmission peer with Range");
