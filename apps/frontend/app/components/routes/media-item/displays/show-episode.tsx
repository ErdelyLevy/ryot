import { Box, Button, Group } from "@mantine/core";
import { EntityTranslationVariant } from "@ryot/generated/graphql/backend/graphql";
import { IconPlayerPlay } from "@tabler/icons-react";
import { useMemo } from "react";
import {
	useMetadataTranslationValue,
	useUserMetadataDetails,
} from "~/lib/shared/hooks";
import { isActiveWatch, useMetadataProgressUpdate } from "~/lib/state/media";
import type { Season, SeasonProgress } from "../types";
import { DisplaySeasonOrEpisodeDetails } from "./season-episode-details";

export const DisplayShowEpisode = (props: {
	seasonIdx: number;
	episodeIdx: number;
	metadataId: string;
	seasonNumber: number;
	episode: Season["episodes"][number];
	episodeProgress?: SeasonProgress["episodes"][number];
	onPlayEpisode?: (season: number, episode: number) => void;
}) => {
	const { initializeMetadataToUpdate } = useMetadataProgressUpdate();
	const { data: userMetadataDetails } = useUserMetadataDetails(
		props.metadataId,
	);
	const numTimesEpisodeSeen = props.episodeProgress?.timesSeen || 0;
	const episodeInProgress = userMetadataDetails?.history.some(
		(watch) =>
			isActiveWatch(watch) &&
			watch.showExtraInformation?.season === props.seasonNumber &&
			watch.showExtraInformation.episode === props.episode.episodeNumber,
	);
	const showExtraInformation = useMemo(
		() => ({
			season: props.seasonNumber,
			episode: props.episode.episodeNumber,
		}),
		[props.seasonNumber, props.episode.episodeNumber],
	);
	const episodeTitleTranslation = useMetadataTranslationValue({
		metadataId: props.metadataId,
		showExtraInformation,
		variant: EntityTranslationVariant.Title,
	});
	const episodeDescriptionTranslation = useMetadataTranslationValue({
		metadataId: props.metadataId,
		showExtraInformation,
		variant: EntityTranslationVariant.Description,
	});
	const episodeName = `${props.episode.episodeNumber}. ${
		episodeTitleTranslation ?? props.episode.name
	}`;

	return (
		<Box my="lg" ml="md">
			<DisplaySeasonOrEpisodeDetails
				{...props.episode}
				name={episodeName}
				key={props.episode.episodeNumber}
				displayIndicator={numTimesEpisodeSeen}
				publishDate={props.episode.publishDate}
				overview={episodeDescriptionTranslation ?? props.episode.overview}
			>
				<Group gap="xs">
					<Button
						size="xs"
						color="blue"
						variant={numTimesEpisodeSeen > 0 ? "default" : "outline"}
						onClick={() => {
							initializeMetadataToUpdate({
								metadataId: props.metadataId,
								showSeasonNumber: props.seasonNumber,
								showEpisodeNumber: props.episode.episodeNumber,
							});
						}}
					>
						{episodeInProgress
							? "Set progress"
							: numTimesEpisodeSeen > 0
								? "Rewatch this"
								: "Mark as seen"}
					</Button>
					{props.onPlayEpisode ? (
						<Button
							size="xs"
							variant="outline"
							leftSection={<IconPlayerPlay size={14} />}
							onClick={() =>
								props.onPlayEpisode?.(
									props.seasonNumber,
									props.episode.episodeNumber,
								)
							}
						>
							Watch
						</Button>
					) : null}
				</Group>
			</DisplaySeasonOrEpisodeDetails>
		</Box>
	);
};
