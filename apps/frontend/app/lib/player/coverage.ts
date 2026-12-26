export type WatchedRange = [start: number, end: number];

export function addWatchedRange(
	ranges: WatchedRange[],
	from: number,
	to: number,
): WatchedRange[] {
	if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from)
		return ranges;
	const sorted: WatchedRange[] = [...ranges, [from, to]];
	sorted.sort(([a], [b]) => a - b);
	const merged: WatchedRange[] = [];
	for (const [start, end] of sorted) {
		const previous = merged.at(-1);
		if (previous && start <= previous[1])
			previous[1] = Math.max(previous[1], end);
		else merged.push([start, end]);
	}
	return merged;
}

function clippedUnion(ranges: WatchedRange[], duration: number) {
	return ranges.reduce(
		(merged, [start, end]) =>
			addWatchedRange(merged, Math.max(0, start), Math.min(duration, end)),
		[] as WatchedRange[],
	);
}

const lengthOf = (ranges: WatchedRange[]) =>
	ranges.reduce((seconds, [start, end]) => seconds + end - start, 0);

export function getWatchedPercentage(
	ranges: WatchedRange[],
	duration: number,
	excluded: WatchedRange[] = [],
) {
	if (!Number.isFinite(duration) || duration <= 0) return 0;
	const skipped = clippedUnion(excluded, duration);
	const eligible = duration - lengthOf(skipped);
	if (eligible <= 0) return 0;

	const viewed = clippedUnion(ranges, duration);
	const overlap = viewed.reduce(
		(total, [start, end]) =>
			total +
			skipped.reduce(
				(seconds, [from, to]) =>
					seconds + Math.max(0, Math.min(end, to) - Math.max(start, from)),
				0,
			),
		0,
	);
	return Math.max(
		0,
		Math.min(100, ((lengthOf(viewed) - overlap) / eligible) * 100),
	);
}

export function isPlaybackAdvance(
	from: number,
	to: number,
	elapsedSeconds: number,
	playbackRate: number,
) {
	return (
		[from, to, elapsedSeconds, playbackRate].every(Number.isFinite) &&
		elapsedSeconds > 0 &&
		playbackRate > 0 &&
		to > from &&
		to - from <= elapsedSeconds * playbackRate + 0.35
	);
}
