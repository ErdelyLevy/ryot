import { ActionIcon, Alert, Badge, Button, Group, Menu, Paper, Stack, Text, TextInput, Tooltip } from "@mantine/core";
import { IconArrowsSort, IconCheck, IconFiles } from "@tabler/icons-react";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { PlayerEpisode } from "~/lib/player/episode";
import { localVideoUrl } from "~/lib/player/local-torrserver-url";
import { publicMagnetResultSchema } from "~/lib/player/public-magnet";
import { waitForTorrentFiles } from "~/lib/player/torrent-file-wait";
import { searchBrowserJackett, searchBrowserJacred } from "~/lib/player/jackett-browser";
import type { LocalTorrServerConnection } from "./local-torrserver-setup";
import { readTorrentSourceSettings, TorrentSourceSettings } from "./torrent-source-settings";
import { filterTorrents, TorrentFiltersMenu, type TorrentFilters } from "./torrent-filters";

const resultsSchema = z.object({
	items: z
		.array(
			z.object({
				id: z.string(),
				title: z.string(),
				size: z.number().nullable(),
				seeders: z.number().nullable(),
				peers: z.number().nullable(),
				tracker: z.array(z.string().max(100)).max(50).optional(),
				types: z.array(z.string().max(100)).max(50).optional(),
				voices: z.array(z.string().max(100)).max(50).optional(),
				video: z.array(z.string().max(100)).max(50).optional(),
				year: z.array(z.string().max(100)).max(50).optional(),
				quality: z.array(z.string().max(100)).max(50).optional(),
				season: z.array(z.string().max(100)).max(50).optional(),
			}),
		)
		.max(100),
});

