/** Load the fallback HLS engine only when the browser needs it. */
export async function attachHls(media: HTMLVideoElement, src: string) {
	const { default: shaka } = await import("shaka-player");
	shaka.polyfill.installAll();
	if (!shaka.Player.isBrowserSupported())
		throw new Error("HLS playback is unavailable in this browser.");
	const player = new shaka.Player();
	try {
		await player.attach(media);
		const streamPath = new URL(".", new URL(src, location.href)).pathname;
		const jellyfin = streamPath.startsWith("/api/player/jellyfin/stream/");
		player.getNetworkingEngine()?.registerRequestFilter((_type, request) => {
			for (const uri of request.uris) {
				const url = new URL(uri, location.href);
				if (
					url.origin !== location.origin ||
					!url.pathname.startsWith(streamPath) ||
					(jellyfin && (url.search || url.hash ||
						!/^(?:media\.m3u8|segment-(?:0|[1-9]\d{0,8})\.ts)$/.test(url.pathname.slice(streamPath.length))))
				)
					throw new Error(
						"The stream references a resource outside its playback route.",
					);
			}
		});
		await player.load(src);
		return async () => {
			await player.destroy();
		};
	} catch (error) {
		await player.destroy();
		throw error;
	}
}
