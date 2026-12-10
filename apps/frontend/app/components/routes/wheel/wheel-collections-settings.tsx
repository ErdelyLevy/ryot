import { Button, Group, Select, Stack, TextInput } from "@mantine/core";
import { useState } from "react";
import { type VirtualCollection, wheelApi } from "./api";
import type {
	CollectionDraft,
	PerformWheelAction,
	WheelMeta,
	WheelSettingsData,
} from "./wheel-settings-types";

type WheelCollectionsSettingsProps = {
	busy: boolean;
	loading: boolean;
	collections: VirtualCollection[];
	meta: WheelMeta;
	performAction: PerformWheelAction;
	refreshData: () => Promise<WheelSettingsData>;
};

const emptyCollection: CollectionDraft = {
	name: "",
	media: "",
	poster: "",
	source_label: "",
	source_url: "",
};

export function WheelCollectionsSettings(props: WheelCollectionsSettingsProps) {
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [draft, setDraft] = useState<CollectionDraft>(emptyCollection);

	function selectCollection(id: string | null) {
		setSelectedId(id);
		const collection = props.collections.find((item) => item.id === id);
		setDraft(collection ? { ...collection } : emptyCollection);
	}

	return (
		<Stack>
			<Group align="end">
				<Select
					label="Collection"
					data={props.collections.map((item) => ({
						value: item.id,
						label: item.name,
					}))}
					value={selectedId}
					searchable
					clearable
					onChange={selectCollection}
					style={{ flex: 1 }}
				/>
				<Button variant="default" onClick={() => selectCollection(null)}>
					New
				</Button>
			</Group>
			<TextInput
				label="ID"
				placeholder="Leave blank to generate an ID"
				value={draft.id ?? ""}
				onChange={(event) =>
					setDraft((current) => ({
						...current,
						id: event.currentTarget.value,
					}))
				}
			/>
			<TextInput
				label="Name"
				value={draft.name}
				onChange={(event) =>
					setDraft((current) => ({
						...current,
						name: event.currentTarget.value,
					}))
				}
			/>
			<Select
				label="Media type"
				data={props.meta.media_types}
				value={draft.media || null}
				onChange={(media) =>
					setDraft((current) => ({ ...current, media: media ?? "" }))
				}
				searchable
				clearable
			/>
			<TextInput
				label="Poster URL"
				value={draft.poster ?? ""}
				onChange={(event) =>
					setDraft((current) => ({
						...current,
						poster: event.currentTarget.value,
					}))
				}
			/>
			<TextInput
				label="Source label"
				value={draft.source_label ?? ""}
				onChange={(event) =>
					setDraft((current) => ({
						...current,
						source_label: event.currentTarget.value,
					}))
				}
			/>
			<TextInput
				label="Source URL"
				value={draft.source_url ?? ""}
				onChange={(event) =>
					setDraft((current) => ({
						...current,
						source_url: event.currentTarget.value,
					}))
				}
			/>
			<Group>
				<Button
					loading={props.busy}
					disabled={props.loading || !draft.name.trim() || !draft.media}
					onClick={() =>
						void props.performAction("Virtual collection saved", async () => {
							const saved = (await wheelApi.saveCollection(draft)) as {
								row?: VirtualCollection;
							};
							const refreshed = await props.refreshData();
							const savedId = saved.row?.id ?? draft.id;
							setSelectedId(savedId ?? null);
							const updated = refreshed.collections.find(
								(item) => item.id === savedId,
							);
							if (updated) setDraft({ ...updated });
						})
					}
				>
					Save collection
				</Button>
				{draft.id ? (
					<Button
						color="red"
						variant="light"
						loading={props.busy}
						onClick={() =>
							void props.performAction(
								"Virtual collection deleted",
								async () => {
									const collectionId = draft.id;
									if (!collectionId) return;
									await wheelApi.deleteCollection(collectionId);
									await props.refreshData();
									selectCollection(null);
								},
							)
						}
					>
						Delete
					</Button>
				) : null}
			</Group>
		</Stack>
	);
}
