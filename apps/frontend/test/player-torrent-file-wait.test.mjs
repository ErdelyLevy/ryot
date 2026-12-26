import assert from "node:assert/strict";
import test from "node:test";
import { waitForTorrentFiles } from "../app/lib/player/torrent-file-wait.ts";

test("metadata polling returns files when ready without overlapping requests", async () => {
	const controller = new AbortController();
	const files = [{ id: 1, path: "video.mp4" }];
	let requests = 0;
	let active = false;
	const result = await waitForTorrentFiles(async () => {
		assert.equal(active, false);
		active = true;
		await Promise.resolve();
		active = false;
		return ++requests === 3 ? files : null;
	}, controller.signal, 1000, 5);
	assert.deepEqual(result, files);
	assert.equal(requests, 3);
});

test("metadata polling stops when the deadline expires", async () => {
	let requests = 0;
	const result = await waitForTorrentFiles(async () => {
		requests++;
		return null;
	}, new AbortController().signal, 30, 1000);
	assert.equal(result, null);
	assert.equal(requests, 1);
});

test("metadata polling aborts a pending request and discards a late response", async () => {
	const controller = new AbortController();
	let complete;
	let requestSignal;
	const result = waitForTorrentFiles(signal => {
		requestSignal = signal;
		return new Promise(resolve => { complete = resolve; });
	}, controller.signal, 1000, 5);
	controller.abort();
	assert.ok(requestSignal.aborted);
	complete([{ id: 1, path: "stale.mp4" }]);
	await assert.rejects(result, { name: "AbortError" });
});

test("metadata polling cancels the delay and propagates request failures", async () => {
	const controller = new AbortController();
	let requests = 0;
	const result = waitForTorrentFiles(async () => {
		requests++;
		return null;
	}, controller.signal, 1000, 500);
	await Promise.resolve();
	controller.abort();
	await assert.rejects(result, { name: "AbortError" });
	assert.equal(requests, 1);
	await assert.rejects(waitForTorrentFiles(async () => {
		throw new Error("Unavailable");
	}, new AbortController().signal, 1000, 5), /Unavailable/);
});
