import {
	Alert,
	Badge,
	Button,
	Group,
	Modal,
	NumberInput,
	Select,
	SimpleGrid,
	Stack,
	Text,
} from "@mantine/core";
import { MediaLot } from "@ryot/generated/graphql/backend/graphql";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePlayerProgress } from "~/lib/hooks/use-player-progress";
import { type PlayerEpisode, playerEpisodeKey } from "~/lib/player/episode";
import { attachHls } from "~/lib/player/hls";
import { selectJellyfinAudio, stopJellyfinAudio } from "~/lib/player/jellyfin-audio";
import { type JellyfinSource, matchesAudioSwitch, stopAfterPageHide } from "~/lib/player/jellyfin-stream";
import { JellyfinSources } from "./jellyfin-sources";
import {
	LocalTorrServerSetup,
	type LocalTorrServerConnection,
} from "./local-torrserver-setup";
import { TorznabSearch } from "./torznab-search";
import type { MetadataDetails, UserMetadataDetails } from "./types";

export type ShowPlayerEpisode = Extract<PlayerEpisode, { kind: "show" }>;

type PlayerSource = {
	src: string;
	id: string;
	type: "mp4" | "hls";
	kind?: "local";
	streamId?: string;
	audioTracks?: JellyfinSource["audioTracks"];
	selectedAudioIndex?: number | null;
	subtitles?: Array<{
		index: number;
		language: string;
		label: string;
		src: string;
	}>;
};

type AudioTransition = {
	streamId: string;
	position: number;
	duration: number;
};

type ShowEpisodeOption = {
	value: string;
	label: string;
	episode: ShowPlayerEpisode;
};

function showEpisodes(metadata: MetadataDetails) {
	return (metadata.showSpecifics?.seasons ?? []).map((season) => ({
		group: season.name,
		items: season.episodes.map((item): ShowEpisodeOption => {
			const episode: ShowPlayerEpisode = {
				kind: "show",
				season: season.seasonNumber,
				episode: item.episodeNumber,
			};
			return {
				value: playerEpisodeKey(episode),
				label: `S${episode.season}E${episode.episode} · ${item.name}`,
				episode,
			};
		}),
	}));
}

function validAnimeEpisode(
	value: string | number,
	episodeCount?: number | null,
) {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value > 0 &&
		value <= (episodeCount && episodeCount > 0 ? episodeCount : 2_147_483_647)
	);
}

function episodeFor(
	metadata: MetadataDetails,
	details: UserMetadataDetails,
	requested?: ShowPlayerEpisode,
): PlayerEpisode | null {
	const recent = details.inProgress;
	switch (metadata.lot) {
		case MediaLot.Movie:
			return { kind: "movie" };
		case MediaLot.Show: {
			const available = showEpisodes(metadata).flatMap(({ items }) => items);
			if (requested) {
				return (
					available.find(
						(option) => option.value === playerEpisodeKey(requested),
					)?.episode ?? null
				);
			}
			const watch = recent?.showExtraInformation;
			const next = details.nextEntry;
			return (
				available.find(
					({ episode }) =>
						episode.season === watch?.season &&
						episode.episode === watch?.episode,
				)?.episode ??
				available.find(
					({ episode }) =>
						episode.season === next?.season &&
						episode.episode === next?.episode,
				)?.episode ??
				available.find(({ episode }) => episode.season !== 0)?.episode ??
				available[0]?.episode ??
				null
			);
		}
		case MediaLot.Anime: {
			const count = metadata.animeSpecifics?.episodes;
			const known =
				recent?.animeExtraInformation?.episode ?? details.nextEntry?.episode;
			return {
				kind: "anime",
				episode: known != null && validAnimeEpisode(known, count) ? known : 1,
			};
		}
		default:
			return null;
	}
}

