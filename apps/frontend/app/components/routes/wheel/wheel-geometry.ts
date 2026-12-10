import type { WheelItem } from "./api";

export function getWheelItemKey(item: WheelItem) {
	const baseId = String(item.__sliceOf ?? item.id ?? "");
	if (item.__kind === "vc" || item.__vc_id != null) {
		return `vc:${String(item.__vc_id || baseId)}`;
	}
	return `it:${baseId}`;
}

export function getWheelItemWeight(item: WheelItem) {
	const value = Number(item.w);
	return Number.isFinite(value) && value > 0 ? value : 1;
}

export function findWheelItemAtPoint(
	items: WheelItem[],
	rotation: number,
	width: number,
	height: number,
	x: number,
	y: number,
) {
	if (!items.length) return null;
	const dx = x - width / 2;
	const dy = y - height / 2;
	const radius = Math.min(width, height) / 2 - 10;
	const distance = Math.hypot(dx, dy);
	if (distance > radius || distance < radius * 0.22 || radius <= 0) return null;
	const fullTurn = Math.PI * 2;
	const angle =
		(((Math.atan2(dy, dx) + Math.PI / 2 - rotation) % fullTurn) + fullTurn) %
		fullTurn;
	const weights = items.map(getWheelItemWeight);
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	let end = 0;
	for (let index = 0; index < items.length; index++) {
		end += (weights[index] / total) * fullTurn;
		if (angle < end || index === items.length - 1) return items[index];
	}
	return null;
}
