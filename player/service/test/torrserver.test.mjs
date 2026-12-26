import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createTorrServer } from "../torrserver.mjs";

const hash = "0123456789abcdef0123456789abcdef01234567";
test("adds validated magnet and returns bounded file metadata", async t => {
	const calls = [];
	const server = createServer(async (req, res) => {
		let body = ""; for await (const chunk of req) body += chunk;
		calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
		res.end(JSON.stringify(calls.at(-1).body.action === "add" ? { hash } : { hash, file_stats: [{ id: 1, path: "Episode.mp4", length: 19 }] }));
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => server.close());
	const client = createTorrServer({ url: `http://127.0.0.1:${server.address().port}`, username: "user", password: "secret" });
	assert.deepEqual(await client.add(`magnet:?xt=urn:btih:${hash}`), { hash });
	assert.deepEqual(await client.add("magnet:?xt=urn:btih:AERUKZ4JVPG66AJDIVTYTK6N54ASGRLH"), { hash });
	await assert.rejects(client.add(`magnet:?xt=urn:btih:${"f".repeat(40)}`), { code: "invalid_response" });
	assert.deepEqual(await client.files(hash), { files: [{ id: 1, path: "Episode.mp4", length: 19 }], pending: false });
	assert.equal(calls[0].path, "/torrents"); assert.match(calls[0].auth, /^Basic /);
	for (const value of ["http://example.test/", "magnet:?xt=urn:btih:bad", `magnet:?xt=urn:btih:${hash}&xt=urn:btih:${hash}`]) await assert.rejects(client.add(value), { code: "invalid_magnet" });
	await assert.rejects(client.files("../x"), { code: "invalid_hash" });
});

test("rejects redirects, malformed and oversized responses without leaking upstream data", async t => {
	let mode = "redirect";
	const server = createServer((req, res) => {
		if (mode === "redirect") { res.writeHead(302, { location: "http://example.test/secret" }); res.end(); }
		else if (mode === "large") res.end("x".repeat(1024 * 1024 + 1));
		else res.end(JSON.stringify({ hash, file_stats: [{ id: 1, path: "x", length: -1 }] }));
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => server.close());
	const client = createTorrServer({ url: `http://127.0.0.1:${server.address().port}` });
	await assert.rejects(client.files(hash), { code: "unavailable", message: "TorrServer request failed" });
	mode = "large"; await assert.rejects(client.files(hash), { code: "response_too_large" });
	mode = "invalid"; await assert.rejects(client.files(hash), { code: "invalid_response" });
});