export function TorznabSearch({
	ownerId,
	metadataId,
	title,
	episode,
	connection,
	onPlay,
	resultsTarget,
	onSearchStart,
}: {
	ownerId: string;
	metadataId: string;
	title: string;
	episode: PlayerEpisode;
	connection?: LocalTorrServerConnection | null;
	resultsTarget?: HTMLDivElement | null;
	onSearchStart?: () => void;
	onPlay?: (source: { id: string; streamId: string; src: string; type: "mp4"; kind: "local" }) => void;
}) {
	const [items, setItems] = useState<
		z.infer<typeof resultsSchema>["items"] | null
	>(null);
	const [error, setError] = useState("");
	const [loading, setLoading] = useState(false);
	const [filters, setFilters] = useState<TorrentFilters>({});
	const [order, setOrder] = useState("original");
	const [files, setFiles] = useState<{ id: number; path: string; length: number }[] | null>(null);
	const [pendingHash, setPendingHash] = useState<string | null>(null);
	const [fileLoading, setFileLoading] = useState(false);
	const [waitingMetadata, setWaitingMetadata] = useState(false);
	const [fileError, setFileError] = useState("");
	const [selection, setSelection] = useState<string | null>(null);
	const generation = useRef(0);
	const currentWork = useRef<AbortController | null>(null);
	const localResults = useRef(new Map<string, string>());
	const [showSettings, setShowSettings] = useState(false);
	const episodeKey = JSON.stringify(episode);
	useEffect(() => {
		generation.current++;
		localResults.current.clear();
		setSelection(null); setFiles(null); setPendingHash(null); setFileError(""); setFileLoading(false); setWaitingMetadata(false); setItems(null); setError(""); setLoading(false);
		return () => { generation.current++; currentWork.current?.abort(); };
	}, [connection, ownerId, metadataId, episodeKey]);
	function beginWork() {
		generation.current++;
		currentWork.current?.abort();
		currentWork.current = new AbortController();
		return { current: generation.current, signal: currentWork.current.signal };
	}
	function trackedFetch(input: string, init: RequestInit, signal: AbortSignal) {
		return fetch(input, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
	}
	async function localRequest(body: object, signal: AbortSignal) {
		if (!connection || !Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535) throw new Error("Check your TorrServer connection first.");
		const bytes = new TextEncoder().encode(`${connection.username}:${connection.password}`);
		const authorization = `Basic ${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))}`;
		const response = await trackedFetch(`http://127.0.0.1:${connection.port}/torrents`, { method: "POST", credentials: "omit", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", Authorization: authorization }, body: JSON.stringify(body) }, signal);
		if (!response.ok) throw new Error("Could not retrieve data from TorrServer. Check the connection.");
		if (!response.body) throw new Error("Empty response from TorrServer.");
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let text = "", size = 0;
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			size += chunk.value.byteLength;
			if (size > 1_000_000) { await reader.cancel(); throw new Error("TorrServer response is too large."); }
			text += decoder.decode(chunk.value, { stream: true });
		}
		return JSON.parse(text + decoder.decode());
	}
	async function loadFiles(hash: string, signal: AbortSignal) {
		const result = z.object({ hash: z.string().regex(/^[a-f0-9]{40}$/i), file_stats: z.array(z.object({ id: z.number().int().nonnegative(), path: z.string().min(1).max(1024), length: z.number().int().nonnegative() })).max(1000).nullable().optional() }).parse(await localRequest({ action: "get", hash }, signal));
		if (result.hash.toLowerCase() !== hash.toLowerCase()) throw new Error("TorrServer returned a different torrent.");
		if (result.file_stats && new Set(result.file_stats.map((file) => file.id)).size !== result.file_stats.length) throw new Error("TorrServer returned an ambiguous file list.");
		return result.file_stats ?? null;
	}
	async function waitForFiles(hash: string, current: number, signal: AbortSignal) {
		setWaitingMetadata(true);
		setFileLoading(false);
		try {
			const result = await waitForTorrentFiles(signal => loadFiles(hash, signal), signal);
			if (generation.current === current) setFiles(result);
		} finally {
			if (generation.current === current) setWaitingMetadata(false);
		}
	}
	async function selectRelease(selectionId: string) {
		const { current, signal } = beginWork();
		setFileLoading(true); setWaitingMetadata(false); setFileError(""); setFiles(null); setPendingHash(null); setSelection(null);
		try {
			if (!connection) throw new Error("Check your TorrServer connection first.");
			const localMagnet = localResults.current.get(selectionId);
			if (localMagnet) {
				const registration = await trackedFetch("/api/player/torznab/register", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", "X-Ryot-Player-Owner": ownerId }, body: JSON.stringify({ magnet: localMagnet, metadataId, episode }) }, signal);
				if (!registration.ok) throw new Error("This torrent is not supported.");
				selectionId = z.object({ id: z.string().regex(/^b_[A-Za-z0-9_-]+$/) }).parse(await registration.json()).id;
			}
			const response = await trackedFetch("/api/player/torznab/resolve", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", "X-Ryot-Player-Owner": ownerId }, body: JSON.stringify({ selectionId, metadataId, episode }) }, signal);
			if (!response.ok) throw new Error("This torrent is unavailable. Select another torrent or search again.");
			const { magnet, hash } = publicMagnetResultSchema.parse(await response.json());
			if (generation.current !== current) return;
			const added = z.object({ hash: z.string().regex(/^[a-f0-9]{40}$/i) }).parse(await localRequest({ action: "add", link: magnet }, signal));
			if (added.hash.toLowerCase() !== hash) throw new Error("TorrServer returned a different torrent.");
			if (generation.current !== current) return;
			setSelection(selectionId); setPendingHash(added.hash); await waitForFiles(added.hash, current, signal);
		} catch (reason) { if (generation.current === current) setFileError(reason instanceof Error && !(reason instanceof z.ZodError) ? reason.message : "Could not retrieve torrent files."); }
		finally { if (generation.current === current) setFileLoading(false); }
	}
	async function playFile(file: { id: number; path: string }) {
		if (!selection || !pendingHash || !connection || !onPlay || !/\.mp4$/i.test(file.path)) return;
		const { current, signal } = beginWork();
		setFileLoading(true); setFileError("");
		try {
			const src = localVideoUrl(connection.port, pendingHash, file.id);
			const response = await trackedFetch("/api/player/torznab/source", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", "X-Ryot-Player-Owner": ownerId }, body: JSON.stringify({ selectionId: selection, metadataId, episode, fileId: file.id }) }, signal);
			if (!response.ok) throw new Error("The source has expired. Search again and select a file.");
			const source = z.object({ sourceId: z.string().regex(/^[A-Za-z0-9:_-]{1,128}$/), streamId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).parse(await response.json());
			if (generation.current === current) onPlay({ id: source.sourceId, streamId: source.streamId, src, type: "mp4", kind: "local" });
		} catch { if (generation.current === current) setFileError("The result has expired or is unavailable. Search again and select a file."); }
		finally { if (generation.current === current) setFileLoading(false); }
	}
	async function retryFiles() {
		if (!pendingHash) return;
		const { current, signal } = beginWork();
		setFileError("");
		try { await waitForFiles(pendingHash, current, signal); } catch { if (generation.current === current) setFileError("Could not retrieve the files. Check your TorrServer connection or select the torrent again."); }
	}
	async function search() {
		onSearchStart?.();
		setFilters({});
		const { current, signal } = beginWork();
		setSelection(null); setFiles(null); setPendingHash(null); setFileError(""); setFileLoading(false); setWaitingMetadata(false);
		setLoading(true);
		setError("");
		setItems(null);
		localResults.current.clear();
		try {
			const settings = readTorrentSourceSettings(ownerId);
			let releases;
			try {
				releases = settings.type === "jackett" ? await searchBrowserJackett(settings, title, signal) : await searchBrowserJacred(title, signal);
			} catch (reason) {
				if (settings.type !== "jacred" || signal.aborted) throw reason;
				const response = await trackedFetch("/api/player/torznab", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", "X-Ryot-Player-Owner": ownerId }, body: JSON.stringify({ metadataId, episode, source: "jacred" }) }, signal);
				if (!response.ok) throw new Error("JacRed is unavailable. Try again later or use your own Jackett instance.");
				const parsed = resultsSchema.safeParse(await response.json());
				if (!parsed.success) throw new Error("Could not read the JacRed results.");
				if (generation.current === current) setItems(parsed.data.items);
				return;
			}
			if (generation.current !== current) return;
			const found = releases.map((release) => {
				const id = crypto.randomUUID();
				localResults.current.set(id, release.magnet);
				const fields = "filterFields" in release && typeof release.filterFields === "object" && release.filterFields !== null ? release.filterFields : {};
				return { id, title: release.title, size: release.size, seeders: release.seeders, peers: release.peers, ...fields };
			});
			if (generation.current === current) setItems(found);
		} catch (reason) {
			if (generation.current === current) setError(reason instanceof Error ? reason.message : "Search failed.");
		} finally {
			if (generation.current === current) setLoading(false);
		}
	}
	const available = items?.filter((item) => item.seeders !== 0);
	const filtered = available && filterTorrents(available, filters);
	if (filtered && (order === "seeders" || order === "size")) {
		filtered.sort((a, b) => {
			const left = a[order];
			const right = b[order];
			if (left === null) return right === null ? 0 : 1;
			if (right === null) return -1;
			return right - left;
		});
	}
	const results = (<Stack gap="xs"><Text fw={600}>Search results</Text>			{error ? <Alert color="orange">{error}</Alert> : null}
			{items && items.length > 0 ? (
				<>
					<Group align="end" gap="xs" wrap="nowrap">
						<Menu position="bottom-start" zIndex={400}>
							<Menu.Target><ActionIcon variant="default" size="input-sm" aria-label="Sort by"><IconArrowsSort size={18} /></ActionIcon></Menu.Target>
							<Menu.Dropdown>
								<Menu.Label>Sort by</Menu.Label>
								{[{ value: "original", label: "Original order" }, { value: "seeders", label: "Most seeders" }, { value: "size", label: "Largest size" }].map((option) => (
									<Menu.Item key={option.value} onClick={() => setOrder(option.value)} rightSection={order === option.value ? <IconCheck size={16} /> : null}>{option.label}</Menu.Item>
								))}
							</Menu.Dropdown>
						</Menu>
						<TextInput label="Filter by title" placeholder="Search titles" value={filters.include ?? ""} onChange={(event) => setFilters({ ...filters, include: event.currentTarget.value })} style={{ flex: 1 }} />
						<TorrentFiltersMenu items={available ?? []} value={filters} onChange={setFilters} />
					</Group>
				</>
			) : null}
			<Stack gap="xs" style={{ maxHeight: "calc(70vh - 100px)", overflowY: "auto", paddingRight: 10 }}>
			{items?.length === 0 ? <Text size="sm">No results found.</Text> : null}
			{items && items.length > 0 && available?.length === 0 ? <Text size="sm">No results with seeders found.</Text> : null}
			{available && available.length > 0 && filtered?.length === 0 ? (
				<Text size="sm">No matching results.</Text>
			) : null}
			{filtered?.map((item) => (
				<Paper key={item.id} withBorder p="sm" radius="sm">
					<Group justify="space-between" wrap="nowrap" align="start">
						<Stack gap="xs" style={{ minWidth: 0 }}>
							<Text size="sm" fw={600} style={{ overflowWrap: "anywhere" }}>{item.title}</Text>
							<Group gap="xs">{item.size !== null ? <Badge variant="light" color="blue">{(item.size / 1024 ** 3).toFixed(2)} GiB</Badge> : null}{item.seeders !== null ? <Badge variant="light" color="green">&uarr; {item.seeders}</Badge> : null}{item.peers !== null ? <Badge variant="light" color="red">&darr; {item.peers}</Badge> : null}</Group>
						</Stack>
						<Tooltip label={connection ? "Show files" : "Connect TorrServer to show files"}><span><ActionIcon aria-label="Show files" variant="default" disabled={!connection || fileLoading} onClick={() => selectRelease(item.id)}><IconFiles size={18} /></ActionIcon></span></Tooltip>
					</Group>
				</Paper>
			))}
			{fileError ? <Alert color="orange">{fileError}</Alert> : null}
			{pendingHash && !files ? (
				<Stack gap={0} role="status">
					{waitingMetadata ? (
						<Text size="sm">TorrServer is looking for peers and files. This may take up to 45 seconds. You can select another torrent.</Text>
					) : (
						<>
							<Text size="sm">The file list is not yet available. Try again or select another torrent.</Text>
							<Button size="xs" variant="subtle" disabled={fileLoading} onClick={retryFiles}>Retry</Button>
						</>
					)}
				</Stack>
			) : null}
			{files ? <Stack gap={0}><Text size="sm" fw={600}>Torrent files</Text>{files.length === 0 ? <Text size="sm">No files found.</Text> : files.map(file => <Stack key={file.id} gap={0}><Text size="sm">{file.path} · {(file.length / 1024 ** 3).toFixed(2)} GiB</Text>{/\.mp4$/i.test(file.path) ? <Button size="xs" variant="subtle" disabled={!onPlay || fileLoading} onClick={() => playFile(file)}>Watch</Button> : <Text size="xs">Only MP4 files are currently supported.</Text>}</Stack>)}</Stack> : null}</Stack></Stack>);
	return (
		<Stack gap="xs">
			<Text fw={600}>Torrent search</Text>
			<Button variant="subtle" size="xs" onClick={() => setShowSettings((value) => !value)}>Search source settings</Button>
			{showSettings ? <TorrentSourceSettings ownerId={ownerId} onChange={() => { beginWork(); localResults.current.clear(); setItems(null); setFiles(null); setSelection(null); setPendingHash(null); setError(""); setFileError(""); setLoading(false); setFileLoading(false); setWaitingMetadata(false); }} /> : null}
			<Text size="sm" c="dimmed">
				Search for {title} using your selected source.
			</Text>
			<Text size="xs" c="dimmed">
				Public trackers and peers may see your IP address. Player sends only
				public torrent data, so private torrents may fail to find peers.
				Playback depends on the file's codecs.
			</Text>
			<Button variant="default" onClick={search} loading={loading}>
				Search torrents
			</Button>
			{!connection && items?.length ? <Text size="xs" c="dimmed">Connect TorrServer on this device to view torrent files.</Text> : null}
			{resultsTarget ? createPortal(results, resultsTarget) : !onSearchStart ? results : null}
		</Stack>
	);
}
