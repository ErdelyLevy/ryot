import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
	CreateCustomMetadataDocument,
	MediaLot,
	SeenState,
	UpdateSeenItemDocument,
	UserMetadataDetailsDocument,
} from "@ryot/generated/graphql/backend/graphql";
import { registerPasswordUser } from "src/setup/authentication-fixtures";
import {
	executeTestDatabaseSql,
	queryTestDatabaseJson,
} from "src/setup/security-database";
import { getGraphqlClient } from "src/utils";
import { describe, expect, it } from "vitest";

type PlaybackKey = {
	metadataId: string;
	sourceId: string;
	showSeasonNumber: number;
	showEpisodeNumber: number;
};

type WatchedRange = { startMs: number; endMs: number };
type Checkpoint = {
	seenId: string;
	sourceId: string;
	positionMs: number;
	durationMs: number;
	watchedRanges: WatchedRange[];
	leaseVersion: number;
	eventSequence: number;
	completed: boolean;
};

type Claim = { takeoverRequired: boolean; checkpoint: Checkpoint };

type PlaybackEvent = {
	key: PlaybackKey;
	seenId: string;
	sessionId: string;
	leaseVersion: number;
	sequence: number;
	positionMs: number;
	durationMs: number;
	watchedRanges: WatchedRange[];
	release?: boolean;
};

const checkpointFields = `
	seenId
	sourceId
	positionMs
	durationMs
	watchedRanges { startMs endMs }
	leaseVersion
	eventSequence
	completed
`;

const checkpointQuery = `
	query ReadPlaybackCheckpoint($key: PlayerPlaybackKeyInput!) {
		playerPlaybackCheckpoint(key: $key) { ${checkpointFields} }
	}
`;

const recoveryQuery = `
	query RecoverPlayback($key: PlayerPlaybackKeyInput!, $sessionId: String!) {
		recoverPlayerPlayback(key: $key, sessionId: $sessionId) { ${checkpointFields} }
	}
`;

const startMutation = `
	mutation ClaimPlayback($input: PlayerPlaybackStartInput!) {
		startPlayerPlayback(input: $input) {
			takeoverRequired
			checkpoint { ${checkpointFields} }
		}
	}
`;

const recordMutation = `
	mutation SavePlayback($input: PlayerPlaybackEventInput!) {
		recordPlayerPlayback(input: $input) { ${checkpointFields} }
	}
`;

function nextEvent(
	key: PlaybackKey,
	sessionId: string,
	checkpoint: Checkpoint,
	positionMs: number,
	watchedEndMs: number,
): PlaybackEvent {
	return {
		key,
		seenId: checkpoint.seenId,
		sessionId,
		leaseVersion: checkpoint.leaseVersion,
		sequence: checkpoint.eventSequence + 1,
		positionMs,
		durationMs: 100_000,
		watchedRanges: [{ startMs: 0, endMs: watchedEndMs }],
	};
}

