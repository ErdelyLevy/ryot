import assert from "node:assert/strict";
import test from "node:test";
import {
	findWheelItemAtPoint,
	getWheelChances,
	getWheelItemKey,
	getWheelListKey,
	getWheelPosterBounds,
	getWheelSectorWeights,
} from "../app/components/routes/wheel/wheel-geometry.ts";

const first = { id: "first", title: "First", w: 1 };
const second = { id: "second", title: "Second", w: 3 };
const items = [first, second];

function hit(angle, rotation = 0) {
	return findWheelItemAtPoint(
		items,
		rotation,
		200,
		200,
		100 + 50 * Math.sin(angle),
		100 - 50 * Math.cos(angle),
	);
}

test("hit testing follows weighted sectors and wheel rotation", () => {
	assert.equal(hit(Math.PI / 4), first);
	assert.equal(hit((3 * Math.PI) / 4), second);
	assert.equal(hit(Math.PI / 4, Math.PI / 2), second);
	assert.equal(hit((3 * Math.PI) / 4, Math.PI / 2), first);
});

test("poster bounds cover narrow, wide and full-circle sectors", () => {
	const radius = 150;
	for (const sectorAngle of [
		Math.PI / 12,
		Math.PI / 2,
		Math.PI,
		1.5 * Math.PI,
		2 * Math.PI,
	]) {
		const bounds = getWheelPosterBounds(radius, sectorAngle);
		for (let i = 0; i <= 200; i++) {
			const angle = -Math.PI / 2 - sectorAngle / 2 + (sectorAngle * i) / 200;
			const x = radius * Math.cos(angle);
			const y = radius * Math.sin(angle);
			assert.ok(x >= bounds.x - 1e-9 && x <= bounds.x + bounds.width + 1e-9);
			assert.ok(y >= bounds.y - 1e-9 && y <= bounds.y + bounds.height + 1e-9);
		}
	}
});

test("sector widths match the server choice for uneven category sizes and virtual collections", () => {
	const snapshot = [
		{ id: "a", title: "A", category_name: "Watch", w: 6 },
		{ id: "b", title: "B", category_name: "Watch", w: 6 },
		{ id: "vc", title: "VC", __kind: "vc", __vc_id: "vc", w: 2 },
	];
	assert.deepEqual(getWheelSectorWeights(snapshot), [3, 3, 2]);
	const chance = getWheelChances(snapshot);
	assert.equal(chance.get("it:a"), 3 / 8);
	assert.equal(chance.get("it:b"), 3 / 8);
	assert.equal(chance.get("vc:vc"), 1 / 4);
	const point = (angle) =>
		findWheelItemAtPoint(
			snapshot,
			0,
			200,
			200,
			100 + 50 * Math.sin(angle),
			100 - 50 * Math.cos(angle),
		);
	assert.equal(point(Math.PI / 2), snapshot[0]);
	assert.equal(point(Math.PI), snapshot[1]);
	assert.equal(point((7 * Math.PI) / 4), snapshot[2]);
});

test("list matching keeps the source collection and virtual items distinct", () => {
	const item = { id: "same", title: "A", category_name: "Watch" };
	assert.equal(
		getWheelListKey(item),
		getWheelListKey({ ...item, __sliceOf: "same", id: "slice" }),
	);
	assert.notEqual(
		getWheelListKey(item),
		getWheelListKey({ ...item, category_name: "Read" }),
	);
	assert.notEqual(
		getWheelListKey(item),
		getWheelListKey({ ...item, __kind: "vc", __vc_id: "same" }),
	);
});

test("chances follow category weights, repeated titles and virtual collections", () => {
	const chances = getWheelChances([
		{ id: "a", title: "A", category_name: "Movies", w: 2 },
		{ id: "a", title: "A", category_name: "Movies", w: 2 },
		{ id: "b", title: "B", category_name: "Movies", w: 2 },
		{ id: "a", title: "A", category_name: "Books", w: 1 },
		{ id: "vc", title: "VC", __kind: "vc", __vc_id: "vc", w: 1 },
	]);
	assert.ok(Math.abs(chances.get("it:a") - (1 / 3 + 1 / 4)) < 1e-12);
	assert.ok(Math.abs(chances.get("it:b") - 1 / 6) < 1e-12);
	assert.equal(chances.get("vc:vc"), 1 / 4);
	assert.equal(getWheelChances([]).size, 0);
});

test("category chance uses the first valid weight like the Wheel API", () => {
	const chances = getWheelChances([
		{ id: "a", title: "A", category_name: "One", w: 0 },
		{ id: "b", title: "B", category_name: "One", w: 3 },
		{ id: "c", title: "C", category_name: "Two" },
		{ id: "ignored", title: "Ignored" },
	]);
	assert.equal(chances.get("it:a"), 3 / 8);
	assert.equal(chances.get("it:b"), 3 / 8);
	assert.equal(chances.get("it:c"), 1 / 4);
	assert.equal(chances.has("it:ignored"), false);
});

test("the centre button and points outside the wheel do not select a sector", () => {
	assert.equal(findWheelItemAtPoint(items, 0, 200, 200, 100, 100), null);
	assert.equal(findWheelItemAtPoint(items, 0, 200, 200, 199, 100), null);
	assert.equal(findWheelItemAtPoint([], 0, 200, 200, 150, 100), null);
});

test("split slices and virtual collections share their original highlight key", () => {
	assert.equal(
		getWheelItemKey({ id: "part", title: "", __sliceOf: "original" }),
		"it:original",
	);
	assert.equal(
		getWheelItemKey({
			id: "part",
			title: "",
			__kind: "vc",
			__vc_id: "collection",
		}),
		"vc:collection",
	);
});
