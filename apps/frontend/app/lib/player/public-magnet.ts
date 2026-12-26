import { z } from "zod";

const trackerParameters = new Set(
	[
		"udp://tracker.opentrackr.org:1337/announce",
		"udp://open.demonii.com:1337/announce",
		"udp://open.stealth.si:80/announce",
		"udp://tracker.torrent.eu.org:451/announce",
	].map((tracker) => `tr=${encodeURIComponent(tracker)}`),
);

export const publicMagnetResultSchema = z
	.object({ magnet: z.string().max(512) })
	.transform(({ magnet }, ctx) => {
		const [identifier = "", ...trackers] = magnet.split("&");
		const match = /^magnet:\?xt=urn:btih:([a-f0-9]{40})$/i.exec(identifier);
		const hash = match?.[1];
		if (
			!hash ||
			match?.[0] !== identifier ||
			new Set(trackers).size !== trackers.length ||
			trackers.some((tracker) => !trackerParameters.has(tracker))
		) {
			ctx.addIssue({ code: "custom", message: "Invalid magnet link." });
			return z.NEVER;
		}
		return { magnet, hash: hash.toLowerCase() };
	});
