import { Alert, Center, Loader, Select, Stack, Text } from "@mantine/core";
import type { SeenPartFragment } from "@ryot/generated/graphql/backend/graphql";
import { useState } from "react";
import { dayjsLib } from "~/lib/shared/date-utils";
import { useMetadataDetails, useUserMetadataDetails } from "~/lib/shared/hooks";
import {
	getWatchLabel,
	isActiveWatch,
	useMetadataProgressUpdate,
} from "~/lib/state/media";
import { MetadataInProgressUpdateForm } from "./in-progress-form";
import { MetadataNewProgressUpdateForm } from "./new-progress-form";

export const MetadataProgressUpdateForm = (props: {
	closeMetadataProgressUpdateModal: () => void;
}) => {
	const { metadataToUpdate } = useMetadataProgressUpdate();

	const [{ data: metadataDetails }] = useMetadataDetails(
		metadataToUpdate?.metadataId,
	);
	const { data: userMetadataDetails } = useUserMetadataDetails(
		metadataToUpdate?.metadataId,
	);

	if (!metadataDetails || !metadataToUpdate || !userMetadataDetails)
		return (
			<Center p="lg">
				<Loader type="dots" />
			</Center>
		);

	const onSubmit = () => {
		props.closeMetadataProgressUpdateModal();
	};

	return (
		<Stack>
			<Text fw="bold" ta="center" truncate>
				{metadataDetails.title}
			</Text>
			{metadataToUpdate.activeSeenIds?.length ? (
				<ActiveWatchProgressForm
					key={`${metadataDetails.id}:${metadataToUpdate.activeSeenIds.join(",")}`}
					onSubmit={onSubmit}
					metadataId={metadataDetails.id}
					seenIds={metadataToUpdate.activeSeenIds}
					history={userMetadataDetails.history}
				/>
			) : (
				<MetadataNewProgressUpdateForm
					onSubmit={onSubmit}
					metadataId={metadataDetails.id}
					history={userMetadataDetails.history}
				/>
			)}
		</Stack>
	);
};

function ActiveWatchProgressForm(props: {
	metadataId: string;
	history: SeenPartFragment[];
	seenIds: string[];
	onSubmit: () => void;
}) {
	const [selectedId, setSelectedId] = useState(
		props.seenIds.length === 1 ? props.seenIds[0] : null,
	);
	const candidates = props.history.filter(
		(watch) => props.seenIds.includes(watch.id) && isActiveWatch(watch),
	);
	const selected = candidates.find((watch) => watch.id === selectedId);

	return (
		<>
			{props.seenIds.length > 1 ? (
				<Select
					label="Choose a history entry"
					value={selected?.id ?? null}
					allowDeselect={false}
					onChange={(value) => {
						if (value) setSelectedId(value);
					}}
					data={candidates.map((watch) => ({
						value: watch.id,
						label: `${getWatchLabel(watch, "History entry")} · ${Number(watch.progress)}% · ${dayjsLib(watch.startedOn ?? watch.lastUpdatedOn).format("LLL")}`,
					}))}
				/>
			) : null}
			{selected ? (
				<MetadataInProgressUpdateForm
					key={selected.id}
					onSubmit={props.onSubmit}
					metadataId={props.metadataId}
					inProgress={selected}
				/>
			) : candidates.length > 0 && selectedId == null ? null : (
				<Alert color="orange">
					This history entry is no longer in progress.
				</Alert>
			)}
		</>
	);
}