export function RyotPlayerModal(props: {
	ownerId: string;
	metadata: MetadataDetails;
	details: UserMetadataDetails;
	title: string;
	source: PlayerSource | null;
	jellyfinEnabled: boolean;
	initialEpisode?: ShowPlayerEpisode;
	onClose: () => void;
}) {
	const [episode, setEpisode] = useState(() =>
		episodeFor(props.metadata, props.details, props.initialEpisode),
	);
	const [source, setSource] = useState(props.source);
	const [audioTransition, setAudioTransition] = useState<AudioTransition | null>(null);
	const [localConnection, setLocalConnection] =
		useState<LocalTorrServerConnection | null>(null);
	const [resultsOpen, setResultsOpen] = useState(false);
	const [resultsTarget, setResultsTarget] = useState<HTMLDivElement | null>(null);
	const previousOwner = useRef(props.ownerId);
	useEffect(() => {
		if (previousOwner.current === props.ownerId) return;
		previousOwner.current = props.ownerId;
		setLocalConnection(null);
		setSource(null);
		setAudioTransition(null);
		setEpisode(episodeFor(props.metadata, props.details, props.initialEpisode));
	}, [props.ownerId, props.metadata, props.details, props.initialEpisode]);

	if (!episode) {
		return (
			<Modal opened centered title={props.title} onClose={props.onClose}>
				<Alert color="orange">No episodes are available.</Alert>
			</Modal>
		);
	}

	if (!source) {
		return (
			<Modal opened centered size={resultsOpen ? "1100px" : "md"} title={props.title} onClose={props.onClose}>
				<SimpleGrid cols={{ base: 1, md: resultsOpen ? 2 : 1 }} spacing="lg">
				<Stack>
					<EpisodePicker
						key={playerEpisodeKey(episode)}
						metadata={props.metadata}
						episode={episode}
						onChange={setEpisode}
					/>
					{props.jellyfinEnabled ? (
						<JellyfinSources
							key={playerEpisodeKey(episode)}
							ownerId={props.ownerId}
							metadataId={props.metadata.id}
							episode={episode}
							onSelect={setSource}
						/>
					) : null}
					{props.jellyfinEnabled ? (
						<LocalTorrServerSetup onConnect={setLocalConnection} />
					) : null}
					{props.jellyfinEnabled ? (
						<TorznabSearch
							resultsTarget={resultsTarget}
							onSearchStart={() => setResultsOpen(true)}
							key={playerEpisodeKey(episode)}
							connection={localConnection}
							onPlay={setSource}
							episode={episode}
							ownerId={props.ownerId}
							metadataId={props.metadata.id}
							title={props.metadata.title}
						/>
					) : null}
					{props.source ? (
						<Button variant="default" onClick={() => setSource(props.source)}>
							Open test video
						</Button>
					) : null}
				</Stack>
				{resultsOpen ? <div ref={setResultsTarget} /> : null}
				</SimpleGrid>
			</Modal>
		);
	}

	return (
		<PlayerSession
			key={JSON.stringify([playerEpisodeKey(episode), source.id, audioTransition?.streamId])}
			ownerId={props.ownerId}
			metadata={props.metadata}
			title={props.title}
			source={source}
			audioTransition={audioTransition?.streamId === source.streamId ? audioTransition : null}
			localConnection={localConnection}
			episode={episode}
			onEpisodeChange={(next) => {
				setEpisode(next);
				setAudioTransition(null);
				if (source.streamId) setSource(null);
			}}
			onChooseSource={props.jellyfinEnabled ? () => { setSource(null); setAudioTransition(null); } : undefined}
			onRenewSource={setSource}
			onSwitchAudio={(next, transition) => {
				setAudioTransition(transition);
				setSource(next);
			}}
			onClose={props.onClose}
		/>
	);
}

