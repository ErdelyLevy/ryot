import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";

const mimeTypes: Record<string, string> = {
	mp4: "video/mp4",
	m3u8: "application/vnd.apple.mpegurl",
	ts: "video/mp2t",
};

/** Explicitly configured, private test media. Production adapters use a separate service. */
export function getPlayerFixture(metadataId: string) {
	if (!process.env.RYOT_PLAYER_FIXTURE_DIR || !/^[\w-]+$/.test(metadataId))
		return null;
	const allowed = process.env.RYOT_PLAYER_FIXTURE_METADATA_IDS?.split(",").map(
		(id) => id.trim(),
	);
	if (allowed && !allowed.includes(metadataId)) return null;
	const type = process.env.RYOT_PLAYER_FIXTURE_FORMAT === "hls" ? "hls" : "mp4";
	return {
		type,
		id: process.env.RYOT_PLAYER_FIXTURE_ID || "local-fixture",
		src: `/api/player-fixture/${metadataId}/media.${type === "hls" ? "m3u8" : "mp4"}`,
	} as const;
}

function byteRange(header: string, size: number) {
	const [, first, last] = /^bytes=(\d*)-(\d*)$/i.exec(header) ?? [];
	if (!first && !last) return null;
	const end = !first || !last ? size - 1 : Math.min(Number(last), size - 1);
	const start = first ? Number(first) : Math.max(0, size - Number(last));
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end)
		return null;
	return { start, end };
}

export async function servePlayerFixture(
	request: Request,
	filename: string | undefined,
) {
	const directory = process.env.RYOT_PLAYER_FIXTURE_DIR;
	if (
		!directory ||
		!filename ||
		!/^(?:media\.(?:mp4|m3u8)|segment-\d{3,5}\.ts)$/.test(filename)
	)
		return new Response(null, { status: 404 });

	const path = await (async () => {
		try {
			const root = await realpath(resolve(directory));
			const file = await realpath(resolve(root, filename));
			const local = relative(root, file);
			return local &&
				!isAbsolute(local) &&
				!local.startsWith(`..${sep}`) &&
				local !== ".."
				? file
				: null;
		} catch {
			return null;
		}
	})();
	if (!path) return new Response(null, { status: 404 });
	const handle = await open(path, "r").catch(() => null);
	if (!handle) return new Response(null, { status: 404 });
	let streaming = false;
	try {
		const info = await handle.stat();
		if (!info.isFile() || !info.size)
			return new Response(null, { status: 404 });
		const extension = filename.split(".").at(-1) || "";
		if (extension === "m3u8") {
			// The fixture only accepts a small VOD playlist of its own TS files.
			// This also constrains native HLS browsers that skip the Shaka filter.
			if (info.size > 64 * 1024) return new Response(null, { status: 404 });
			const manifest = await handle.readFile("utf8");
			const safe = manifest
				.split(/\r?\n/)
				.every(
					(line) =>
						!line ||
						/^segment-\d{3,5}\.ts$/.test(line) ||
						/^#(?:EXTM3U|EXT-X-ENDLIST|EXT-X-VERSION:\d+|EXT-X-TARGETDURATION:\d+|EXT-X-MEDIA-SEQUENCE:\d+|EXTINF:\d+(?:\.\d+)?,)$/.test(
							line,
						),
				);
			if (!safe || !manifest.startsWith("#EXTM3U"))
				return new Response(null, { status: 404 });
		}
		const headers = new Headers({
			"Accept-Ranges": "bytes",
			"Cache-Control": "private, no-store",
			"Content-Type": mimeTypes[extension],
			"X-Content-Type-Options": "nosniff",
		});
		const requested = request.headers.get("range");
		const range = requested ? byteRange(requested, info.size) : null;
		if (requested && !range) {
			headers.set("Content-Range", `bytes */${info.size}`);
			return new Response(null, { status: 416, headers });
		}
		if (range)
			headers.set(
				"Content-Range",
				`bytes ${range.start}-${range.end}/${info.size}`,
			);
		headers.set(
			"Content-Length",
			String(range ? range.end - range.start + 1 : info.size),
		);
		const status = range ? 206 : 200;
		if (request.method === "HEAD")
			return new Response(null, { status, headers });
		const stream = handle.createReadStream(range ?? { start: 0 });
		streaming = true;
		return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
			status,
			headers,
		});
	} finally {
		if (!streaming) await handle.close();
	}
}
