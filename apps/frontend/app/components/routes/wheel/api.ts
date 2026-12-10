export type WheelItem = {
	id: string;
	title: string;
	poster?: string | null;
	w?: number;
	[key: string]: unknown;
};

export type WheelPreset = {
	id: string;
	name: string;
	media_types: string[];
	collections: string[];
	virtual_collection_ids: string[];
	weights: Record<string, number>;
};

export type WheelSnapshot = {
	snapshot_id: string;
	wheel_items: WheelItem[];
	preset_name: string | null;
};

export type WheelWinner = {
	winner: WheelItem;
	winner_index: number;
	winner_id: string;
};

export type WheelSettings = {
	spin_duration: number;
	spin_speed: number;
	sound_muted: boolean;
};

export type VirtualCollection = {
	id: string;
	name: string;
	media: string;
	poster: string | null;
	source_label: string | null;
	source_url: string | null;
};

export type HistoryEntry = {
	id: string;
	created_at: string;
	preset_name: string | null;
	winner: WheelItem | null;
	wheel_items: WheelItem[];
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await fetch(`/api/wheel/${path}`, {
		cache: "no-store",
		...init,
	});
	const data = await response.json().catch(() => null);
	if (!response.ok || data?.ok === false) {
		throw new Error(data?.error || `Wheel: HTTP ${response.status}`);
	}
	return data as T;
}

function post<T>(path: string, body: object) {
	return request<T>(path, {
		method: "POST",
		body: JSON.stringify(body),
		headers: { "Content-Type": "application/json" },
	});
}

export const wheelApi = {
	presets: () => request<{ presets: WheelPreset[] }>("presets"),
	meta: () =>
		request<{
			media_types: string[];
			collections: string[];
			collection_media_types: { category_name: string; media_type: string }[];
		}>("meta"),
	collections: () =>
		request<{ rows: VirtualCollection[] }>("virtual-collections"),
	history: () => request<{ rows: HistoryEntry[] }>("history"),
	historyEntry: (id: string) =>
		request<{ row: HistoryEntry }>(`history/${encodeURIComponent(id)}`),
	settings: () => request<{ settings: WheelSettings }>("settings"),
	saveSettings: (settings: WheelSettings) => post("settings", settings),
	savePreset: (preset: Omit<WheelPreset, "id"> & { id?: string }) =>
		post("presets", preset),
	deletePreset: (id: string) =>
		request(`presets/${encodeURIComponent(id)}`, { method: "DELETE" }),
	saveCollection: (
		collection: Omit<VirtualCollection, "id"> & { id?: string },
	) => post("virtual-collections", collection),
	deleteCollection: (id: string) =>
		request(`virtual-collections/${encodeURIComponent(id)}`, {
			method: "DELETE",
		}),
	items: (id: string) =>
		request<{ rows: WheelItem[] }>(`items?preset_id=${encodeURIComponent(id)}`),
	begin: (id: string) => post<WheelSnapshot>("random/begin", { preset_id: id }),
	winner: (id: string, history = false) =>
		post<WheelWinner>(
			"random/winner",
			history ? { base_history_id: id } : { snapshot_id: id },
		),
	commit: (id: string, winnerIndex: number, history = false) =>
		post<{ history_id: string }>("random/commit", {
			...(history ? { base_history_id: id } : { snapshot_id: id }),
			winner_index: winnerIndex,
		}),
	abort: (id: string) => post("random/abort", { snapshot_id: id }),
};
