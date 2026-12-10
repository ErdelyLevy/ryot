import type { VirtualCollection, WheelPreset } from "./api";

export type WheelMeta = {
	media_types: string[];
	collections: string[];
	collection_media_types: { category_name: string; media_type: string }[];
};

export type PresetDraft = Omit<WheelPreset, "id"> & { id?: string };
export type CollectionDraft = Omit<VirtualCollection, "id"> & { id?: string };

export type WheelSettingsData = {
	presets: WheelPreset[];
	collections: VirtualCollection[];
};

export type PerformWheelAction = (
	label: string,
	action: () => Promise<void>,
) => Promise<void>;
