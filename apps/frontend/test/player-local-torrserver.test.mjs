import assert from "node:assert/strict";
import test from "node:test";
import { localVideoUrl } from "../app/lib/player/local-torrserver-url.ts";

test("local stream is bound to loopback, validated hash, port and file", () => {
  const hash = "0123456789abcdef0123456789abcdef01234567";
  const url = new URL(localVideoUrl(8090, hash, 2));
  assert.equal(url.origin, "http://127.0.0.1:8090");
  assert.equal(url.searchParams.get("link"), hash);
  assert.equal(url.searchParams.get("index"), "2");
  assert.equal(url.username, "");
  for (const [port, value, index] of [[0, hash, 1], [65536, hash, 1], [8090, "x&secret=1", 1], [8090, hash, -1], [8090, hash, 1.5]]) {
    assert.throws(() => localVideoUrl(port, value, index));
  }
});
