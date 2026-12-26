import assert from "node:assert/strict";
import test from "node:test";
import { jellyfinAudioInput, jellyfinMediaContentType, matchesAudioSwitch, parseJellyfinSource, stopAfterPageHide } from "../app/lib/player/jellyfin-stream.ts";

const grant = "a".repeat(32);
const source = {
	id: "same-file",
	streamId: grant,
	type: "mp4",
	audioTracks: [{ index: 2, language: "eng", label: "English" }, { index: 3, language: "rus", label: "Russian" }],
	subtitles: [{ index: 1, language: "eng", label: "English" }],
};

test("audio switching requires a new grant for the same source and requested track", () => {
	const selected = { ...source, type: "hls", selectedAudioIndex: 3, streamId: "b".repeat(32) };
	assert.ok(matchesAudioSwitch(source, parseJellyfinSource(selected), 3));
	assert.ok(!matchesAudioSwitch(source, parseJellyfinSource({ ...selected, id: "other-file" }), 3));
	assert.ok(!matchesAudioSwitch(source, parseJellyfinSource({ ...selected, streamId: grant }), 3));
	assert.ok(!matchesAudioSwitch(source, parseJellyfinSource(selected), 2));
	assert.throws(() => parseJellyfinSource({ ...selected, selectedAudioIndex: 99 }));
	assert.throws(() => parseJellyfinSource({ ...selected, audioTracks: [source.audioTracks[0], source.audioTracks[0]] }));
});

test("stream and subtitle URLs are constructed from the grant", () => {
	const selected = parseJellyfinSource({ ...source, type: "hls", selectedAudioIndex: 3, src: "https://untrusted.invalid/?secret" });
	assert.equal(selected.src, `/api/player/jellyfin/stream/${grant}/media.m3u8`);
	assert.equal(selected.subtitles[0].src, `/api/player/jellyfin/stream/${grant}/subtitle-1.vtt`);
	assert.throws(() => parseJellyfinSource({ ...source, streamId: `${grant}\n` }));
	assert.equal(parseJellyfinSource({ ...source, audioTracks: undefined }).audioTracks.length, 0);
});

test("HLS proxy recognizes only the expected media resource names and types", () => {
	assert.ok(jellyfinMediaContentType("media.m3u8").test("application/vnd.apple.mpegurl; charset=utf-8"));
	assert.ok(jellyfinMediaContentType("segment-12.ts").test("video/mp2t"));
	assert.ok(!jellyfinMediaContentType("segment-12.ts").test("text/html"));
	for (const path of ["master.m3u8", "../media.m3u8", "segment-1.ts?token=x", "segment--1.ts", "//host/file.ts", "audio", "stop"]) assert.equal(jellyfinMediaContentType(path), null);
	for (const value of [{ index: -1 }, { index: 10000 }, { index: 2, url: "https://untrusted.invalid" }]) assert.ok(!jellyfinAudioInput.safeParse(value).success);
});

test("pagehide retains the grant for BFCache and stops only after confirmed progress", async () => {
	const events = [];
	const flush = async () => { events.push("flush"); };
	const stop = async () => { events.push("stop"); };
	await stopAfterPageHide({ persisted: true }, flush, stop);
	assert.deepEqual(events, []);
	await stopAfterPageHide({ persisted: false }, async () => { throw new Error("Unconfirmed progress"); }, stop);
	assert.deepEqual(events, []);
	await stopAfterPageHide({ persisted: false }, flush, stop);
	assert.deepEqual(events, ["flush", "stop"]);
});
