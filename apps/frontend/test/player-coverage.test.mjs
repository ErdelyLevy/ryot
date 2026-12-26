import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	addWatchedRange,
	getWatchedPercentage,
	isPlaybackAdvance,
} from "../app/lib/player/coverage.ts";

describe("Player playback coverage", () => {
	it("merges overlapping intervals without counting repeated playback twice", () => {
		let ranges = addWatchedRange([], 20, 40);
		ranges = addWatchedRange(ranges, 10, 30);
		ranges = addWatchedRange(ranges, 10, 30);
		assert.deepEqual(ranges, [[10, 40]]);
		assert.equal(getWatchedPercentage(ranges, 100), 30);
	});

	it("leaves a gap between watched intervals after skipping ahead", () => {
		let ranges = addWatchedRange([], 0, 20);
		ranges = addWatchedRange(ranges, 92, 100);
		assert.deepEqual(ranges, [
			[0, 20],
			[92, 100],
		]);
		assert.ok(Math.abs(getWatchedPercentage(ranges, 100) - 28) < 1e-10);
	});

	it("keeps coverage just below 90 percent distinct from the threshold", () => {
		const ranges = addWatchedRange([], 0, 89.99);
		assert.ok(getWatchedPercentage(ranges, 100) < 90);
		assert.equal(
			getWatchedPercentage(addWatchedRange(ranges, 89.99, 90), 100),
			90,
		);
	});

	it("removes excluded minutes from both total duration and watched coverage", () => {
		const ranges = [[0, 91]];
		const excluded = [
			[0, 10],
			[90, 110],
		];
		assert.equal(getWatchedPercentage(ranges, 100, excluded), 100);
		assert.equal(getWatchedPercentage([[90, 100]], 100, excluded), 0);
	});

	it("does not count overlapping excluded intervals or coverage outside the video twice", () => {
		const excluded = [
			[80, 95],
			[90, 110],
		];
		assert.equal(getWatchedPercentage([[-10, 40]], 100, excluded), 50);
	});

	it("returns zero when there is no measurable running time", () => {
		for (const duration of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			assert.equal(getWatchedPercentage([[0, 25]], duration), 0);
		}
		assert.equal(getWatchedPercentage([[0, 25]], 25, [[0, 25]]), 0);
	});
});

describe("Player movement", () => {
	it("rejects seek-like jumps, backward movement, and stalled playback", () => {
		assert.equal(isPlaybackAdvance(10, 95, 0.25, 1), false);
		assert.equal(isPlaybackAdvance(10, 2, 0.25, 1), false);
		assert.equal(isPlaybackAdvance(10, 10, 1, 1), false);
	});

	it("accepts normal and double-speed playback", () => {
		assert.equal(isPlaybackAdvance(10, 10.5, 0.5, 1), true);
		assert.equal(isPlaybackAdvance(10, 12, 1, 2), true);
	});
});
