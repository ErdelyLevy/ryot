import { randomUUID } from "node:crypto";
import {
	CreateCustomMetadataDocument,
	type CreateCustomMetadataInput,
	DeployBulkMetadataProgressUpdateDocument,
	MediaLot,
	type MetadataProgressUpdateInput,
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

type ProgressInput = MetadataProgressUpdateInput & { seenId?: string };
type ProgressResult = {
	updateMetadataProgress: {
		id: string;
		state: SeenState;
		progress: string;
		finishedOn: string | null;
	};
};

const updateProgress = `
	mutation AddressedProgress($input: MetadataProgressUpdateInput!) {
		updateMetadataProgress(input: $input) {
			id
			state
			progress
			finishedOn
		}
	}
`;

const assets = {
	remoteImages: [],
	remoteVideos: [],
	s3Images: [],
	s3Videos: [],
};
const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;
const showEpisode = (episode: number) => ({
	showSeasonNumber: 1,
	showEpisodeNumber: episode,
});

describe("Addressed media progress", () => {
	it("updates only the selected seen row and uses completed episodes for show status", async () => {
		const client = getGraphqlClient(process.env.API_BASE_URL as string);
		const owner = await registerPasswordUser(client);
		const other = await registerPasswordUser(client);
		const ownerHeaders = { Authorization: `Bearer ${owner.apiKey}` };
		const otherHeaders = { Authorization: `Bearer ${other.apiKey}` };
		const suffix = randomUUID();
		const createMetadata = async (input: CreateCustomMetadataInput) => {
			const { createCustomMetadata } = await client.request(
				CreateCustomMetadataDocument,
				{ input },
				ownerHeaders,
			);
			return createCustomMetadata.id;
		};
		const showId = await createMetadata({
			title: `Addressed Progress Show ${suffix}`,
			lot: MediaLot.Show,
			assets,
			showSpecifics: {
				seasons: [
					{
						id: 1,
						seasonNumber: 1,
						name: "Season 1",
						backdropImages: [],
						posterImages: [],
						episodes: [4, 5].map((episodeNumber) => ({
							id: episodeNumber,
							name: `Episode ${episodeNumber}`,
							episodeNumber,
							posterImages: [],
						})),
					},
				],
			},
		});
		const movieId = await createMetadata({
			title: `Addressed Progress Movie ${suffix}`,
			lot: MediaLot.Movie,
			assets,
		});
		// Make the show visible to both users so the authorization check exercises
		// ownership of the seen row independently of private metadata ownership.
		executeTestDatabaseSql(
			`UPDATE metadata SET source = 'tmdb', created_by_user_id = NULL WHERE id = ${sqlString(showId)}`,
		);

		const update = async (input: ProgressInput, headers = ownerHeaders) =>
			(await client.request<ProgressResult>(updateProgress, { input }, headers))
				.updateMetadataProgress;

		const start = (episode: number) =>
			update({
				metadataId: showId,
				change: {
					createNewInProgress: {
						...showEpisode(episode),
						startedOn: new Date().toISOString(),
					},
				},
			});
		const progress = (seenId: string, value: string): ProgressInput => ({
			metadataId: showId,
			seenId,
			change: { changeLatestInProgress: value },
		});
		const details = async (headers = ownerHeaders) =>
			(
				await client.request(
					UserMetadataDetailsDocument,
					{ metadataId: showId },
					headers,
				)
			).userMetadataDetails.response;

		const e4 = await start(4);
		await update(progress(e4.id, "40"));
		const starts = await Promise.allSettled([start(5), start(5)]);
		const successfulStarts = starts.filter(
			(result) => result.status === "fulfilled",
		);
		expect(successfulStarts).toHaveLength(1);
		const e5 = successfulStarts[0].value;
		expect(e5.id).not.toBe(e4.id);
		await expect(start(5)).rejects.toThrow();
		await expect(
			client.request(
				UpdateSeenItemDocument,
				{ input: { seenId: e4.id, ...showEpisode(5) } },
				ownerHeaders,
			),
		).rejects.toThrow();
		await expect(
			update({
				metadataId: showId,
				change: { changeLatestInProgress: "100" },
			}),
		).rejects.toThrow();
		await expect(
			update(progress(e5.id, "100"), otherHeaders),
		).rejects.toThrow();
		await expect(
			update({ ...progress(e5.id, "100"), metadataId: movieId }),
		).rejects.toThrow();
		const movie = await update({
			metadataId: movieId,
			change: { createNewInProgress: { startedOn: new Date().toISOString() } },
		});
		const movieProgress = await update({
			metadataId: movieId,
			seenId: movie.id,
			change: { changeLatestInProgress: "47" },
		});
		expect(movieProgress.id).toBe(movie.id);
		expect(Number(movieProgress.progress)).toBe(47);

		// The second job entry is an observable barrier for the queued legacy
		// request. The ambiguous update must leave both episodes open.
		const { deployBulkMetadataProgressUpdate } = await client.request(
			DeployBulkMetadataProgressUpdateDocument,
			{
				input: [
					{ metadataId: showId, change: { changeLatestInProgress: "100" } },
					{
						metadataId: movieId,
						seenId: movie.id,
						change: { changeLatestInProgress: "48" },
					},
				],
			},
			ownerHeaders,
		);
		expect(deployBulkMetadataProgressUpdate).toBe(true);
		await expect
			.poll(async () => {
				const { userMetadataDetails } = await client.request(
					UserMetadataDetailsDocument,
					{ metadataId: movieId },
					ownerHeaders,
				);
				return Number(userMetadataDetails.response.history[0]?.progress);
			})
			.toBe(48);
		expect(
			(await details()).history.every(
				(row) => row.state === SeenState.InProgress,
			),
		).toBe(true);

		const completed = await update(progress(e5.id, "100"));
		expect(completed).toMatchObject({
			id: e5.id,
			state: SeenState.Completed,
		});
		expect(completed.finishedOn).toBeTruthy();
		expect(await update(progress(e5.id, "100"))).toEqual(completed);
		await expect(update(progress(e5.id, "30"))).rejects.toThrow();

		const after = await details();
		expect(after.history).toHaveLength(2);
		expect(after.history).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: e4.id,
					state: SeenState.InProgress,
					showExtraInformation: { season: 1, episode: 4 },
				}),
				expect.objectContaining({
					id: e5.id,
					state: SeenState.Completed,
					showExtraInformation: { season: 1, episode: 5 },
				}),
			]),
		);
		expect(
			Number(after.history.find((row) => row.id === e4.id)?.progress),
		).toBe(40);
		expect(after.showProgress?.[0]?.episodes).toEqual([
			{ episodeNumber: 4, timesSeen: 0 },
			{ episodeNumber: 5, timesSeen: 1 },
		]);
		const collections = after.collections.map(
			(item) => item.details.collectionName,
		);
		expect(collections).toContain("In Progress");
		expect(collections).not.toContain("Completed");
		expect((await details(otherHeaders)).history).toHaveLength(0);

		await update(progress(e4.id, "100"));
		const finishedCollections = (await details()).collections.map(
			(item) => item.details.collectionName,
		);
		expect(finishedCollections).toContain("Completed");
		expect(finishedCollections).not.toContain("In Progress");
		const rewatch = await start(5);
		expect(rewatch.id).not.toBe(e5.id);
		const rewatching = (await details()).collections.map(
			(item) => item.details.collectionName,
		);
		expect(rewatching).toContain("Completed");
		expect(rewatching).toContain("In Progress");
		await update({
			metadataId: showId,
			seenId: rewatch.id,
			change: { changeLatestState: SeenState.OnAHold },
		});
		const paused = (await details()).collections.map(
			(item) => item.details.collectionName,
		);
		expect(paused).toContain("Completed");
		expect(paused).not.toContain("In Progress");
	}, 30_000);

	it("records the selected anime episode under its original MAL metadata ID", async () => {
		const client = getGraphqlClient(process.env.API_BASE_URL as string);
		const owner = await registerPasswordUser(client);
		const headers = { Authorization: `Bearer ${owner.apiKey}` };
		const title = `Addressed Progress Anime ${randomUUID()}`;
		const { createCustomMetadata } = await client.request(
			CreateCustomMetadataDocument,
			{
				input: {
					title,
					lot: MediaLot.Anime,
					assets,
					animeSpecifics: { episodes: 12 },
				},
			},
			headers,
		);
		const metadataId = createCustomMetadata.id;
		executeTestDatabaseSql(
			`UPDATE metadata SET source = 'myanimelist', created_by_user_id = NULL WHERE id = ${sqlString(metadataId)}`,
		);

		const { updateMetadataProgress: seen } =
			await client.request<ProgressResult>(
				updateProgress,
				{
					input: {
						metadataId,
						change: {
							createNewCompleted: {
								finishedOnDate: {
									animeEpisodeNumber: 5,
									timestamp: new Date().toISOString(),
								},
							},
						},
					},
				},
				headers,
			);
		const { userMetadataDetails } = await client.request(
			UserMetadataDetailsDocument,
			{ metadataId },
			headers,
		);
		expect(userMetadataDetails.response.history).toEqual([
			expect.objectContaining({
				id: seen.id,
				state: SeenState.Completed,
				animeExtraInformation: { episode: 5 },
				showExtraInformation: null,
			}),
		]);
		expect(
			queryTestDatabaseJson<Array<{ id: string; source: string }>>(
				`SELECT json_agg(json_build_object('id', id, 'source', source)) FROM metadata WHERE title = ${sqlString(title)}`,
			),
		).toEqual([{ id: metadataId, source: "myanimelist" }]);
	}, 30_000);
});
