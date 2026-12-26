import type { SeenPartFragment } from "@ryot/generated/graphql/backend/graphql";
import { z } from "zod";

const number = z.number().int().min(0).max(2_147_483_647);
export const playerEpisodeSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("movie") }),
	z.object({ kind: z.literal("show"), season: number, episode: number }),
	z.object({ kind: z.literal("anime"), episode: number.min(1) }),
]);
export type PlayerEpisode = z.infer<typeof playerEpisodeSchema>;

export function playerEpisodeKey(episode: PlayerEpisode) {
	switch (episode.kind) {
		case "movie":
			return "movie";
		case "show":
			return `show:${episode.season}:${episode.episode}`;
		case "anime":
			return `anime:${episode.episode}`;
	}
}

export function matchesPlayerEpisode(
	row: SeenPartFragment,
	episode: PlayerEpisode,
) {
	if (episode.kind === "anime")
		return row.animeExtraInformation?.episode === episode.episode;
	if (episode.kind === "show")
		return (
			row.showExtraInformation?.season === episode.season &&
			row.showExtraInformation.episode === episode.episode
		);
	return !row.showExtraInformation && !row.animeExtraInformation;
}

export function newPlayerWatchFields(
	episode: PlayerEpisode,
	startedOn: string,
) {
	switch (episode.kind) {
		case "show":
			return {
				startedOn,
				showSeasonNumber: episode.season,
				showEpisodeNumber: episode.episode,
			};
		case "anime":
			return { startedOn, animeEpisodeNumber: episode.episode };
		case "movie":
			return { startedOn };
	}
}
