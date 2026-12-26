import type {
	PlayerPlaybackCheckpointQuery,
	StartPlayerPlaybackMutation,
} from "@ryot/generated/graphql/backend/graphql";
import { useCallback, useEffect, useRef, useState } from "react";
import { unchangedCheckpoint } from "~/lib/player/checkpoint";
import {
	addWatchedRange,
	getWatchedPercentage,
	isPlaybackAdvance,
	type WatchedRange,
} from "~/lib/player/coverage";
import { type PlayerEpisode, playerEpisodeKey } from "~/lib/player/episode";
import {
	listPlayerEpisodeOutbox,
	listPlayerOutbox,
	type PlayerOutboxScope,
	type PlayerRecordEvent,
	removePlayerOutbox,
	savePlayerOutbox,
} from "~/lib/player/outbox";
import { queryClient, queryFactory } from "~/lib/shared/react-query";

type Options = {
	ownerId: string;
	metadataId: string;
	episode: PlayerEpisode;
	sourceId: string;
	streamId?: string;
	media: HTMLVideoElement | null;
};

type Checkpoint = NonNullable<
	PlayerPlaybackCheckpointQuery["playerPlaybackCheckpoint"]
>;
type Claim = StartPlayerPlaybackMutation["startPlayerPlayback"];
type RecordEvent = PlayerRecordEvent;
type PendingRecord = {
	event: RecordEvent;
	persisted: boolean;
	sourceId: string;
};
type Outbox = { storage: Storage; scope: PlayerOutboxScope };
type RequestBody =
	| { operation: "read" }
	| { operation: "recover"; sessionId: string }
	| {
			operation: "start";
			sessionId: string;
			takeOver?: boolean;
			restart?: boolean;
	  }
	| RecordEvent;
type Status = "idle" | "saving" | "saved" | "error" | "completed";

const syncInterval = 30_000;
const maxDurationMs = 604_800_000;
const maxRanges = 4096;

function randomSessionId() {
	return Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)))
		.map((part) => part.toString(16).padStart(8, "0"))
		.join("-");
}

function newSession() {
	return {
		id: randomSessionId(),
		version: 0,
		checkpoint: null as Checkpoint | null,
		lease: null as Checkpoint | null,
		retry: null as (PendingRecord & { revision: number }) | null,
		recovery: null as PendingRecord | null,
		ranges: [] as WatchedRange[],
		position: 0,
		duration: 0,
		revision: 0,
		savedRevision: 0,
		moved: false,
		ready: false,
		blocked: false,
		uncertainStart: false,
		completed: false,
		restarting: false,
		restore: null as number | null,
		lastSync: 0,
		scheduled: false,
	};
}

class PlaybackError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

const errorText = (error: unknown) =>
	error instanceof PlaybackError
		? error.message
		: "Cannot connect to Ryot. Try saving again once your connection is restored.";

function acknowledgedCheckpoint(
	checkpoint: Checkpoint | null,
	event: RecordEvent,
	sourceId: string,
) {
	if (
		checkpoint?.seenId !== event.seenId ||
		checkpoint.sourceId !== sourceId ||
		checkpoint.leaseVersion !== event.leaseVersion ||
		checkpoint.eventSequence !== event.sequence ||
		checkpoint.positionMs !== event.positionMs ||
		checkpoint.durationMs !== event.durationMs
	)
		throw new PlaybackError(409, "Ryot did not confirm this playback event.");
	return checkpoint;
}

function restoreVideo(
	session: ReturnType<typeof newSession>,
	media: HTMLVideoElement | null,
) {
	if (!media || media.readyState < 1 || session.restore === null) return;
	const maximum = Number.isFinite(media.duration)
		? Math.max(0, media.duration - 0.25)
		: session.restore;
	media.currentTime = Math.min(session.restore, maximum);
	session.restore = null;
}

