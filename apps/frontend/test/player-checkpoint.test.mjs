import assert from "node:assert/strict";
import { test } from "node:test";
import { unchangedCheckpoint } from "../app/lib/player/checkpoint.ts";

const saved = {
	seenId: "seen1",
	sourceId: "source1",
	positionMs: 2000,
	durationMs: 12000,
	completed: false,
	eventSequence: 4,
	watchedRanges: [{ startMs: 0, endMs: 2000 }],
};

test("claiming a new lease preserves an unchanged playback checkpoint", () => {
	assert.equal(
		unchangedCheckpoint(saved, { ...saved, eventSequence: 0 }),
		true,
	);
});

test("a changed position or coverage is not treated as an unchanged checkpoint", () => {
	assert.equal(
		unchangedCheckpoint(saved, {
			...saved,
			positionMs: 3000,
			eventSequence: 0,
		}),
		false,
	);
	assert.equal(
		unchangedCheckpoint(saved, {
			...saved,
			watchedRanges: [{ startMs: 0, endMs: 3000 }],
			eventSequence: 0,
		}),
		false,
	);
});