describe("Player playback checkpoints", () => {
	it("admits one owner for simultaneous first plays and rewatches across sources", async () => {
		const baseUrl = process.env.API_BASE_URL as string;
		// Point the second client at another backend on the same disposable
		// database to exercise the cross-process race independently of the mutex.
		const clients = [
			getGraphqlClient(baseUrl),
			getGraphqlClient(process.env.RYOT_TEST_SECOND_API_BASE_URL || baseUrl),
		];
		const owner = await registerPasswordUser(clients[0]);
		const headers = { Authorization: `Bearer ${owner.apiKey}` };
		const { createCustomMetadata } = await clients[0].request(
			CreateCustomMetadataDocument,
			{
				input: {
					title: `Concurrent Player Movie ${randomUUID()}`,
					lot: MediaLot.Movie,
					assets: {
						remoteImages: [],
						remoteVideos: [],
						s3Images: [],
						s3Videos: [],
					},
				},
			},
			headers,
		);
		const metadataId = createCustomMetadata.id;
		async function race(restart: boolean) {
			const claims = await Promise.all(
				clients.map(async (client, index) => {
					const key = { metadataId, sourceId: `movie-source-${index}` };
					const sessionId = randomUUID();
					const { startPlayerPlayback } = await client.request<{
						startPlayerPlayback: Claim;
					}>(startMutation, { input: { key, sessionId, restart } }, headers);
					return { ...startPlayerPlayback, key, sessionId };
				}),
			);
			expect(claims.filter((c) => c.takeoverRequired)).toHaveLength(1);
			const winner = claims.find((c) => !c.takeoverRequired);
			assert(winner);
			expect(winner.checkpoint.sourceId).toBe(winner.key.sourceId);
			expect(claims[0].checkpoint).toEqual(claims[1].checkpoint);
			return winner;
		}

		const first = await race(false);
		await clients[0].request(
			recordMutation,
			{
				input: {
					key: first.key,
					sessionId: first.sessionId,
					seenId: first.checkpoint.seenId,
					leaseVersion: first.checkpoint.leaseVersion,
					sequence: 1,
					positionMs: 91_000,
					durationMs: 100_000,
					watchedRanges: [{ startMs: 0, endMs: 91_000 }],
				},
			},
			headers,
		);
		const repeat = await race(true);
		expect(repeat.checkpoint.seenId).not.toBe(first.checkpoint.seenId);
		const { userMetadataDetails } = await clients[0].request(
			UserMetadataDetailsDocument,
			{ metadataId },
			headers,
		);
		expect(userMetadataDetails.response.history).toHaveLength(2);
		expect(userMetadataDetails.response.history).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: first.checkpoint.seenId,
					state: SeenState.Completed,
				}),
				expect.objectContaining({
					id: repeat.checkpoint.seenId,
					state: SeenState.InProgress,
				}),
			]),
		);
	});

	it("recovers a claim and resumes the selected episode while rejecting stale, foreign and reassigned writes", async () => {
		const client = getGraphqlClient(process.env.API_BASE_URL as string);
		const owner = await registerPasswordUser(client);
		const other = await registerPasswordUser(client);
		const ownerHeaders = { Authorization: `Bearer ${owner.apiKey}` };
		const otherHeaders = { Authorization: `Bearer ${other.apiKey}` };
		const { createCustomMetadata } = await client.request(
			CreateCustomMetadataDocument,
			{
				input: {
					title: `Player Checkpoint Show ${randomUUID()}`,
					lot: MediaLot.Show,
					assets: {
						remoteImages: [],
						remoteVideos: [],
						s3Images: [],
						s3Videos: [],
					},
					showSpecifics: {
						seasons: [
							{
								id: 1,
								seasonNumber: 1,
								name: "Season 1",
								backdropImages: [],
								posterImages: [],
								episodes: [4, 5, 6].map((number) => ({
									id: number,
									name: `Episode ${number}`,
									episodeNumber: number,
									posterImages: [],
								})),
							},
						],
					},
				},
			},
			ownerHeaders,
		);
		const metadataId = createCustomMetadata.id;
		// Treat this synthetic show as a shared catalog item to exercise ownership
		// of the checkpoint independently of visibility of the media.
		const quotedId = `'${metadataId.replaceAll("'", "''")}'`;
		executeTestDatabaseSql(
			`UPDATE metadata SET source = 'tmdb', created_by_user_id = NULL WHERE id = ${quotedId}`,
		);

		const checkpoint = async (key: PlaybackKey, headers = ownerHeaders) =>
			(
				await client.request<{ playerPlaybackCheckpoint: Checkpoint | null }>(
					checkpointQuery,
					{ key },
					headers,
				)
			).playerPlaybackCheckpoint;
		const recover = async (
			key: PlaybackKey,
			sessionId: string,
			headers = ownerHeaders,
		) =>
			(
				await client.request<{ recoverPlayerPlayback: Checkpoint | null }>(
					recoveryQuery,
					{ key, sessionId },
					headers,
				)
			).recoverPlayerPlayback;
		const storedCheckpoint = (seenId: string) => {
			const quotedSeen = `'${seenId.replaceAll("'", "''")}'`;
			return queryTestDatabaseJson<Record<string, unknown>>(
				`SELECT to_jsonb(p) FROM player_playback_checkpoint p WHERE seen_id = ${quotedSeen}`,
			);
		};
		const start = async (
			key: PlaybackKey,
			sessionId: string,
			takeOver = false,
			restart = false,
		) =>
			(
				await client.request<{ startPlayerPlayback: Claim }>(
					startMutation,
					{ input: { key, sessionId, takeOver, restart } },
					ownerHeaders,
				)
			).startPlayerPlayback;
		const record = async (input: PlaybackEvent, headers = ownerHeaders) =>
			(
				await client.request<{ recordPlayerPlayback: Checkpoint }>(
					recordMutation,
					{ input },
					headers,
				)
			).recordPlayerPlayback;
		const history = async () =>
			(
				await client.request(
					UserMetadataDetailsDocument,
					{ metadataId },
					ownerHeaders,
				)
			).userMetadataDetails.response.history;

		const sessionA = randomUUID();
		const sessionB = randomUUID();
		const e4 = {
			metadataId,
			sourceId: "test-source-e4",
			showSeasonNumber: 1,
			showEpisodeNumber: 4,
		};
		const e5 = { ...e4, sourceId: "test-source-e5", showEpisodeNumber: 5 };
		expect(await checkpoint(e5)).toBeNull();
		expect(await recover(e4, sessionA)).toBeNull();
		expect(await history()).toHaveLength(0);
		await expect(recover(e4, "bad-session")).rejects.toThrow();
		const startedE4 = await start(e4, sessionA);
		expect(startedE4.takeoverRequired).toBe(false);
		const storedClaim = storedCheckpoint(startedE4.checkpoint.seenId);
		const recoveredE4 = await recover(e4, sessionA);
		expect(recoveredE4).toEqual(startedE4.checkpoint);
		assert(recoveredE4);
		expect(storedCheckpoint(startedE4.checkpoint.seenId)).toEqual(storedClaim);
		expect(await history()).toHaveLength(1);
		expect(await recover(e5, sessionA)).toBeNull();
		expect(await recover(e4, sessionB)).toBeNull();
		expect(
			await recover({ ...e4, sourceId: "wrong-source" }, sessionA),
		).toBeNull();
		const savedE4 = await record(
			nextEvent(e4, sessionA, recoveredE4, 40_000, 40_000),
		);

		const startedE5 = await start(e5, sessionA);
		expect(startedE5.takeoverRequired).toBe(false);
		const savedE5 = await record(
			nextEvent(e5, sessionA, startedE5.checkpoint, 34_567, 34_000),
		);
		expect(savedE5).toMatchObject({
			positionMs: 34_567,
			durationMs: 100_000,
			sourceId: e5.sourceId,
			completed: false,
		});
		expect(savedE4.seenId).not.toBe(savedE5.seenId);
		expect(await checkpoint(e4)).toEqual(savedE4);
		expect(await checkpoint(e5)).toEqual(savedE5);
		expect(await checkpoint(e5, otherHeaders)).toBeNull();
		expect(await recover(e5, sessionA, otherHeaders)).toBeNull();
		const recoveredE5 = await recover(e5, sessionA);
		expect(recoveredE5).toEqual(savedE5);
		assert(recoveredE5);
		await expect(
			record(nextEvent(e5, sessionA, savedE5, 90_000, 90_000), otherHeaders),
		).rejects.toThrow();

		const pending = await start(e5, sessionB);
		expect(pending.takeoverRequired).toBe(true);
		expect(await recover(e5, sessionB)).toBeNull();
		expect(await checkpoint(e5)).toEqual(savedE5);
		await expect(
			record(nextEvent(e5, sessionB, savedE5, 50_000, 50_000)),
		).rejects.toThrow();
		const confirmed = await start(e5, sessionB, true);
		expect(confirmed.takeoverRequired).toBe(false);
		expect(confirmed.checkpoint).toMatchObject({
			seenId: savedE5.seenId,
			positionMs: 34_567,
			watchedRanges: [{ startMs: 0, endMs: 34_000 }],
		});
		expect(confirmed.checkpoint.leaseVersion).toBeGreaterThan(
			savedE5.leaseVersion,
		);
		expect(await recover(e5, sessionA)).toBeNull();
		expect(await recover(e5, sessionB)).toEqual(confirmed.checkpoint);

		// A device may take over between a recovery response and the next record.
		await expect(
			record(nextEvent(e5, sessionA, recoveredE5, 90_000, 90_000)),
		).rejects.toThrow();
		expect(await checkpoint(e5)).toEqual(confirmed.checkpoint);
		const secondDeviceEvent = nextEvent(
			e5,
			sessionB,
			confirmed.checkpoint,
			99_000,
			34_000,
		);
		const jumped = await record(secondDeviceEvent);
		expect(jumped).toMatchObject({ positionMs: 99_000, completed: false });
		expect(await record(secondDeviceEvent)).toEqual(jumped);
		await expect(
			record({ ...secondDeviceEvent, positionMs: 50_000 }),
		).rejects.toThrow();
		const afterReplay = await history();
		expect(afterReplay).toHaveLength(2);
		expect(afterReplay.find((row) => row.id === jumped.seenId)?.state).toBe(
			SeenState.InProgress,
		);

		// Expiry permits a new device to claim without a prompt. In the
		// absence of a new claim the existing generation can still recover.
		const quotedSeen = `'${savedE4.seenId.replaceAll("'", "''")}'`;
		executeTestDatabaseSql(
			`UPDATE player_playback_checkpoint SET lease_expires_at = now() - interval '1 minute' WHERE seen_id = ${quotedSeen}`,
		);
		const expired = storedCheckpoint(savedE4.seenId);
		const recoveredExpired = await recover(e4, sessionA);
		expect(recoveredExpired).toEqual(savedE4);
		assert(recoveredExpired);
		expect(storedCheckpoint(savedE4.seenId)).toEqual(expired);
		expect(await recover(e4, sessionB)).toBeNull();
		const belowThreshold = await record(
			nextEvent(e4, sessionA, recoveredExpired, 100_000, 89_999),
		);
		expect(belowThreshold.completed).toBe(false);
		const completedE4 = await record(
			nextEvent(e4, sessionA, belowThreshold, 100_000, 90_000),
		);
		expect(completedE4.completed).toBe(true);
		expect(await recover(e4, sessionA)).toBeNull();
		expect(await checkpoint(e5)).toEqual(jumped);
		expect(
			(await history()).find((row) => row.id === completedE4.seenId),
		).toMatchObject({ state: SeenState.Completed });

		const restartSession = randomUUID();
		const restarted = await start(e4, restartSession, false, true);
		expect(restarted.checkpoint.seenId).not.toBe(completedE4.seenId);
		expect(await recover(e4, restartSession)).toEqual(restarted.checkpoint);
		expect(await recover(e4, sessionA)).toBeNull();
		expect(await history()).toHaveLength(3);
		const quotedRestarted = `'${restarted.checkpoint.seenId.replaceAll("'", "''")}'`;
		executeTestDatabaseSql(
			`UPDATE seen SET state = 'on_a_hold' WHERE id = ${quotedRestarted}`,
		);
		expect(await recover(e4, restartSession)).toBeNull();
		executeTestDatabaseSql(
			`UPDATE seen SET state = 'dropped' WHERE id = ${quotedRestarted}`,
		);
		expect(await recover(e4, restartSession)).toBeNull();
		executeTestDatabaseSql(`DELETE FROM seen WHERE id = ${quotedRestarted}`);
		expect(await recover(e4, restartSession)).toBeNull();

		// A released checkpoint retains its session ID for exact record retries,
		// but cannot be recovered as a writable session.
		const releaseEvent = {
			...nextEvent(e5, sessionB, jumped, 99_000, 34_000),
			release: true,
		};
		const released = await record(releaseEvent);
		const storedRelease = storedCheckpoint(released.seenId);
		expect(await recover(e5, sessionB)).toBeNull();
		expect(storedCheckpoint(released.seenId)).toEqual(storedRelease);
		expect(await record(releaseEvent)).toEqual(released);
		await expect(
			record(nextEvent(e5, sessionB, released, 100_000, 90_000)),
		).rejects.toThrow();
		const resumedSession = randomUUID();
		const resumed = await start(e5, resumedSession);
		expect(resumed.takeoverRequired).toBe(false);
		expect(resumed.checkpoint.seenId).toBe(released.seenId);
		expect(await recover(e5, resumedSession)).toEqual(resumed.checkpoint);
		expect(await recover(e5, sessionB)).toBeNull();

		const edited = await client.request(
			UpdateSeenItemDocument,
			{
				input: {
					seenId: jumped.seenId,
					showSeasonNumber: 1,
					showEpisodeNumber: 6,
				},
			},
			ownerHeaders,
		);
		expect(edited.updateSeenItem).toBe(true);
		expect(await recover(e5, resumedSession)).toBeNull();
		expect(
			await recover({ ...e5, showEpisodeNumber: 6 }, resumedSession),
		).toBeNull();
		await expect(
			record(
				nextEvent(e5, resumedSession, resumed.checkpoint, 100_000, 90_000),
			),
		).rejects.toThrow();
		expect(
			(await history()).find((row) => row.id === jumped.seenId),
		).toMatchObject({
			state: SeenState.InProgress,
			showExtraInformation: { season: 1, episode: 6 },
		});
	}, 60_000);
});
