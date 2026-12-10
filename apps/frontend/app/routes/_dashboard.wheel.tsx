import {
	ActionIcon,
	Alert,
	Button,
	Group,
	Menu,
	Paper,
	ScrollArea,
	Select,
	Stack,
	TextInput,
	Title,
} from "@mantine/core";
import { IconDotsVertical, IconRefresh } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	type HistoryEntry,
	type WheelItem,
	type WheelPreset,
	type WheelSettings,
	wheelApi,
} from "~/components/routes/wheel/api";
import { WheelCanvas } from "~/components/routes/wheel/wheel-canvas";
import { WheelResult } from "~/components/routes/wheel/wheel-result";
import { WheelSettingsPanel } from "~/components/routes/wheel/wheel-settings";
import classes from "~/styles/wheel.module.css";

type Panel = "result" | "list" | "history" | "settings";
const labels: Record<Panel, string> = {
	result: "Result",
	list: "List",
	history: "History",
	settings: "Settings",
};

export default function WheelPage() {
	const [presets, setPresets] = useState<WheelPreset[]>([]);
	const [preset, setPreset] = useState<string | null>(null);
	const [items, setItems] = useState<WheelItem[]>([]);
	const [list, setList] = useState<WheelItem[]>([]);
	const [history, setHistory] = useState<HistoryEntry[]>([]);
	const [snapshot, setSnapshot] = useState<string | null>(null);
	const [historyId, setHistoryId] = useState<string | null>(null);
	const [result, setResult] = useState<WheelItem | null>(null);
	const [settings, setSettings] = useState<WheelSettings>({
		spin_duration: 20,
		spin_speed: 1,
		sound_muted: false,
	});
	const [panel, setPanel] = useState<Panel>("list");
	const [search, setSearch] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [rotation, setRotation] = useState(0);
	const [revision, setRevision] = useState(0);
	const frame = useRef(0);
	const rotationRef = useRef(0);
	const generation = useRef(0);
	const pendingSnapshot = useRef<string | null>(null);
	const sound = useRef<HTMLAudioElement | null>(null);

	const refresh = useCallback(async () => {
		try {
			const [p, h, s] = await Promise.all([
				wheelApi.presets(),
				wheelApi.history(),
				wheelApi.settings(),
			]);
			setPresets(p.presets);
			setHistory(h.rows);
			setSettings(s.settings);
			setPreset((current) =>
				p.presets.some((item) => item.id === current)
					? current
					: (p.presets[0]?.id ?? null),
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, []);

	useEffect(() => {
		void refresh();
		return () => {
			generation.current++;
			cancelAnimationFrame(frame.current);
			sound.current?.pause();
			if (pendingSnapshot.current)
				void wheelApi.abort(pendingSnapshot.current).catch(() => {});
		};
	}, [refresh]);

	useEffect(() => {
		const current = ++generation.current;
		const previous = pendingSnapshot.current;
		pendingSnapshot.current = null;
		if (previous) void wheelApi.abort(previous).catch(() => {});
		if (!preset) {
			setItems([]);
			setList([]);
			setSnapshot(null);
			setBusy(false);
			return;
		}
		setBusy(true);
		setError("");
		setItems([]);
		setSnapshot(null);
		setHistoryId(null);
		wheelApi
			.begin(preset)
			.then(async (s) => {
				if (generation.current !== current) {
					void wheelApi.abort(s.snapshot_id).catch(() => {});
					return;
				}
				pendingSnapshot.current = s.snapshot_id;
				setItems(s.wheel_items);
				setSnapshot(s.snapshot_id);
				const l = await wheelApi.items(preset);
				if (generation.current === current) setList(l.rows);
			})
			.catch((e) => {
				if (generation.current === current)
					setError(e instanceof Error ? e.message : String(e));
			})
			.finally(() => {
				if (generation.current === current) setBusy(false);
			});
	}, [preset, revision]);

	const spin = async () => {
		const id = historyId || snapshot;
		if (!id || !items.length || busy) return;
		setBusy(true);
		setError("");
		if (!settings.sound_muted) {
			sound.current = new Audio("/wheel-sounds/spin.mp3");
			sound.current.loop = true;
			sound.current.volume = 0.35;
			void sound.current.play().catch(() => {});
		}
		try {
			const winner = await wheelApi.winner(id, !!historyId);
			if (winner.winner_index < 0 || winner.winner_index >= items.length) {
				throw new Error("The wheel returned an invalid result");
			}
			const weights = items.map((item) =>
				Number(item.w) > 0 ? Number(item.w) : 1,
			);
			const total = weights.reduce((sum, w) => sum + w, 0);
			const before = weights
				.slice(0, winner.winner_index)
				.reduce((sum, w) => sum + w, 0);
			const target =
				((before + weights[winner.winner_index] / 2) / total) * Math.PI * 2;
			const start = rotationRef.current;
			const turn = Math.PI * 2;
			const distance =
				((((-target - start) % turn) + turn) % turn) +
				turn *
					Math.max(
						2,
						Math.ceil((settings.spin_duration * settings.spin_speed) / 3),
					);
			await new Promise<void>((resolve) => {
				const began = performance.now();
				const tick = (now: number) => {
					const t = Math.min(
						1,
						(now - began) / (settings.spin_duration * 1000),
					);
					rotationRef.current = start + distance * (1 - (1 - t) ** 3);
					setRotation(rotationRef.current);
					if (t < 1) frame.current = requestAnimationFrame(tick);
					else resolve();
				};
				frame.current = requestAnimationFrame(tick);
			});
			await wheelApi.commit(id, winner.winner_index, !!historyId);
			if (!historyId) {
				pendingSnapshot.current = null;
				setSnapshot(null);
			}
			sound.current?.pause();
			if (!settings.sound_muted)
				void new Audio("/wheel-sounds/ding.mp3").play().catch(() => {});
			setResult(winner.winner);
			setPanel("result");
			setHistory((await wheelApi.history()).rows);
			if (!historyId && preset) {
				const next = await wheelApi.begin(preset);
				pendingSnapshot.current = next.snapshot_id;
				setItems(next.wheel_items);
				setSnapshot(next.snapshot_id);
			}
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			sound.current?.pause();
			setBusy(false);
		}
	};

	const openHistory = async (id: string) => {
		try {
			const { row } = await wheelApi.historyEntry(id);
			if (snapshot) await wheelApi.abort(snapshot);
			pendingSnapshot.current = null;
			setSnapshot(null);
			setHistoryId(id);
			setItems(row.wheel_items);
			setResult(row.winner);
			setPanel("history");
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	};

	return (
		<div className={classes.layout}>
			<section className={classes.wheelArea} aria-label="Wheel">
				<div className={classes.toolbar}>
					<Select
						aria-label="Preset"
						className={classes.presetSelect}
						placeholder="Select a preset"
						data={presets.map((p) => ({ value: p.id, label: p.name }))}
						value={preset}
						onChange={setPreset}
						disabled={busy}
					/>
				</div>
				<div className={classes.panelMenu}>
					<Menu position="bottom-end">
						<Menu.Target>
							<ActionIcon
								aria-label="Wheel sections"
								variant="subtle"
								size="lg"
							>
								<IconDotsVertical />
							</ActionIcon>
						</Menu.Target>
						<Menu.Dropdown>
							{(Object.keys(labels) as Panel[]).map((key) => (
								<Menu.Item
									key={key}
									disabled={busy && key === "settings"}
									onClick={() => setPanel(key)}
								>
									{labels[key]}
								</Menu.Item>
							))}
						</Menu.Dropdown>
					</Menu>
				</div>
				<Stack align="center" gap="sm" className={classes.wheelContent}>
					{error && (
						<Alert color="red" onClose={() => setError("")} withCloseButton>
							{error}
						</Alert>
					)}
					<div className={classes.wheel}>
						<WheelCanvas
							items={items}
							rotation={rotation}
							onRoll={spin}
							disabled={busy || !items.length || (!snapshot && !historyId)}
							onSelect={(item) => {
								setResult(item);
								setPanel("result");
							}}
						/>
					</div>
				</Stack>
				<Button
					variant="default"
					className={classes.refreshButton}
					leftSection={<IconRefresh size={16} />}
					disabled={busy || !preset}
					onClick={() => setRevision((value) => value + 1)}
				>
					Refresh wheel
				</Button>
			</section>
			<Paper component="aside" radius={0} className={classes.panel}>
				<Group px="md" pt="md" pb="sm">
					<Title order={4}>{labels[panel]}</Title>
				</Group>
				<ScrollArea className={classes.panelBody} px="md" pb="md" type="auto">
					{panel === "result" && <WheelResult item={result} />}
					{panel === "list" && (
						<Stack>
							<TextInput
								placeholder="Search"
								value={search}
								onChange={(e) => setSearch(e.currentTarget.value)}
							/>
							{list
								.filter((item) =>
									item.title.toLowerCase().includes(search.toLowerCase()),
								)
								.map((item, index) => (
									<Button
										key={`${item.id}-${index}`}
										variant="subtle"
										onClick={() => {
											setResult(item);
											setPanel("result");
										}}
									>
										{item.title}
									</Button>
								))}
						</Stack>
					)}
					{panel === "history" && (
						<Stack>
							{history.map((entry) => (
								<Button
									key={entry.id}
									variant="subtle"
									disabled={busy}
									onClick={() => void openHistory(entry.id)}
								>
									{entry.winner?.title || entry.preset_name || entry.id} ·{" "}
									{new Date(entry.created_at).toLocaleString()}
								</Button>
							))}
						</Stack>
					)}
					{panel === "settings" && (
						<WheelSettingsPanel
							onChanged={async () => {
								await refresh();
								setRevision((value) => value + 1);
							}}
						/>
					)}
				</ScrollArea>
			</Paper>
		</div>
	);
}