function displayTime(seconds: number) {
	const minutes = Math.floor(seconds / 60);
	const remainder = Math.floor(seconds % 60);
	return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function PlayerSession(props: {
	ownerId: string;
	metadata: MetadataDetails;
	title: string;
	source: PlayerSource;
	audioTransition: AudioTransition | null;
	localConnection: LocalTorrServerConnection | null;
	episode: PlayerEpisode;
	onEpisodeChange: (episode: PlayerEpisode) => void;
	onChooseSource?: () => void;
	onRenewSource: (source: PlayerSource) => void;
	onSwitchAudio: (source: JellyfinSource, transition: AudioTransition) => void;
	onClose: () => void;
}) {
	const { src, type } = props.source;
	const [mediaBinding, setMediaBinding] = useState<{ src: string; node: HTMLVideoElement } | null>(null);
	const media = mediaBinding?.src === src ? mediaBinding.node : null;
	const setMedia = useCallback((node: HTMLVideoElement | null) => {
		setMediaBinding(node ? { src, node } : null);
	}, [src]);
	const [mediaError, setMediaError] = useState<string | null>(null);
	const [readySrc, setReadySrc] = useState<string | null>(null);
	const ready = readySrc === src;
	const [started, setStarted] = useState(false);
	const [leaving, setLeaving] = useState(false);
	const [flushFailed, setFlushFailed] = useState(false);
	const [renewing, setRenewing] = useState(false);
	const [renewalError, setRenewalError] = useState<string | null>(null);
	const [audioError, setAudioError] = useState<string | null>(null);
	const [switchingAudio, setSwitchingAudio] = useState(false);
	const [audioPositionReady, setAudioPositionReady] = useState(!props.audioTransition);
	const mounted = useRef(false);
	const pendingAudioStops = useRef(new Map<string, ReturnType<typeof setTimeout>>());
	const leavingRef = useRef(false);
	const positionBeforeSourceReload = useRef<number | null>(null);
	const progress = usePlayerProgress({
		ownerId: props.ownerId,
		metadataId: props.metadata.id,
		episode: props.episode,
		sourceId: props.source.id,
		streamId: props.source.streamId,
		media,
	});
	useEffect(() => {
		const streamId = props.source.streamId;
		if (props.source.kind === "local" || props.source.type !== "hls" || !streamId) return;
		const stops = pendingAudioStops.current;
		const pending = stops.get(streamId);
		if (pending !== undefined) {
			clearTimeout(pending);
			stops.delete(streamId);
		}
		const pageHide = (event: PageTransitionEvent) => {
			void stopAfterPageHide(event, progress.flush, () => stopJellyfinAudio(props.ownerId, streamId));
		};
		window.addEventListener("pagehide", pageHide);
		return () => {
			window.removeEventListener("pagehide", pageHide);
			// StrictMode immediately reinstalls effects for the same grant. Defer cleanup until that setup has had a chance to cancel it.
			stops.set(streamId, setTimeout(() => {
				stops.delete(streamId);
				void progress.flush().catch(() => undefined).then(() => stopJellyfinAudio(props.ownerId, streamId));
			}, 0));
		};
	}, [props.ownerId, props.source.kind, props.source.type, props.source.streamId, progress.flush]);
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);
	useEffect(() => {
		if (audioPositionReady || !props.audioTransition || !media || !ready || !progress.checkpointReady) return;
		if (!Number.isFinite(media.duration) || Math.abs(media.duration - props.audioTransition.duration) > 1) {
			setAudioError("The stream duration changed. Select the source again to preserve your position.");
			return;
		}
		// Ryot's confirmed position takes precedence over the local position captured before switching.
		const position = progress.status === "completed" ? 0 : progress.resumeSeconds || props.audioTransition.position;
		media.currentTime = Math.min(position, Math.max(0, media.duration - 0.25));
		setAudioPositionReady(true);
	}, [audioPositionReady, media, props.audioTransition, ready, progress.checkpointReady, progress.resumeSeconds, progress.status]);
	const lastStreamId = useRef(props.source.streamId);
	useEffect(() => {
		if (lastStreamId.current === props.source.streamId) return;
		lastStreamId.current = props.source.streamId;
		setRenewing(false);
		setMediaError(null);
		void progress
			.flush()
			.then(() => setFlushFailed(false))
			.catch(() => undefined);
	}, [props.source.streamId, progress.flush]);

	useEffect(() => {
		if (!media) return;
		let cancelled = false;
		let detach: (() => void | Promise<void>) | undefined;
		const restorePosition = () => {
			const position = positionBeforeSourceReload.current;
			if (position === null) return;
			const maximum = Number.isFinite(media.duration)
				? Math.max(0, media.duration - 0.25)
				: position;
			media.currentTime = Math.min(position, maximum);
			positionBeforeSourceReload.current = null;
		};
		media.addEventListener("loadedmetadata", restorePosition);
		if (
			type === "mp4" ||
			media.canPlayType("application/vnd.apple.mpegurl") ||
			media.canPlayType("application/x-mpegURL")
		) {
			media.src = src;
		} else {
			void attachHls(media, src)
				.then((cleanup) => {
					if (cancelled) void Promise.resolve(cleanup()).catch(() => undefined);
					else detach = cleanup;
				})
				.catch(() => {
					if (!cancelled) setMediaError("Could not open the HLS stream.");
				});
		}
		return () => {
			cancelled = true;
			if (Number.isFinite(media.currentTime))
				positionBeforeSourceReload.current = media.currentTime;
			media.removeEventListener("loadedmetadata", restorePosition);
			if (detach) void Promise.resolve(detach()).catch(() => undefined);
			else {
				media.removeAttribute("src");
				media.load();
			}
		};
	}, [media, src, type]);

	const startPlaying = () => {
		if (!media || !audioPositionReady || leavingRef.current) return;
		void media.play().catch(() => {
			setMediaError("Could not play the video. Try again.");
		});
	};
	const stopCurrentAudio = () => {
		if (props.source.type === "hls" && props.source.streamId && props.source.kind !== "local")
			void stopJellyfinAudio(props.ownerId, props.source.streamId);
	};
	const switchAudio = async (value: string | null) => {
		const index = Number(value);
		const streamId = props.source.streamId;
		if (!value || !media || !streamId || leavingRef.current || index === props.source.selectedAudioIndex ||
			!props.source.audioTracks?.some((track) => track.index === index) || !Number.isFinite(media.duration)) return;
		leavingRef.current = true;
		setLeaving(true);
		setSwitchingAudio(true);
		setAudioError(null);
		setFlushFailed(false);
		media.pause();
		try {
			await progress.flush();
		} catch {
			if (mounted.current) {
				setFlushFailed(true);
				setLeaving(false);
				setSwitchingAudio(false);
				leavingRef.current = false;
			}
			return;
		}
		try {
			if (!mounted.current) return;
			const next = await selectJellyfinAudio(props.ownerId, streamId, index);
			if (!matchesAudioSwitch({ id: props.source.id, streamId }, next, index)) {
				if (next.type === "hls" && next.streamId !== streamId)
					void stopJellyfinAudio(props.ownerId, next.streamId);
				throw new Error("Jellyfin returned an invalid audio track.");
			}
			if (!mounted.current) {
				void stopJellyfinAudio(props.ownerId, next.streamId);
				return;
			}
			const transition = { streamId: next.streamId, position: !started && progress.resumeSeconds === 0 ? media.currentTime : 0, duration: media.duration };
			props.onSwitchAudio(next, transition);
			stopCurrentAudio();
		} catch (error) {
			if (mounted.current) setAudioError(error instanceof Error ? error.message : "Could not change the audio track.");
		} finally {
			if (mounted.current) {
				setLeaving(false);
				setSwitchingAudio(false);
				leavingRef.current = false;
			}
		}
	};

	const restartPlayback = async () => {
		if (!media || !audioPositionReady || leavingRef.current) return;
		leavingRef.current = true;
		setLeaving(true);
		media.pause();
		try {
			await progress.flush();
		} catch {
			leavingRef.current = false;
			setLeaving(false);
			setFlushFailed(true);
			return;
		}
		progress.restart();
		leavingRef.current = false;
		setLeaving(false);
		startPlaying();
	};

	const leave = async (after: () => void) => {
		if (leavingRef.current) return;
		leavingRef.current = true;
		setLeaving(true);
		setFlushFailed(false);
		media?.pause();
		try {
			await progress.flush();
		} catch {
			setLeaving(false);
			setFlushFailed(true);
			leavingRef.current = false;
			return;
		}
		stopCurrentAudio();
		after();
	};

	const selectEpisode = (episode: PlayerEpisode) => {
		if (playerEpisodeKey(episode) !== playerEpisodeKey(props.episode))
			void leave(() => props.onEpisodeChange(episode));
	};

	const close = () => void leave(props.onClose);
	const status = {
		idle: null,
		saving: "Saving",
		saved: "Saved in Ryot",
		error: "Save failed",
		completed: "Watched",
	}[progress.status];

	return (
		<Modal
			opened
			centered
			size="xl"
			title={props.title}
			onClose={close}
			closeOnClickOutside={false}
			zIndex={200}
		>
			<Stack>
				{!progress.checkpointReady && !progress.error ? (
					<Text size="xs" c="dimmed" role="status">
						Loading playback position…
					</Text>
				) : null}
				<EpisodePicker
					metadata={props.metadata}
					episode={props.episode}
					disabled={leaving}
					onChange={selectEpisode}
				/>
				{props.onChooseSource ? (
					<Group justify="space-between">
						<Text size="sm" c="dimmed">
							{props.source.kind === "local"
								? "TorrServer on this computer"
								: props.source.streamId ? "Jellyfin" : "Test video"}
						</Text>
						<Button
							size="xs"
							variant="subtle"
							disabled={leaving}
							onClick={() => {
								if (props.onChooseSource) void leave(props.onChooseSource);
							}}
						>
							Choose source
						</Button>
					</Group>
				) : null}
				{/* biome-ignore lint/a11y/useMediaCaption: The local fixture has no external captions. The browser exposes any embedded tracks. */}
				<video
					key={src}
					ref={setMedia}
					controls={
						!leaving && ready && audioPositionReady && progress.checkpointReady &&
						(progress.status !== "completed" || started)
					}
					playsInline
					preload="metadata"
					aria-label={props.title}
					style={{
						width: "100%",
						aspectRatio: "16 / 9",
						background: "#000",
						borderRadius: "var(--mantine-radius-md)",
					}}
					onLoadedMetadata={() => setReadySrc(src)}
					onPlaying={() => {
						if (!audioPositionReady || leavingRef.current) media?.pause();
						else setStarted(true);
					}}
					onError={() => {
						if (media?.error)
							setMediaError(
								props.source.streamId
									? "Could not open the video. Select the source again."
									: "Your browser cannot play this video format.",
							);
					}}
				>
					{props.source.subtitles?.map((track) => (
						<track
							key={track.index}
							kind="subtitles"
							src={track.src}
							srcLang={track.language}
							label={track.label}
						/>
					))}
				</video>
				{(props.source.audioTracks?.length ?? 0) > 1 ? (
					<Select
						label="Audio track"
						description="Jellyfin prepares the selected track while preserving your position."
						placeholder="Original audio"
						value={props.source.selectedAudioIndex == null ? null : String(props.source.selectedAudioIndex)}
						data={props.source.audioTracks?.map((track) => ({ value: String(track.index), label: track.label }))}
						allowDeselect={false}
						disabled={leaving || !ready || !audioPositionReady || !progress.checkpointReady || progress.takeoverRequired || progress.recoveryRequired || progress.uncertainStart || flushFailed}
						onChange={(value) => void switchAudio(value)}
					/>
				) : null}
				{switchingAudio ? <Text size="sm" role="status">Preparing audio track…</Text> : null}
				{audioError ? <Alert color="orange">{audioError}</Alert> : null}
				<Group justify="space-between">
					<Group gap="xs">
						{progress.status === "completed" ? (
							<Button
								size="xs"
								onClick={restartPlayback}
								disabled={
									!ready ||
									!audioPositionReady ||
									!progress.checkpointReady ||
									leaving ||
									progress.takeoverRequired
								}
							>
								Watch again
							</Button>
						) : progress.resumeSeconds > 0 ? (
							<>
								<Button
									size="xs"
									onClick={startPlaying}
									disabled={
										!ready ||
										!audioPositionReady ||
										!progress.checkpointReady ||
										leaving ||
										progress.takeoverRequired
									}
								>
									Resume at {displayTime(progress.resumeSeconds)}
								</Button>
								<Button
									size="xs"
									variant="default"
									disabled={
										!ready ||
										!audioPositionReady ||
										!progress.checkpointReady ||
										leaving ||
										progress.takeoverRequired
									}
									onClick={restartPlayback}
								>
									Start over
								</Button>
							</>
						) : null}
						{leaving ? <Text size="xs">Saving…</Text> : null}
					</Group>
					{status ? (
						<Badge
							color={progress.status === "error" ? "red" : undefined}
							variant="light"
							role="status"
						>
							{status}
						</Badge>
					) : null}
				</Group>
				{mediaError ? <Alert color="red">{mediaError}</Alert> : null}
				{progress.error ? <Alert color="orange">{progress.error}</Alert> : null}
				{progress.outboxWarning ? (
					<Alert color="orange">
						The browser cannot reliably save progress locally. Unsaved progress may be lost when this window closes.
					</Alert>
				) : null}
				{progress.recoveryRequired ? (
					<Alert color="orange" title="Unconfirmed save">
						<Text size="sm">
							{progress.recoverySourceId !== props.source.id
								? "This save belongs to another file. Select the previous source or discard the local event."
								: "Retry saving, or discard the local event and load the position from Ryot."}
						</Text>
						<Group mt="xs">
							{progress.recoverySourceId === props.source.id ? (
								<Button
									size="xs"
									disabled={progress.status === "saving"}
									onClick={() => void progress.readCheckpoint()}
								>
									Retry saving
								</Button>
							) : null}
							<Button
								size="xs"
								variant="default"
								disabled={progress.status === "saving"}
								onClick={() => void progress.discardRecovery()}
							>
								Discard local event
							</Button>
						</Group>
					</Alert>
				) : null}
				{progress.uncertainStart ? (
					<Alert color="orange" title="Playback start not confirmed">
						<Text size="sm">
							Confirm playback start in Ryot to save the time recorded in this window.
						</Text>
						<Group mt="xs">
							<Button
								size="xs"
								disabled={progress.status === "saving"}
								onClick={() => void progress.recoverUnconfirmedStart()}
							>
								Recover playback start
							</Button>
							<Button
								size="xs"
								variant="default"
								disabled={progress.status === "saving"}
								onClick={() => void progress.discardUnconfirmedStart()}
							>
								Discard local time and load position
							</Button>
						</Group>
					</Alert>
				) : null}
				{!progress.recoveryRequired &&
				!progress.uncertainStart &&
				!progress.checkpointReady &&
				progress.error ? (
					<Button
						size="xs"
						variant="default"
						onClick={() => void progress.readCheckpoint()}
					>
						Retry loading position
					</Button>
				) : null}
				{progress.takeoverRequired ? (
					<Alert title="Saving on another device" color="orange">
						<Text size="sm">
							Transfer progress saving to this device?
						</Text>
						<Button
							size="xs"
							mt="xs"
							onClick={() => void progress.takeOver()}
							loading={progress.status === "saving"}
						>
							Continue on this device
						</Button>
					</Alert>
				) : null}
				{flushFailed ? (
					<Alert color="orange" title="Save not confirmed">
						<Text size="sm">
							Retry saving or restore the same source. Unsaved progress may be lost when this window closes.
						</Text>
						{props.source.streamId ? (
							<Button
								variant="subtle"
								size="xs"
								onClick={() => setRenewing(true)}
							>
								Restore source
							</Button>
						) : null}
						{renewing ? (
							<Stack mt="xs">
								{renewalError ? (
									<Alert color="orange">{renewalError}</Alert>
								) : null}
								{props.source.kind === "local" ? (
									<TorznabSearch
										ownerId={props.ownerId}
										metadataId={props.metadata.id}
										title={props.metadata.title}
										episode={props.episode}
										connection={props.localConnection}
										onPlay={(next) => {
											if (next.id !== props.source.id) {
												setRenewalError("Select the same file to preserve your progress.");
												return;
											}
											setRenewalError(null);
											props.onRenewSource(next);
										}}
									/>
								) : <JellyfinSources
									ownerId={props.ownerId}
									metadataId={props.metadata.id}
									episode={props.episode}
									onSelect={(next) => {
										if (next.id !== props.source.id) {
											setRenewalError(
														"Select the same file to preserve your progress.",
											);
											return;
										}
										setRenewalError(null);
										props.onRenewSource(next);
									}}
								/>}
							</Stack>
						) : null}
						<Button variant="subtle" size="xs" onClick={() => { stopCurrentAudio(); props.onClose(); }}>
							Close without confirmation
						</Button>
					</Alert>
				) : null}
			</Stack>
		</Modal>
	);
}

