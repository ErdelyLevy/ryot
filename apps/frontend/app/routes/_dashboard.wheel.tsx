import {
	ActionIcon,
	Alert,
	Button,
	Checkbox,
	Group,
	Menu,
	Paper,
	ScrollArea,
	Select,
	Stack,
	TextInput,
	Title,
} from "@mantine/core";
import {
	IconChevronLeft,
	IconDotsVertical,
	IconRefresh,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type HistoryEntry,
	type WheelItem,
	type WheelPreset,
	type WheelSettings,
	wheelApi,
} from "~/components/routes/wheel/api";
import { WheelCanvas } from "~/components/routes/wheel/wheel-canvas";
import {
	getWheelChances,
	getWheelItemKey,
	getWheelListKey,
	getWheelSectorWeights,
} from "~/components/routes/wheel/wheel-geometry";
import { WheelListRow } from "~/components/routes/wheel/wheel-list-row";
import { WheelResult } from "~/components/routes/wheel/wheel-result";
import { WheelSettingsPanel } from "~/components/routes/wheel/wheel-settings";
import classes from "~/styles/wheel.module.css";

type Panel = "result" | "list" | "history" | "settings";
type PanelEntry = { panel: Panel; result: WheelItem | null };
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
	const [settings, setSettings] = useState<WheelSettings>({
		spin_duration: 20,
		spin_speed: 1,
		sound_muted: false,
	});
	const [panelState, setPanelState] = useState<{
		current: PanelEntry;
		previous: PanelEntry[];
	}>({
		current: { panel: "list", result: null },
		previous: [],
	});
	const { panel, result } = panelState.current;
	const [search, setSearch] = useState("");
	const [onlyOnWheel, setOnlyOnWheel] = useState(true);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [rotation, setRotation] = useState(0);
	const [revision, setRevision] = useState(0);
	const frame = useRef(0);
	const rotationRef = useRef(0);
	const generation = useRef(0);
	const pendingSnapshot = useRef<string | null>(null);
	const sound = useRef<HTMLAudioElement | null>(null);
	const chances = useMemo(() => getWheelChances(items), [items]);
	const wheelListKeys = useMemo(
		() => new Set(items.map(getWheelListKey)),
		[items],
	);
	const listItems = useMemo(() => {
		if (!historyId) return list;
		const unique = new Map<string, WheelItem>();
		for (const item of items) {
			const key = getWheelListKey(item);
			if (!unique.has(key)) unique.set(key, item);
		}
		return [...unique.values()];
	}, [historyId, items, list]);

	function navigatePanel(next: Panel, nextResult?: WheelItem | null) {
		setPanelState((state) => {
			const target = {
				panel: next,
				result: nextResult === undefined ? state.current.result : nextResult,
			};
			if (
				target.panel === state.current.panel &&
				target.result === state.current.result
			)
				return state;
			return { current: target, previous: [...state.previous, state.current] };
		});
	}

	function goBack() {
		setPanelState((state) => {
			const previous = state.previous.at(-1);
			return previous
				? { current: previous, previous: state.previous.slice(0, -1) }
				: state;
		});
	}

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
		setList([]);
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
			const weights = getWheelSectorWeights(items);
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
			navigatePanel("result", winner.winner);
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
		setBusy(true);
		try {
			const { row } = await wheelApi.historyEntry(id);
			if (snapshot) await wheelApi.abort(snapshot);
			pendingSnapshot.current = null;
			setSnapshot(null);
			setHistoryId(id);
			setItems(row.wheel_items);
			navigatePanel("result", row.winner);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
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
									onClick={() => navigatePanel(key)}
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
							onRoll={preset ? spin : undefined}
							disabled={busy || !items.length || (!snapshot && !historyId)}
							onSelect={(item) => {
								navigatePanel("result", item);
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
					<ActionIcon
						aria-label="Go back"
						variant="subtle"
						disabled={!panelState.previous.length}
						onClick={goBack}
					>
						<IconChevronLeft size={18} />
					</ActionIcon>
					<Title order={4}>{labels[panel]}</Title>
				</Group>
				<ScrollArea className={classes.panelBody} px="md" pb="md" type="auto">
					{panel === "result" && <WheelResult item={result} />}
					{panel === "list" && (
						<Stack>
							<Group wrap="nowrap" align="center">
								<TextInput
									placeholder="Search"
									aria-label="Search list"
									style={{ flex: 1 }}
									value={search}
									onChange={(e) => setSearch(e.currentTarget.value)}
								/>
								<Checkbox
									label="On wheel"
									checked={onlyOnWheel}
									onChange={(event) =>
										setOnlyOnWheel(event.currentTarget.checked)
									}
								/>
							</Group>
							{listItems
								.filter(
									(item) =>
										(!onlyOnWheel ||
											wheelListKeys.has(getWheelListKey(item))) &&
										item.title.toLowerCase().includes(search.toLowerCase()),
								)
								.map((item, index) => (
									<WheelListRow
										key={`${item.id}-${index}`}
										item={item}
										title={item.title}
										chance={
											items.length
												? (chances.get(getWheelItemKey(item)) ?? 0)
												: null
										}
										onClick={() => {
											navigatePanel("result", item);
										}}
									/>
								))}
						</Stack>
					)}
					{panel === "history" && (
						<Stack>
							{history.map((entry) => (
								<WheelListRow
									key={entry.id}
									item={entry.winner}
									title={entry.winner?.title || entry.preset_name || "Untitled"}
									chance={
										entry.winner &&
										Array.isArray(entry.wheel_items) &&
										entry.wheel_items.length
											? (getWheelChances(entry.wheel_items).get(
													getWheelItemKey(entry.winner),
												) ?? 0)
											: null
									}
									meta={[
										new Date(entry.created_at).toLocaleString(),
										entry.preset_name,
									]
										.filter(Boolean)
										.join(" · ")}
									disabled={busy}
									onClick={() => void openHistory(entry.id)}
								/>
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
