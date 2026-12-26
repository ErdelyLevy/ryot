import { parseJellyfinSource } from "./jellyfin-stream";

export async function selectJellyfinAudio(ownerId: string, streamId: string, index: number) {
	const response = await fetch(`/api/player/jellyfin/stream/${encodeURIComponent(streamId)}/audio`, {
		method: "POST",
		cache: "no-store",
		headers: { "Content-Type": "application/json", "X-Ryot-Player-Owner": ownerId },
		body: JSON.stringify({ index }),
		signal: AbortSignal.timeout(20_000),
	});
	if (!response.ok) throw new Error("Could not select the audio track. Check your Jellyfin connection.");
	return parseJellyfinSource(await response.json());
}

export async function stopJellyfinAudio(ownerId: string, streamId: string) {
	await fetch(`/api/player/jellyfin/stream/${encodeURIComponent(streamId)}/stop`, {
		method: "POST",
		cache: "no-store",
		headers: { "Content-Type": "application/json", "X-Ryot-Player-Owner": ownerId },
		body: "{}",
		keepalive: true,
	}).catch(() => undefined);
}
