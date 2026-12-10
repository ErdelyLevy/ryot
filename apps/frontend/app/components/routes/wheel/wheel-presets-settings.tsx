import {
	Button,
	Group,
	MultiSelect,
	NumberInput,
	Select,
	Stack,
	Text,
	TextInput,
} from "@mantine/core";
import { useState } from "react";
import { type WheelPreset, wheelApi } from "./api";
import type {
	PerformWheelAction,
	PresetDraft,
	WheelMeta,
	WheelSettingsData,
} from "./wheel-settings-types";

type WheelPresetsSettingsProps = {
	busy: boolean;
	loading: boolean;
	meta: WheelMeta;
	presets: WheelPreset[];
	collections: WheelSettingsData["collections"];
	performAction: PerformWheelAction;
	refreshData: () => Promise<WheelSettingsData>;
};

const emptyPreset: PresetDraft = {
	name: "",
	media_types: [],
	collections: [],
	virtual_collection_ids: [],
	weights: {},
};

function getPresetDraft(preset: WheelPreset): PresetDraft {
	return {
		id: preset.id,
		name: preset.name,
		media_types: preset.media_types ?? [],
		collections: preset.collections ?? [],
		virtual_collection_ids: preset.virtual_collection_ids ?? [],
		weights: preset.weights ?? {},
	};
}

function updatePresetSources(
	current: PresetDraft,
	collections: string[],
	virtualCollectionIds: string[],
) {
	const keys = [
		...collections,
		...virtualCollectionIds.map((id) => `vc:${id}`),
	];
	return {
		...current,
		collections,
		virtual_collection_ids: virtualCollectionIds,
		weights: Object.fromEntries(
			keys.map((key) => [key, current.weights[key] ?? 1]),
		),
	};
}

export function WheelPresetsSettings(props: WheelPresetsSettingsProps) {
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [draft, setDraft] = useState<PresetDraft>(emptyPreset);
	const matchingCollections = new Set(
		props.meta.collection_media_types
			.filter((item) => draft.media_types.includes(item.media_type))
			.map((item) => item.category_name),
	);
	const weightEntries = [
		...draft.collections.map((name) => ({ key: name, label: name })),
		...draft.virtual_collection_ids.map((id) => ({
			key: `vc:${id}`,
			label: props.collections.find((item) => item.id === id)?.name || id,
		})),
	];

	function selectPreset(id: string | null) {
		setSelectedId(id);
		const preset = props.presets.find((item) => item.id === id);
		setDraft(preset ? getPresetDraft(preset) : emptyPreset);
	}

	return (
		<Stack>
			<Group align="end">
				<Select
					label="Preset"
					data={props.presets.map((preset) => ({
						value: preset.id,
						label: preset.name,
					}))}
					value={selectedId}
					searchable
					clearable
					onChange={selectPreset}
					style={{ flex: 1 }}
				/>
				<Button variant="default" onClick={() => selectPreset(null)}>
					New
				</Button>
			</Group>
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
			<MultiSelect
				label="Media types"
				data={props.meta.media_types}
				value={draft.media_types}
				onChange={(media_types) =>
					setDraft((current) => ({ ...current, media_types }))
				}
				searchable
				clearable
				maxDropdownHeight={220}
			/>
			<MultiSelect
				label="Ryot collections"
				data={[
					...new Set([
						...props.meta.collections.filter((name) =>
							matchingCollections.has(name),
						),
						...draft.collections,
					]),
				]}
				value={draft.collections}
				hidePickedOptions
				disabled={!draft.media_types.length}
				placeholder={
					draft.media_types.length
						? "Select collections"
						: "Select media types first"
				}
				onChange={(collections) =>
					setDraft((current) =>
						updatePresetSources(
							current,
							collections,
							current.virtual_collection_ids,
						),
					)
				}
				searchable
				clearable
				maxDropdownHeight={220}
			/>
			<MultiSelect
				label="Virtual collections"
				data={props.collections
					.filter(
						(item) =>
							draft.media_types.includes(item.media) ||
							draft.virtual_collection_ids.includes(item.id),
					)
					.map((item) => ({
						value: item.id,
						label: item.name,
					}))}
				value={draft.virtual_collection_ids}
				hidePickedOptions
				disabled={!draft.media_types.length}
				placeholder={
					draft.media_types.length
						? "Select virtual collections"
						: "Select media types first"
				}
				onChange={(virtual_collection_ids) =>
					setDraft((current) =>
						updatePresetSources(
							current,
							current.collections,
							virtual_collection_ids,
						),
					)
				}
				searchable
				clearable
				maxDropdownHeight={220}
			/>
			{weightEntries.length ? (
				<Stack gap="xs">
					<Text fw={500}>Weights</Text>
					{weightEntries.map((entry) => (
						<NumberInput
							key={entry.key}
							label={entry.label}
							min={0}
							step={0.1}
							decimalScale={1}
							value={draft.weights[entry.key] ?? 1}
							onChange={(value) => {
								const weight = Number(value);
								setDraft((current) => ({
									...current,
									weights: {
										...current.weights,
										[entry.key]:
											Number.isFinite(weight) && weight >= 0 ? weight : 1,
									},
								}));
							}}
						/>
					))}
				</Stack>
			) : (
				<Text c="dimmed" size="sm">
					Select collections or virtual collections to set their weights.
				</Text>
			)}
			<Group>
				<Button
					loading={props.busy}
					disabled={
						props.loading ||
						!draft.name.trim() ||
						!draft.media_types.length ||
						(!draft.collections.length && !draft.virtual_collection_ids.length)
					}
					onClick={() =>
						void props.performAction("Preset saved", async () => {
							const saved = (await wheelApi.savePreset(draft)) as {
								preset?: WheelPreset;
							};
							const refreshed = await props.refreshData();
							const savedId = saved.preset?.id ?? draft.id;
							setSelectedId(savedId ?? null);
							const updated = refreshed.presets.find(
								(preset) => preset.id === savedId,
							);
							if (updated) setDraft(getPresetDraft(updated));
						})
					}
				>
					Save preset
				</Button>
				{draft.id ? (
					<Button
						color="red"
						variant="light"
						loading={props.busy}
						onClick={() =>
							void props.performAction("Preset deleted", async () => {
								const presetId = draft.id;
								if (!presetId) return;
								await wheelApi.deletePreset(presetId);
								await props.refreshData();
								selectPreset(null);
							})
						}
					>
						Delete
					</Button>
				) : null}
			</Group>
		</Stack>
	);
}
