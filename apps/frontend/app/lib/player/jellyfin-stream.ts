import { z } from "zod";

const trackIndex = z.number().int().min(0).max(9999);
const track = z.object({
	index: trackIndex,
	label: z.string().min(1).max(128),
	language: z.string().regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/),
});

export const jellyfinStreamSchema = z.object({
	id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
	streamId: z.string().length(32).regex(/^[A-Za-z0-9_-]{32}$/),
	type: z.enum(["mp4", "hls"]),
	subtitles: z.array(track).max(16).default([]),
	audioTracks: z.array(track).max(16).default([]),
	selectedAudioIndex: trackIndex.nullable().default(null),
}).refine((stream) =>
	new Set(stream.audioTracks.map((item) => item.index)).size === stream.audioTracks.length &&
	(stream.selectedAudioIndex === null || stream.audioTracks.some((item) => item.index === stream.selectedAudioIndex)),
);

export type JellyfinStream = z.infer<typeof jellyfinStreamSchema>;

export function jellyfinStreamSource(stream: JellyfinStream) {
	const base = `/api/player/jellyfin/stream/${stream.streamId}`;
	return {
		...stream,
		src: `${base}/media.${stream.type === "mp4" ? "mp4" : "m3u8"}`,
		subtitles: stream.subtitles.map((item) => ({
			...item,
			src: `${base}/subtitle-${item.index}.vtt`,
		})),
	};
}

export type JellyfinSource = ReturnType<typeof jellyfinStreamSource>;

export function parseJellyfinSource(value: unknown): JellyfinSource {
	// Construct playback addresses from the validated grant, never from returned URL strings.
	return jellyfinStreamSource(jellyfinStreamSchema.parse(value));
}

export const jellyfinAudioInput = z.object({ index: trackIndex }).strict();

export function stopAfterPageHide(event: { persisted: boolean }, flush: () => Promise<void>, stop: () => Promise<void>) {
	if (event.persisted) return Promise.resolve();
	return flush().then(stop).catch(() => undefined);
}

export function matchesAudioSwitch(previous: { id: string; streamId: string }, next: JellyfinSource, index: number) {
	return next.id === previous.id && next.streamId !== previous.streamId && next.type === "hls" && next.selectedAudioIndex === index;
}

export function jellyfinMediaContentType(path: string) {
	if (path === "media.mp4") return /^video\/mp4(?:;|$)/i;
	if (path === "media.m3u8") return /^application\/(?:vnd\.apple\.mpegurl|x-mpegurl)(?:;|$)/i;
	if (/^segment-(?:0|[1-9]\d{0,8})\.ts$/.test(path)) return /^video\/mp2t(?:;|$)/i;
	if (/^subtitle-(?:0|[1-9]\d{0,3})\.vtt$/.test(path)) return /^text\/vtt(?:;|$)/i;
	return null;
}