/** Mount a fresh instance when the work, episode, source or owner changes. */
export function usePlayerProgress({
	ownerId,
	metadataId,
	episode,
	sourceId,
	streamId,
	media,
}: Options) {
	const [session] = useState(newSession);
	const [resumeSeconds, setResumeSeconds] = useState(0);
	const [status, setStatus] = useState<Status>("idle");
	const [error, setError] = useState<string | null>(null);
	const [checkpointReady, setCheckpointReady] = useState(false);
	const [takeoverRequired, setTakeoverRequired] = useState(false);
	const [recoverySourceId, setRecoverySourceId] = useState<string | null>(null);
	const [outboxWarning, setOutboxWarning] = useState(false);
	const [uncertainStart, setUncertainStart] = useState(false);
	const pending = useRef<Promise<void>>(Promise.resolve());
	const mounted = useRef(false);
	const mediaRef = useRef<HTMLVideoElement | null>(null);
	const streamRef = useRef(streamId);
	streamRef.current = streamId;

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const request = useCallback(
		async <Result>(
			body: RequestBody,
			signal?: AbortSignal,
		): Promise<Result> => {
			const response = await fetch(
				`/api/player/playback/${encodeURIComponent(metadataId)}`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						...body,
						ownerId,
						episode,
						sourceId,
						streamId: streamRef.current,
					}),
					signal: AbortSignal.any([
						signal ?? new AbortController().signal,
						AbortSignal.timeout(20_000),
					]),
					keepalive:
						body.operation === "record" &&
						body.release &&
						body.watchedRanges.length < 1000,
				},
			);
			const result = await response.json().catch(() => null);
			if (!response.ok || !result)
				throw new PlaybackError(
					response.status,
					result?.error || "Ryot did not respond to the player.",
				);
			return result as Result;
		},
		[episode, metadataId, ownerId, sourceId],
	);

	const report = useCallback((next: Status, problem: string | null = null) => {
		if (!mounted.current) return;
		setStatus(next);
		setError(problem);
	}, []);

	const warnOutbox = useCallback(() => {
		if (mounted.current) setOutboxWarning(true);
	}, []);

	const episodeKey = playerEpisodeKey(episode);
	// All sources of an episode compete for the same server lease.
	const withOutbox = useCallback(
		async <Result>(work: (outbox: Outbox | null) => Promise<Result>) => {
			const episodeScope = { ownerId, metadataId, episodeKey };
			const scope = { ...episodeScope, sourceId };
			let entered = false;
			try {
				return await navigator.locks.request(
					`ryot:player:outbox:v1:${JSON.stringify(episodeScope)}`,
					async () => {
						entered = true;
						let outbox: Outbox | null;
						try {
							const storage = window.localStorage;
							listPlayerOutbox(storage, scope);
							outbox = { storage, scope };
						} catch {
							warnOutbox();
							outbox = null;
						}
						return work(outbox);
					},
				);
			} catch (reason) {
				if (entered) throw reason;
				warnOutbox();
				return work(null);
			}
		},
		[episodeKey, metadataId, ownerId, sourceId, warnOutbox],
	);

	const sendRecord = useCallback(
		async (event: RecordEvent, signal?: AbortSignal) => {
			const { checkpoint } = await request<{ checkpoint: Checkpoint }>(
				event,
				signal,
			);
			return acknowledgedCheckpoint(checkpoint, event, sourceId);
		},
		[request, sourceId],
	);

	const blockRecovery = useCallback(
		(record: PendingRecord) => {
			session.recovery = record;
			session.ready = false;
			session.blocked = true;
			mediaRef.current?.pause();
			if (mounted.current) {
				setCheckpointReady(false);
				setTakeoverRequired(false);
				setRecoverySourceId(record.sourceId);
			}
		},
		[session],
	);

	const refreshRyot = useCallback(() => {
		void Promise.all(
			[
				queryFactory.media.userMetadataDetails(metadataId).queryKey,
				queryFactory.media.userMetadataList._def,
				queryFactory.collections.collectionContents._def,
			].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
		).catch(() => undefined);
	}, [metadataId]);

	const applyCheckpoint = useCallback(
		(checkpoint: Checkpoint | null, seek: boolean) => {
			session.checkpoint = checkpoint;
			const matchingSource =
				checkpoint?.sourceId === sourceId ? checkpoint : null;
			session.position = (matchingSource?.positionMs ?? 0) / 1000;
			session.duration = (matchingSource?.durationMs ?? 0) / 1000;
			session.ranges = (matchingSource?.watchedRanges ?? []).map(
				({ startMs, endMs }) => [startMs / 1000, endMs / 1000],
			);
			session.completed = checkpoint?.completed ?? false;
			session.moved = false;
			session.revision = 0;
			session.savedRevision = 0;
			const position = session.completed ? 0 : session.position;
			if (mounted.current) setResumeSeconds(position);
			if (seek) {
				session.restore = position;
				restoreVideo(session, mediaRef.current);
			}
		},
		[session, sourceId],
	);

	const enqueue = useCallback((work: () => Promise<void>) => {
		const operation = pending.current.then(work);
		pending.current = operation.catch(() => undefined);
		return operation;
	}, []);

	const removeRecord = useCallback(
		(outbox: Outbox, event: RecordEvent, recordSource = sourceId) => {
			try {
				return removePlayerOutbox(
					outbox.storage,
					{ ...outbox.scope, sourceId: recordSource },
					event,
				);
			} catch {
				warnOutbox();
				throw new PlaybackError(
					409,
					"Could not update locally saved progress.",
				);
			}
		},
		[sourceId, warnOutbox],
	);

	const checkPending = useCallback(
		(outbox: Outbox | null, showRecovery = true) => {
			if (!outbox) {
				// Without Web Locks we can still stream online. Do not claim over
				// a visible durable record we cannot safely recover or remove.
				let pending: boolean;
				try {
					pending =
						listPlayerEpisodeOutbox(window.localStorage, {
							ownerId,
							metadataId,
							episodeKey,
						}).length > 0;
				} catch {
					// Storage itself is inaccessible. withOutbox already warned the user.
					return;
				}
				if (pending)
					throw new PlaybackError(
						409,
						"Locally saved progress was found. Open the player in a browser that supports Web Locks.",
					);
				return;
			}
			const pending = listPlayerEpisodeOutbox(outbox.storage, outbox.scope)[0];
			if (!pending) return;
			if (showRecovery)
				blockRecovery({
					event: pending.event,
					sourceId: pending.scope.sourceId,
					persisted: true,
				});
			throw new PlaybackError(
				409,
				pending.scope.sourceId === sourceId
					? "There is progress that has not been synced."
					: "This episode has unsynced progress for a different file.",
			);
		},
		[blockRecovery, sourceId, ownerId, metadataId, episodeKey],
	);

	const readCheckpoint = useCallback(
		(signal?: AbortSignal, discard?: PendingRecord, discardStart = false) =>
			enqueue(async () => {
				if (signal?.aborted || !mounted.current) return;
				try {
					if (session.uncertainStart && !discardStart)
						throw new PlaybackError(
							409,
							"Playback start has not been confirmed. Local progress may be lost when loading the saved position from Ryot.",
						);
					await withOutbox(async (outbox) => {
						if (signal?.aborted || !mounted.current) return;
						const local = session.recovery;
						if (local?.persisted && !outbox)
							throw new PlaybackError(409, "Locally saved progress is unavailable.");
						if (discard?.persisted && outbox)
							removeRecord(outbox, discard.event, discard.sourceId);
						const records: PendingRecord[] = outbox
							? listPlayerOutbox(outbox.storage, outbox.scope).map(
									({ event }) => ({
										event,
										sourceId,
										persisted: true,
									}),
								)
							: [];
						if (local && !local.persisted && local !== discard)
							records.push(local);
						for (const record of records) {
							if (signal?.aborted || !mounted.current) return;
							blockRecovery(record);
							report("saving");
							await sendRecord(record.event, signal);
							if (record.persisted && outbox)
								removeRecord(outbox, record.event);
							refreshRyot();
						}
						if (signal?.aborted || !mounted.current) return;
						checkPending(outbox);
						// Recovery only replays records. Any subsequent claim starts from
						// the server's checkpoint when the user resumes playback.
						session.lease = null;
						session.retry = null;
						session.recovery = null;
						session.restarting = false;
						setRecoverySourceId(null);
						const { checkpoint } = await request<{
							checkpoint: Checkpoint | null;
						}>({ operation: "read" }, signal);
						if (signal?.aborted || !mounted.current) return;
						applyCheckpoint(checkpoint, true);
						session.uncertainStart = false;
						setUncertainStart(false);
						session.ready = true;
						session.blocked = false;
						setCheckpointReady(true);
						report(session.completed ? "completed" : "idle");
					});
				} catch (reason) {
					if (!signal?.aborted) report("error", errorText(reason));
				}
			}),
		[
			enqueue,
			withOutbox,
			session,
			removeRecord,
			checkPending,
			sourceId,
			blockRecovery,
			report,
			sendRecord,
			refreshRyot,
			request,
			applyCheckpoint,
		],
	);

	useEffect(() => {
		const controller = new AbortController();
		void readCheckpoint(controller.signal);
		return () => controller.abort();
	}, [readCheckpoint]);

	const discardRecovery = useCallback(() => {
		if (session.recovery) return readCheckpoint(undefined, session.recovery);
		return Promise.resolve();
	}, [readCheckpoint, session]);
	const discardUnconfirmedStart = useCallback(
		() => readCheckpoint(undefined, undefined, true),
		[readCheckpoint],
	);

	const claimPlayback = useCallback(
		async (outbox: Outbox | null, takeOver = false) => {
			checkPending(outbox);
			try {
				const { claim } = await request<{ claim: Claim }>({
					operation: "start",
					sessionId: session.id,
					restart: (!takeOver && session.restarting) || undefined,
					takeOver: takeOver || undefined,
				});
				if (!claim?.checkpoint || typeof claim.takeoverRequired !== "boolean")
					throw new PlaybackError(
						502,
						"Could not confirm playback start.",
					);
				return claim;
			} catch (reason) {
				// The server may have committed the claim before the response was
				// lost. Never retry a start, restart or takeover from a media event.
				session.ready = false;
				session.blocked = true;
				session.uncertainStart = true;
				mediaRef.current?.pause();
				if (mounted.current) {
					setCheckpointReady(false);
					setTakeoverRequired(false);
					setUncertainStart(true);
				}
				throw reason;
			}
		},
		[checkPending, request, session],
	);

	const synchronize = useCallback(
		(release = false, recoverStart = false) =>
			enqueue(() =>
				withOutbox(async (outbox) => {
					if (recoverStart) {
						if (!session.uncertainStart || !mounted.current) return;
						report("saving");
						try {
							checkPending(outbox, false);
							const { checkpoint } = await request<{
								checkpoint: Checkpoint | null;
							}>({ operation: "recover", sessionId: session.id });
							if (!mounted.current) return;
							if (
								!checkpoint ||
								checkpoint.sourceId !== sourceId ||
								checkpoint.completed ||
								checkpoint.leaseVersion <= 0 ||
								checkpoint.eventSequence !== 0 ||
								(!session.checkpoint &&
									(checkpoint.durationMs !== 0 ||
										checkpoint.watchedRanges.length !== 0)) ||
								!unchangedCheckpoint(session.checkpoint, checkpoint)
							)
								throw new PlaybackError(
									409,
									"Ryot did not confirm the previous playback start. Local progress is retained in this window.",
								);
							// The recovered claim matches the baseline of our local intervals.
							// Keep the observations intact and write under this same lock.
							session.checkpoint = checkpoint;
							session.lease = checkpoint;
							session.restarting = false;
							session.uncertainStart = false;
							session.blocked = false;
							session.ready = true;
							session.restore = session.position;
							restoreVideo(session, mediaRef.current);
							setUncertainStart(false);
							setCheckpointReady(true);
							refreshRyot();
						} catch (reason) {
							report("error", errorText(reason));
							return;
						}
					}
					// A pending event for another file must remain intact while the
					// user leaves this player to select the original source.
					if (
						session.recovery &&
						session.recovery.sourceId !== sourceId &&
						!session.lease &&
						!session.retry
					)
						return;
					if (session.recovery)
						throw new PlaybackError(
							409,
							"Resolve the unsynced progress first.",
						);
					if (session.blocked && session.moved)
						throw new PlaybackError(
							409,
							"Could not confirm playback start. Unsaved progress may be lost when closing the player.",
						);
					if (
						!session.ready ||
						session.blocked ||
						(session.completed && !session.retry) ||
						(!session.moved && !session.lease)
					)
						return;
					const version = session.version;
					const belongsHere = () => version === session.version;
					if (!session.lease && !mounted.current) return;
					report("saving");
					try {
						if (!session.lease) {
							const claim = await claimPlayback(outbox);
							if (!belongsHere()) return;
							if (claim.takeoverRequired) {
								session.blocked = true;
								session.restarting = false;
								mediaRef.current?.pause();
								applyCheckpoint(claim.checkpoint, false);
								if (mounted.current) setTakeoverRequired(true);
								report("idle");
								return;
							}
							const keepLocal =
								session.restarting ||
								unchangedCheckpoint(session.checkpoint, claim.checkpoint);
							session.restarting = false;
							session.lease = claim.checkpoint.completed
								? null
								: claim.checkpoint;
							if (!keepLocal) {
								mediaRef.current?.pause();
								applyCheckpoint(claim.checkpoint, true);
							} else {
								session.checkpoint = claim.checkpoint;
								session.completed = claim.checkpoint.completed;
							}
							refreshRyot();
						}

						// If a response was lost, retry the same sequence and body before
						// sending newer observations or attempting release.
						const retrying = session.retry;
						while (session.lease) {
							const expected = session.lease;
							const durationMs = Math.round(session.duration * 1000);
							if (!session.retry) {
								if (
									!release &&
									(session.completed ||
										session.revision === session.savedRevision)
								)
									break;
								if (durationMs <= 0 || durationMs > maxDurationMs) break;
								const ranges = session.ranges
									.map(([from, to]) => ({
										startMs: Math.max(0, Math.round(from * 1000)),
										endMs: Math.min(durationMs, Math.round(to * 1000)),
									}))
									.filter((range) => range.startMs < range.endMs);
								session.retry = {
									revision: session.revision,
									sourceId,
									persisted: false,
									event: {
										operation: "record",
										sessionId: session.id,
										seenId: expected.seenId,
										leaseVersion: expected.leaseVersion,
										sequence: expected.eventSequence + 1,
										positionMs: Math.max(
											0,
											Math.min(durationMs, Math.round(session.position * 1000)),
										),
										durationMs,
										watchedRanges: ranges,
										release,
									},
								};
								if (release) mediaRef.current?.pause();
							}
							const sent = session.retry;
							let recovered: Checkpoint | undefined;
							if (outbox) {
								const existing = listPlayerOutbox(
									outbox.storage,
									outbox.scope,
								).find(({ event }) => event.sessionId === sent.event.sessionId);
								if (existing) {
									if (
										JSON.stringify(existing.event) !==
										JSON.stringify(sent.event)
									)
										throw new PlaybackError(
											409,
											"Locally saved progress changed in another tab.",
										);
									sent.persisted = true;
								} else if (sent.persisted) {
									// A different tab may have recovered or explicitly
									// discarded this event. Never resurrect a missing key.
									const { checkpoint } = await request<{
										checkpoint: Checkpoint | null;
									}>({ operation: "read" });
									recovered = acknowledgedCheckpoint(
										checkpoint,
										sent.event,
										sourceId,
									);
								} else {
									try {
										savePlayerOutbox(outbox.storage, outbox.scope, sent.event);
										sent.persisted = true;
									} catch {
										warnOutbox();
									}
								}
							} else if (sent.persisted) {
								throw new PlaybackError(
									409,
									"Locally saved progress is unavailable.",
								);
							}
							const checkpoint = recovered ?? (await sendRecord(sent.event));
							if (!recovered && sent.persisted && outbox)
								removeRecord(outbox, sent.event);
							if (!belongsHere()) return;
							session.retry = null;
							session.checkpoint = checkpoint;
							session.lease =
								sent.event.release || checkpoint.completed ? null : checkpoint;
							session.savedRevision = sent.revision;
							session.completed = checkpoint.completed;
							if (sent.event.release) session.moved = false;
							refreshRyot();
							if (sent.event.release) break;
							if (
								!release &&
								(sent !== retrying || session.revision === sent.revision)
							)
								break;
						}
						report(session.completed ? "completed" : "saved");
					} catch (reason) {
						if (!belongsHere()) return;
						if (
							session.retry &&
							reason instanceof PlaybackError &&
							reason.status === 409
						) {
							blockRecovery(session.retry);
							report(
								"error",
								"The saved position changed in Ryot. Resolve the unsynced progress.",
							);
						} else report("error", errorText(reason));
						throw reason;
					}
				}),
			),
		[
			enqueue,
			withOutbox,
			refreshRyot,
			report,
			claimPlayback,
			checkPending,
			request,
			sourceId,
			session,
			applyCheckpoint,
			blockRecovery,
			warnOutbox,
			sendRecord,
			removeRecord,
		],
	);

	const takeOver = useCallback(
		() =>
			enqueue(() =>
				withOutbox(async (outbox) => {
					if (
						!session.ready ||
						!session.blocked ||
						session.recovery ||
						!mounted.current
					)
						return;
					const version = session.version;
					report("saving");
					try {
						const claim = await claimPlayback(outbox, true);
						if (session.version !== version) return;
						if (claim.takeoverRequired)
							throw new PlaybackError(409, "Could not transfer saved progress.");
						applyCheckpoint(claim.checkpoint, true);
						session.lease = claim.checkpoint.completed
							? null
							: claim.checkpoint;
						session.blocked = false;
						session.lastSync = Date.now();
						if (mounted.current) setTakeoverRequired(false);
						report(session.completed ? "completed" : "saved");
						refreshRyot();
					} catch (reason) {
						report("error", errorText(reason));
					}
				}),
			),
		[
			enqueue,
			withOutbox,
			refreshRyot,
			report,
			claimPlayback,
			session,
			applyCheckpoint,
		],
	);

	const restart = useCallback(() => {
		if (!session.ready || session.blocked || session.retry || session.lease)
			return;
		session.version++;
		session.id = randomSessionId();
		session.lease = null;
		session.retry = null;
		session.lastSync = 0;
		applyCheckpoint(null, true);
		session.restarting = true;
		report("idle");
	}, [report, session, applyCheckpoint]);

	const flush = useCallback(() => synchronize(true), [synchronize]);
	const recoverUnconfirmedStart = useCallback(
		() => synchronize(false, true).catch(() => undefined),
		[synchronize],
	);

	useEffect(() => {
		if (!media) return;
		mediaRef.current = media;
		let previous: { position: number; time: number } | null = null;
		// Once a release has been formed, its immutable body is the final
		// observation this lease can accept, even if its response is lost.
		const releasing = () => session.retry?.event.release === true;
		const begin = () => {
			if (releasing() || session.blocked || !session.ready) {
				media.pause();
				previous = null;
				return;
			}
			previous = { position: media.currentTime, time: performance.now() };
		};
		const stop = () => {
			previous = null;
		};
		const restore = () => restoreVideo(session, media);
		const position = () => {
			const next = media.currentTime;
			if (
				releasing() ||
				!session.ready ||
				session.completed ||
				session.blocked ||
				!Number.isFinite(next) ||
				next < 0
			)
				return;
			if (session.position !== next) session.revision++;
			session.position = next;
		};
		const save = () => {
			if (
				session.scheduled ||
				session.blocked ||
				(!session.moved && !session.lease)
			)
				return;
			session.scheduled = true;
			session.lastSync = Date.now();
			void synchronize()
				.catch(() => undefined)
				.finally(() => {
					session.scheduled = false;
				});
		};
		const tick = () => {
			if (
				!previous ||
				releasing() ||
				media.paused ||
				media.seeking ||
				!session.ready ||
				session.completed ||
				session.blocked
			)
				return;
			const next = { position: media.currentTime, time: performance.now() };
			const elapsed = (next.time - previous.time) / 1000;
			if (
				Number.isFinite(media.duration) &&
				media.duration > 0 &&
				media.duration * 1000 <= maxDurationMs &&
				isPlaybackAdvance(
					previous.position,
					next.position,
					elapsed,
					media.playbackRate,
				)
			) {
				session.duration = media.duration;
				const ranges = addWatchedRange(
					session.ranges,
					previous.position,
					next.position,
				);
				if (ranges.length <= maxRanges) session.ranges = ranges;
				session.moved = true;
				session.revision++;
				position();
				const elapsedSinceSync = Date.now() - session.lastSync;
				if (
					elapsedSinceSync >= syncInterval ||
					(elapsedSinceSync >= 1000 &&
						getWatchedPercentage(session.ranges, media.duration) >= 90)
				)
					save();
			}
			previous = next;
		};
		const onPause = () => {
			stop();
			position();
			save();
		};
		const onSeeked = () => {
			if (releasing()) {
				if (
					Math.abs(media.currentTime - session.position) > 0.05 &&
					session.position <= media.duration
				)
					media.currentTime = session.position;
				return;
			}
			position();
			if (!media.paused) begin();
		};
		const onPageHide = () => {
			stop();
			position();
			void flush().catch(() => undefined);
		};
		// pagehide may not leave time to acquire a Web Lock. Start a regular
		// save earlier, without relinquishing the lease on a mere tab switch.
		const onVisibilityChange = () => {
			if (
				document.visibilityState !== "hidden" ||
				!session.lease ||
				releasing()
			)
				return;
			position();
			save();
		};
		media.addEventListener("loadedmetadata", restore);
		media.addEventListener("playing", begin);
		media.addEventListener("waiting", stop);
		media.addEventListener("seeking", stop);
		media.addEventListener("seeked", onSeeked);
		media.addEventListener("pause", onPause);
		media.addEventListener("ended", onPause);
		media.addEventListener("ratechange", begin);
		media.addEventListener("timeupdate", tick);
		window.addEventListener("pagehide", onPageHide);
		document.addEventListener("visibilitychange", onVisibilityChange);
		window.addEventListener("online", save);
		restore();
		return () => {
			mediaRef.current = null;
			if (session.lease || session.scheduled) onPageHide();
			media.removeEventListener("loadedmetadata", restore);
			media.removeEventListener("playing", begin);
			media.removeEventListener("waiting", stop);
			media.removeEventListener("seeking", stop);
			media.removeEventListener("seeked", onSeeked);
			media.removeEventListener("pause", onPause);
			media.removeEventListener("ended", onPause);
			media.removeEventListener("ratechange", begin);
			media.removeEventListener("timeupdate", tick);
			window.removeEventListener("pagehide", onPageHide);
			document.removeEventListener("visibilitychange", onVisibilityChange);
			window.removeEventListener("online", save);
		};
	}, [flush, media, session, synchronize]);

	return {
		resumeSeconds,
		status,
		error,
		checkpointReady,
		takeoverRequired,
		recoveryRequired: recoverySourceId !== null,
		recoverySourceId,
		outboxWarning,
		discardRecovery,
		uncertainStart,
		recoverUnconfirmedStart,
		discardUnconfirmedStart,
		readCheckpoint,
		takeOver,
		restart,
		flush,
	};
}
