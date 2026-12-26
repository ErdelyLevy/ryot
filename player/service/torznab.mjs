import { randomUUID } from "node:crypto";
import { XMLParser, XMLValidator } from "fast-xml-parser";

const MAX_BYTES = 2 * 1024 * 1024;
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", processEntities: false, isArray: name => ["item", "torznab:attr"].includes(name) });
const publicTrackers = new Set([
	"udp://tracker.opentrackr.org:1337/announce",
	"udp://open.demonii.com:1337/announce",
	"udp://open.stealth.si:80/announce",
	"udp://tracker.torrent.eu.org:451/announce",
]);

export class TorznabError extends Error {
	constructor(code) { super("Torznab request failed"); this.code = code; }
}

export function publicMagnet(link) {
	let parsed;
	try { parsed = new URL(link); } catch { throw new TorznabError("unsupported_selection"); }
	const xt = parsed.searchParams.getAll("xt");
	if (parsed.protocol !== "magnet:" || parsed.host || parsed.pathname || parsed.hash || xt.length !== 1 || !/^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(xt[0])) throw new TorznabError("unsupported_selection");
	let hash = xt[0].slice(9);
	if (hash.length === 32) {
		let bits = 0, accumulator = 0; const bytes = [];
		for (const char of hash.toUpperCase()) {
			accumulator = (accumulator << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
			bits += 5;
			if (bits >= 8) { bits -= 8; bytes.push((accumulator >>> bits) & 255); accumulator &= (1 << bits) - 1; }
		}
		hash = Buffer.from(bytes).toString("hex");
	}
	const trackers = new Set(parsed.searchParams.getAll("tr").filter(tracker => publicTrackers.has(tracker)));
	return `magnet:?xt=urn:btih:${hash.toLowerCase()}${Array.from(trackers, tracker => `&tr=${encodeURIComponent(tracker)}`).join("")}`;
}

export function createSelectionStore({ limit = 1000, ttl = 300000, now = Date.now } = {}) {
	if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(ttl) || ttl < 1 || typeof now !== "function") throw new TorznabError("invalid_config");
	const entries = new Map();
	function validScope(scope) {
		return scope && [scope.owner, scope.metadataId, scope.episodeKey].every(value => typeof value === "string" && /^[A-Za-z0-9_:-]{1,128}$/.test(value));
	}
	return {
		put(scope, link) {
			if (!validScope(scope) || typeof link !== "string" || link.length > 8192 || !/^(?:magnet:\?|https?:\/\/)/i.test(link)) throw new TorznabError("invalid_selection");
			const time = now();
			for (const [id, entry] of entries) if (entry.expires <= time) entries.delete(id);
			while (entries.size >= limit) entries.delete(entries.keys().next().value);
			const id = randomUUID();
			entries.set(id, { owner: scope.owner, metadataId: scope.metadataId, episodeKey: scope.episodeKey, link, expires: time + ttl });
			return id;
		},
		resolve(id, scope) {
			if (!validScope(scope) || typeof id !== "string") throw new TorznabError("selection_unavailable");
			const entry = entries.get(id);
			if (!entry || entry.expires <= now() || entry.owner !== scope.owner || entry.metadataId !== scope.metadataId || entry.episodeKey !== scope.episodeKey) {
				if (entry && entry.expires <= now()) entries.delete(id);
				throw new TorznabError("selection_unavailable");
			}
			return entry.link;
		},
	};
}

// Only instantiate with administrator-controlled configuration. Returned handles
// are scoped to this instance and never reveal credentials or upstream URLs.
export function createTorznab({ url, apiKey, timeoutMs = 12000 }) {
	const base = new URL(url);
	if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash || !apiKey) throw new TorznabError("invalid_config");
	const selections = createSelectionStore();
	async function request(params) {
		const target = new URL(base);
		target.searchParams.set("apikey", apiKey);
		for (const [k, v] of Object.entries(params)) target.searchParams.set(k, String(v));
		let response;
		try { response = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(timeoutMs) }); } catch { throw new TorznabError("unavailable"); }
		if (!response.ok || !response.body) throw new TorznabError("upstream_error");
		let size = 0;
		const chunks = [];
		try {
			for await (const chunk of response.body) {
				size += chunk.length;
				if (size > MAX_BYTES) { await response.body.cancel().catch(() => {}); throw new TorznabError("response_too_large"); }
				chunks.push(chunk);
			}
		} catch (error) { if (error instanceof TorznabError) throw error; throw new TorznabError("unavailable"); }
		const xml = Buffer.concat(chunks).toString("utf8");
		if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(xml) || XMLValidator.validate(xml) !== true) throw new TorznabError("invalid_xml");
		const doc = parser.parse(xml);
		if (doc.error) throw new TorznabError("upstream_error");
		return doc;
	}
	async function capabilities() {
		const doc = await request({ t: "caps" });
		if (!doc.caps?.searching) throw new TorznabError("invalid_caps");
		const modes = {};
		for (const [key, mode] of [["search", "search"], ["tv-search", "tvsearch"], ["movie-search", "movie"]]) {
			const entry = doc.caps.searching[key];
			if (entry?.["@_available"] === "yes") modes[mode] = String(entry["@_supportedParams"] || "").split(",").map(x => x.trim()).filter(Boolean);
		}
		return modes;
	}
	async function search({ mode = "search", query, limit = 50, offset = 0, ...filters }, scope) {
		const modes = await capabilities();
		if (!Object.hasOwn(modes, mode)) throw new TorznabError("unsupported_search");
		if (typeof query !== "string" || !query.trim() || query.length > 256 || !Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0 || offset > 10000) throw new TorznabError("invalid_query");
		const allowed = new Set(modes[mode]);
		const params = { t: mode, q: query.trim(), limit, offset };
		for (const [key, value] of Object.entries(filters)) {
			if (!allowed.has(key) || !["season", "ep", "imdbid", "tmdbid", "tvdbid", "rid", "year"].includes(key) || !/^[a-zA-Z0-9._-]{1,64}$/.test(String(value))) throw new TorznabError("invalid_query");
			params[key] = value;
		}
		const doc = await request(params);
		if (!doc.rss?.channel) throw new TorznabError("invalid_response");
		const items = doc.rss.channel.item || [];
		return items.slice(0, 100).flatMap(item => {
			const magnet = decodeXmlMagnet((item["torznab:attr"] || []).find(attr => attr["@_name"] === "magneturl")?.["@_value"]);
			let link = item.enclosure?.["@_url"] || item.link;
			link = decodeXmlMagnet(link);
			try { publicMagnet(magnet); link = magnet; } catch {}
			if (typeof link !== "string" || !/^(?:magnet:\?|https?:\/\/)/i.test(link) || typeof item.title !== "string" || /(?:magnet:\?|https?:\/\/)/i.test(item.title)) return [];
			const id = scope === undefined ? randomUUID() : selections.put(scope, link);
			const attrs = Object.fromEntries((item["torznab:attr"] || []).map(a => [a["@_name"], a["@_value"]]));
			const number = value => value == null || String(value).trim() === "" ? null : Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
			const hasEstimatedPeers = item.jackettindexer?.["@_id"] === "internetarchive";
			return [{ id, title: String(item.title).slice(0, 512), size: number(item.size ?? attrs.size), seeders: hasEstimatedPeers ? null : number(attrs.seeders), peers: hasEstimatedPeers ? null : number(attrs.peers) }];
		});
	}
	return { capabilities, search, resolveSelection: selections.resolve };
}

function decodeXmlMagnet(link) {
	return typeof link === "string" && /^magnet:\?/i.test(link) ? link.replaceAll("&amp;", "&") : link;
}
