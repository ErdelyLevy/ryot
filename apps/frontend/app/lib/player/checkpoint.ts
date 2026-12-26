type Checkpoint = {
	seenId: string;
	sourceId: string;
	positionMs: number;
	durationMs: number;
	completed: boolean;
	eventSequence: number;
	watchedRanges: Array<{ startMs: number; endMs: number }>;
};

// Claiming a new lease resets eventSequence, even if playback is unchanged.
export function unchangedCheckpoint(
	before: Checkpoint | null,
	after: Checkpoint,
) {
	return before
		? before.seenId === after.seenId &&
				before.sourceId === after.sourceId &&
				before.positionMs === after.positionMs &&
				before.durationMs === after.durationMs &&
				before.watchedRanges.length === after.watchedRanges.length &&
				before.watchedRanges.every(
					(range, index) =>
						range.startMs === after.watchedRanges[index]?.startMs &&
						range.endMs === after.watchedRanges[index]?.endMs,
				) &&
				before.completed === after.completed
		: after.eventSequence === 0 && after.positionMs === 0 && !after.completed;
}