function EpisodePicker(props: {
	metadata: MetadataDetails;
	episode: PlayerEpisode;
	disabled?: boolean;
	onChange: (episode: PlayerEpisode) => void;
}) {
	const options = useMemo(() => showEpisodes(props.metadata), [props.metadata]);
	if (props.episode.kind === "show")
		return (
			<Select
				label="Episode"
				data={options}
				value={playerEpisodeKey(props.episode)}
				allowDeselect={false}
				disabled={props.disabled}
				searchable
				onChange={(value) => {
					const episode = options
						.flatMap(({ items }) => items)
						.find((item) => item.value === value)?.episode;
					if (episode) props.onChange(episode);
				}}
			/>
		);
	if (props.episode.kind === "anime")
		return (
			<AnimeEpisodePicker
				episode={props.episode.episode}
				count={props.metadata.animeSpecifics?.episodes}
				disabled={props.disabled ?? false}
				onEpisodeChange={(episode) =>
					props.onChange({ kind: "anime", episode })
				}
			/>
		);
	return null;
}

function AnimeEpisodePicker(props: {
	episode: number;
	count?: number | null;
	disabled: boolean;
	onEpisodeChange: (episode: number) => void;
}) {
	const [value, setValue] = useState<string | number>(props.episode);
	const valid = validAnimeEpisode(value, props.count);
	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (valid && typeof value === "number") props.onEpisodeChange(value);
	};

	return (
		<form onSubmit={submit}>
			<Group gap="xs" align="end">
				<NumberInput
					label="Episode"
					value={value}
					min={1}
					max={props.count && props.count > 0 ? props.count : undefined}
					allowDecimal={false}
					clampBehavior="none"
					disabled={props.disabled}
					onChange={setValue}
					error={valid ? undefined : "Enter a valid episode number"}
				/>
				<Button
					type="submit"
					variant="default"
					disabled={props.disabled || !valid || value === props.episode}
				>
					Open episode
				</Button>
			</Group>
		</form>
	);
}
