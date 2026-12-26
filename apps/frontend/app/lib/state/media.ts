import {
	type EntityLot,
	MediaLot,
	type ReviewItem,
	type SeenPartFragment,
	SeenState,
} from "@ryot/generated/graphql/backend/graphql";
import { atom, useAtom } from "jotai";
import { match } from "ts-pattern";
import {
	getMetadataDetailsQuery,
	getUserMetadataDetailsQuery,
	queryClient,
} from "~/lib/shared/react-query";

export type UpdateProgressData = {
	metadataId: string;
	seenId?: string;
	activeSeenIds?: string[];
	showSeasonNumber?: number;
	mangaVolumeNumber?: number;
	showEpisodeNumber?: number;
	animeEpisodeNumber?: number;
	mangaChapterNumber?: string;
	podcastEpisodeNumber?: number;
	providersConsumedOn?: string[];
	showAllEpisodesBefore?: boolean;
	animeAllEpisodesBefore?: boolean;
	podcastAllEpisodesBefore?: boolean;
	showSeasonEpisodesBefore?: boolean;
	mangaAllChaptersOrVolumesBefore?: boolean;
};

export const isActiveWatch = (watch: SeenPartFragment) =>
	watch.state === SeenState.InProgress || watch.state === SeenState.OnAHold;

export const getWatchLabel = (watch: SeenPartFragment, fallback = "this") => {
	if (watch.showExtraInformation) {
		const { season, episode } = watch.showExtraInformation;
		return `S${season}-E${episode}`;
	}
	const episode =
		watch.animeExtraInformation?.episode ??
		watch.podcastExtraInformation?.episode;
	if (episode != null) return `EP-${episode}`;
	const { chapter, volume } = watch.mangaExtraInformation ?? {};
	if (chapter != null) return `CH-${chapter}`;
	if (volume != null) return `VOL-${volume}`;
	return fallback;
};

const matchesProgressDraft = (
	watch: SeenPartFragment,
	draft: UpdateProgressData,
) => {
	if (draft.showSeasonNumber != null || draft.showEpisodeNumber != null) {
		return (
			watch.showExtraInformation?.season === draft.showSeasonNumber &&
			watch.showExtraInformation?.episode === draft.showEpisodeNumber
		);
	}
	if (draft.animeEpisodeNumber != null)
		return watch.animeExtraInformation?.episode === draft.animeEpisodeNumber;
	if (draft.podcastEpisodeNumber != null)
		return (
			watch.podcastExtraInformation?.episode === draft.podcastEpisodeNumber
		);
	if (draft.mangaChapterNumber != null || draft.mangaVolumeNumber != null) {
		const { chapter, volume } = watch.mangaExtraInformation ?? {};
		return (
			(volume ?? undefined) === draft.mangaVolumeNumber &&
			(chapter == null
				? draft.mangaChapterNumber == null
				: draft.mangaChapterNumber != null &&
					Number(chapter) === Number(draft.mangaChapterNumber))
		);
	}
	return true;
};

const metadataProgressUpdateAtom = atom<UpdateProgressData | null>(null);

export const useMetadataProgressUpdate = () => {
	const [metadataToUpdate, updateMetadataToUpdate] = useAtom(
		metadataProgressUpdateAtom,
	);

	const initializeMetadataToUpdate = async (
		draft: UpdateProgressData | null,
		determineNext?: boolean,
	) => {
		if (draft) {
			const target = { ...draft };
			const [metadataDetails, userMetadataDetails] = await Promise.all([
				queryClient.ensureQueryData(getMetadataDetailsQuery(target.metadataId)),
				queryClient.ensureQueryData(
					getUserMetadataDetailsQuery(target.metadataId),
				),
			]);
			const { history } = userMetadataDetails;
			const activeSeenIds = target.seenId
				? [target.seenId]
				: history
						.filter(isActiveWatch)
						.filter((watch) => matchesProgressDraft(watch, target))
						.map((watch) => watch.id);
			target.activeSeenIds = activeSeenIds;
			const previous = history.find((watch) => watch.id === activeSeenIds[0]);
			target.providersConsumedOn = [
				...(previous?.providersConsumedOn ??
					history[0]?.providersConsumedOn ??
					[]),
			];
			if (determineNext && activeSeenIds.length === 0) {
				const nextEntry = userMetadataDetails?.nextEntry;
				if (nextEntry) {
					match(metadataDetails.lot)
						.with(MediaLot.Manga, () => {
							target.mangaChapterNumber = nextEntry.chapter || undefined;
						})
						.with(MediaLot.Anime, () => {
							target.animeEpisodeNumber = nextEntry.episode ?? undefined;
						})
						.with(MediaLot.Podcast, () => {
							target.podcastEpisodeNumber = nextEntry.episode ?? undefined;
						})
						.with(MediaLot.Show, () => {
							target.showSeasonNumber = nextEntry.season ?? undefined;
							target.showEpisodeNumber = nextEntry.episode ?? undefined;
						})
						.otherwise(() => undefined);
				}
			}
			updateMetadataToUpdate(target);
		} else {
			updateMetadataToUpdate(null);
		}
	};

	return {
		metadataToUpdate,
		updateMetadataToUpdate,
		initializeMetadataToUpdate,
	};
};

export type ReviewEntityData = {
	entityId: string;
	entityLot: EntityLot;
	entityTitle: string;
	metadataLot?: MediaLot;
	existingReview?: Partial<ReviewItem>;
};

export const reviewEntityAtom = atom<ReviewEntityData | null>(null);

export const useReviewEntity = () => {
	return useAtom(reviewEntityAtom);
};

export type AddEntityToCollectionsData = {
	entityId: string;
	entityLot: EntityLot;
};

export const addEntityToCollectionsAtom =
	atom<AddEntityToCollectionsData | null>(null);

export const useAddEntityToCollections = () => {
	return useAtom(addEntityToCollectionsAtom);
};
