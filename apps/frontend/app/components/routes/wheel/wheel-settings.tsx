import { Accordion, Alert, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { MediaLot } from "@ryot/generated/graphql/backend/graphql";
import { useEffect, useState } from "react";
import { type WheelSettings, wheelApi } from "./api";
import { WheelCollectionsSettings } from "./wheel-collections-settings";
import { WheelPresetsSettings } from "./wheel-presets-settings";
import type {
	PerformWheelAction,
	WheelMeta,
	WheelSettingsData,
} from "./wheel-settings-types";
import { WheelSpinSettings } from "./wheel-spin-settings";

type WheelSettingsProps = {
	onChanged: () => void | Promise<void>;
};

const defaultSettings: WheelSettings = {
	spin_duration: 20,
	spin_speed: 1,
	sound_muted: false,
};

function getErrorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

export function WheelSettingsPanel(props: WheelSettingsProps) {
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [settings, setSettings] = useState(defaultSettings);
	const [meta, setMeta] = useState<WheelMeta>({
		media_types: [],
		collections: [],
		collection_media_types: [],
	});
	const [settingsData, setSettingsData] = useState<WheelSettingsData>({
		presets: [],
		collections: [],
	});

	async function refreshData() {
		const [settingsResult, presetsResult, metaResult, collectionsResult] =
			await Promise.all([
				wheelApi.settings(),
				wheelApi.presets(),
				wheelApi.meta(),
				wheelApi.collections(),
			]);
		setSettings(settingsResult.settings);
		setMeta({
			...metaResult,
			media_types: [
				...new Set([
					...Object.values(MediaLot).map((value) => value.toLowerCase()),
					...metaResult.media_types,
					...collectionsResult.rows.map((item) => item.media),
				]),
			],
		});
		const nextData = {
			presets: presetsResult.presets,
			collections: collectionsResult.rows,
		};
		setSettingsData(nextData);
		return nextData;
	}

	useEffect(() => {
		let active = true;
		void Promise.all([
			wheelApi.settings(),
			wheelApi.presets(),
			wheelApi.meta(),
			wheelApi.collections(),
		])
			.then(
				([settingsResult, presetsResult, metaResult, collectionsResult]) => {
					if (!active) return;
					setSettings(settingsResult.settings);
					setMeta({
						...metaResult,
						media_types: [
							...new Set([
								...Object.values(MediaLot).map((value) => value.toLowerCase()),
								...metaResult.media_types,
								...collectionsResult.rows.map((item) => item.media),
							]),
						],
					});
					setSettingsData({
						presets: presetsResult.presets,
						collections: collectionsResult.rows,
					});
				},
			)
			.catch((loadError: unknown) => {
				if (active)
					setError(
						`Failed to load Wheel settings: ${getErrorMessage(loadError)}`,
					);
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, []);

	const performAction: PerformWheelAction = async (label, action) => {
		setBusy(true);
		setError(null);
		try {
			await action();
			await props.onChanged();
			notifications.show({ message: label, color: "green" });
		} catch (actionError) {
			const message = getErrorMessage(actionError);
			setError(`${label}: ${message}`);
			notifications.show({ color: "red", message: `${label}: ${message}` });
		} finally {
			setBusy(false);
		}
	};

	return (
		<Stack gap="md">
			{error ? <Alert color="red">{error}</Alert> : null}
			{loading ? <Text c="dimmed">Loading Wheel settings…</Text> : null}
			<Accordion multiple defaultValue={["spin", "presets", "collections"]}>
				<Accordion.Item value="spin">
					<Accordion.Control>Spin</Accordion.Control>
					<Accordion.Panel>
						<WheelSpinSettings
							busy={busy}
							loading={loading}
							settings={settings}
							onChange={setSettings}
							onSave={() =>
								void performAction("Spin settings saved", async () => {
									await wheelApi.saveSettings(settings);
								})
							}
						/>
					</Accordion.Panel>
				</Accordion.Item>
				<Accordion.Item value="presets">
					<Accordion.Control>Presets</Accordion.Control>
					<Accordion.Panel>
						<WheelPresetsSettings
							busy={busy}
							loading={loading}
							meta={meta}
							presets={settingsData.presets}
							collections={settingsData.collections}
							performAction={performAction}
							refreshData={refreshData}
						/>
					</Accordion.Panel>
				</Accordion.Item>
				<Accordion.Item value="collections">
					<Accordion.Control>Virtual collections</Accordion.Control>
					<Accordion.Panel>
						<WheelCollectionsSettings
							busy={busy}
							loading={loading}
							collections={settingsData.collections}
							meta={meta}
							performAction={performAction}
							refreshData={refreshData}
						/>
					</Accordion.Panel>
				</Accordion.Item>
			</Accordion>
		</Stack>
	);
}
