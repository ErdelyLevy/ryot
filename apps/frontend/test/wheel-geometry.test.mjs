import assert from "node:assert/strict";
import test from "node:test";
import {
	findWheelItemAtPoint,
	getWheelItemKey,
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
