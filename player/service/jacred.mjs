import { createSelectionStore, publicMagnet, TorznabError } from "./torznab.mjs";

const endpoint = "https://jac-red.ru/api/v2.0/indexers/all/results";
const maxBytes = 2 * 1024 * 1024;

function safeNumber(value) {
	if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
	const number = Number(value);
	return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function createJacred({ timeoutMs = 12000, fetchImpl = fetch } = {}) {
	const selections = createSelectionStore();
	async function search({ mode = "search", query, limit = 50, offset = 0, ...filters }, scope) {
		if (mode !== "search") throw new TorznabError("unsupported_search");
		if (typeof query !== "string" || !query.trim() || query.length > 256 || !Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0 || offset > 10000 || Object.keys(filters).length) throw new TorznabError("invalid_query");
		const url = new URL(endpoint);
		url.searchParams.set("query", query.trim());
		let response;
		try { response = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } }); }
		catch { throw new TorznabError("unavailable"); }
		if (!response.ok || !response.body) {
			await response.body?.cancel().catch(() => undefined);
			throw new TorznabError("upstream_error");
		}
		let size = 0;
		const chunks = [];
		try {
			for await (const chunk of response.body) {
				size += chunk.length;
				if (size > maxBytes) throw new TorznabError("response_too_large");
				chunks.push(chunk);
			}
		} catch (error) {
			if (error instanceof TorznabError) throw error;
			throw new TorznabError("unavailable");
		}
		let document;
		try { document = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
		catch { throw new TorznabError("invalid_response"); }
		if (!Array.isArray(document?.Results)) throw new TorznabError("invalid_response");
		const results = [];
		for (const item of document.Results) {
			if (typeof item?.Title !== "string" || !item.Title.trim() || /(?:magnet:\?|https?:\/\/)/i.test(item.Title)) continue;
			const rawMagnet = item.MagnetUri ?? item.Magnet;
			if (typeof rawMagnet !== "string" || rawMagnet.length > 8192) continue;
			let magnet;
			try { magnet = publicMagnet(rawMagnet); } catch { continue; }
			if (offset > 0) { offset--; continue; }
			const info = item.info && typeof item.info === "object" ? item.info : {};
			const values = value => (Array.isArray(value) ? value : value == null ? [] : [value])
				.filter(part => typeof part === "string" || typeof part === "number")
				.map(part => String(part).trim().slice(0, 100)).filter(Boolean).slice(0, 50);
			results.push({
				id: selections.put(scope, magnet),
				title: item.Title.slice(0, 512),
				size: safeNumber(item.Size),
				seeders: safeNumber(item.Seeders),
				peers: safeNumber(item.Peers),
				tracker: typeof item.Tracker === "string" ? values(item.Tracker.split(",")) : [],
				types: values(info.types), voices: values(info.voices), video: values(info.videotype),
				year: values(info.relased), quality: values(info.quality), season: values(info.seasons),
			});
			if (results.length >= limit) break;
		}
		return results;
	}
	return { search, resolveSelection: selections.resolve };
}
