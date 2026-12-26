import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { hash } = JSON.parse(await readFile("/data/result.json", "utf8"));
const target = new URL("http://torrserver:8090/stream");
target.searchParams.set("link", hash);
target.searchParams.set("index", "1");
target.searchParams.set("play", "1");
const response = await fetch(target, { headers: { Range: "bytes=0-99", Connection: "close" }, signal: AbortSignal.timeout(60000) });
await response.body?.cancel();
assert.equal(response.status, 401, "Anonymous stream from another client must require authentication");
console.log("PASS TorrServer: anonymous stream denied");
