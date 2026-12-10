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

export function getWheelPosterBounds(radius: number, sectorAngle: number) {
	const half = Math.min(Math.PI, Math.max(0, sectorAngle / 2));
	const top = -radius - 6;
	const bottom = radius * Math.max(0, -Math.cos(half));
	const width = Math.max(
		(radius + 6) * 0.62,
		2 * radius * Math.sin(Math.min(half, Math.PI / 2)) + 2,
	);
	return { x: -width / 2, y: top, width, height: bottom - top };
}

export function getWheelListKey(item: WheelItem) {
	return JSON.stringify([
		getWheelItemKey(item),
		item.__kind === "vc" || item.__vc_id != null
			? ""
			: String(item.category_name || ""),
	]);
}

export function getWheelSectorWeights(items: WheelItem[]) {
	const categories = new Map<
		string,
		{ weight: number | null; count: number }
	>();
	const keys = items.map((item) => {
		const key =
			item.__kind === "vc" || item.__vc_id != null
				? `vc:${String(item.__vc_id || item.id || "").trim()}`
				: String(item.category_name || "").trim();
		if (!key) return "";
		const group = categories.get(key) ?? { weight: null, count: 0 };
		group.count++;
		const weight = Number(item.w);
		if (group.weight === null && Number.isFinite(weight) && weight > 0)
			group.weight = weight;
		categories.set(key, group);
		return key;
	});
	if (!categories.size) return items.map(getWheelItemWeight);
	return keys.map((key) => {
		const group = categories.get(key);
		return group ? (group.weight ?? 1) / group.count : 0;
	});
}

export function getWheelChances(items: WheelItem[]) {
	if (
		!items.some(
			(item) =>
				item.__kind === "vc" ||
				item.__vc_id != null ||
				String(item.category_name || "").trim(),
		)
	)
		return new Map<string, number>();
	const weights = getWheelSectorWeights(items);
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	const chances = new Map<string, number>();
	items.forEach((item, index) => {
		if (!weights[index] || !total) return;
		const key = getWheelItemKey(item);
		chances.set(key, (chances.get(key) ?? 0) + weights[index] / total);
	});
	return chances;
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
	const weights = getWheelSectorWeights(items);
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	let end = 0;
	for (let index = 0; index < items.length; index++) {
		if (!weights[index]) continue;
		end += (weights[index] / total) * fullTurn;
		if (angle < end || index === items.length - 1) return items[index];
	}
	return null;
}
