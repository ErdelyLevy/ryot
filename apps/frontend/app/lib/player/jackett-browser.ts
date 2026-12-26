import { publicMagnetResultSchema } from "./public-magnet";

const trackers = new Set([
	"udp://tracker.opentrackr.org:1337/announce",
	"udp://open.demonii.com:1337/announce",
	"udp://open.stealth.si:80/announce",
	"udp://tracker.torrent.eu.org:451/announce",
]);

export function validJackettUrl(value: string) {
	try {
		const url = new URL(value);
		if (url.username || url.password || url.search || url.hash) return false;
		if (url.protocol === "https:") return true;
		if (url.protocol !== "http:") return false;
		const host = url.hostname.toLowerCase();
		if (host === "localhost" || host === "[::1]") return true;
		const parts = host.split(".");
		if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
		const [a, b] = parts.map(Number);
		return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
	} catch { return false; }
}

function magnetForPlayback(value: string) {
	try {
		const url = new URL(value);
		const identifiers = url.searchParams.getAll("xt");
		if (url.protocol !== "magnet:" || url.host || url.pathname || url.hash || identifiers.length !== 1 || !/^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(identifiers[0])) return null;
		let hash = identifiers[0].slice(9);
		if (hash.length === 32) {
			let bits = 0, accumulator = 0;
			const bytes: number[] = [];
			for (const char of hash.toUpperCase()) {
				accumulator = (accumulator << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
				bits += 5;
				if (bits >= 8) { bits -= 8; bytes.push((accumulator >>> bits) & 255); accumulator &= (1 << bits) - 1; }
			}
			hash = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
		}
		const allowed = [...new Set(url.searchParams.getAll("tr").filter((tracker) => trackers.has(tracker)))];
		const magnet = `magnet:?xt=urn:btih:${hash.toLowerCase()}${allowed.map((tracker) => `&tr=${encodeURIComponent(tracker)}`).join("")}`;
		const result = publicMagnetResultSchema.safeParse({ magnet });
		return result.success ? result.data.magnet : null;
	} catch { return null; }
}

function count(value: string | null | undefined) {
	if (!value || !/^\d+$/.test(value)) return null;
	const number = Number(value);
	return Number.isSafeInteger(number) ? number : null;
}

export async function searchBrowserJacred(query: string, signal?: AbortSignal) {
	if (!query.trim() || query.length > 256) throw new Error("Check your search query.");
	const url = new URL("https://jac-red.ru/api/v2.0/indexers/all/results");
	url.searchParams.set("query", query.trim());
	const response = await fetch(url, { method: "GET", credentials: "omit", cache: "no-store", redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) });
	if (!response.ok || !response.body) throw new Error("JacRed is unavailable. Try again later.");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let text = "", bytes = 0;
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) break;
		bytes += chunk.value.byteLength;
		if (bytes > 2_000_000) { await reader.cancel(); throw new Error("JacRed response is too large."); }
		text += decoder.decode(chunk.value, { stream: true });
	}
	const data: unknown = JSON.parse(text + decoder.decode());
	if (!data || typeof data !== "object" || !("Results" in data) || !Array.isArray(data.Results)) throw new Error("Could not read the JacRed response.");
	return data.Results.slice(0, 100).flatMap((item: unknown) => {
		if (!item || typeof item !== "object") return [];
		const entry = item as Record<string, unknown>;
		if (typeof entry.Title !== "string" || !entry.Title.trim() || /(?:magnet:\?|https?:\/\/)/i.test(entry.Title) || typeof entry.MagnetUri !== "string") return [];
		const magnet = magnetForPlayback(entry.MagnetUri);
		if (!magnet) return [];
		const numeric = (value: unknown) => typeof value === "number" || typeof value === "string" ? count(String(value)) : null;
		const info = entry.info && typeof entry.info === "object" ? entry.info as Record<string, unknown> : {};
		const values = (value: unknown) => (Array.isArray(value) ? value : value == null ? [] : [value])
			.filter((item): item is string | number => typeof item === "string" || typeof item === "number")
			.map((item) => String(item).trim().slice(0, 100)).filter(Boolean).slice(0, 50);
		const filterFields = {
			tracker: typeof entry.Tracker === "string" ? values(entry.Tracker.split(",")) : [],
			types: values(info.types), voices: values(info.voices), video: values(info.videotype),
			year: values(info.relased), quality: values(info.quality), season: values(info.seasons),
		};
		return [{ title: entry.Title.trim().slice(0, 512), size: numeric(entry.Size), seeders: numeric(entry.Seeders), peers: numeric(entry.Peers), magnet, filterFields }];
	});
}

export async function searchBrowserJackett(settings: { url: string; apiKey: string }, query: string, signal?: AbortSignal) {
	const url = new URL(settings.url);
	if (!validJackettUrl(settings.url) || !settings.apiKey.trim() || !query.trim() || query.length > 256) throw new Error("Use HTTPS for remote Jackett instances or HTTP with an IP address for local ones. Check the URL and API key.");
	url.searchParams.set("apikey", settings.apiKey);
	url.searchParams.set("t", "search");
	url.searchParams.set("q", query.trim());
	url.searchParams.set("limit", "100");
	let response: Response;
	try {
		response = await fetch(url, { method: "GET", credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) });
	} catch {
		throw new Error("Could not connect to Jackett. Check the URL, enable Allow CORS, and grant your browser local network access.");
	}
	if (!response.ok || !response.body) throw new Error("Jackett is unavailable. Check the URL, API key, and CORS settings.");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let xml = "", bytes = 0;
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) break;
		bytes += chunk.value.byteLength;
		if (bytes > 2_000_000) { await reader.cancel(); throw new Error("Jackett response is too large."); }
		xml += decoder.decode(chunk.value, { stream: true });
	}
	xml += decoder.decode();
	if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(xml)) throw new Error("Invalid Jackett response.");
	const doc = new DOMParser().parseFromString(xml, "application/xml");
	if (doc.querySelector("parsererror, error") || !doc.querySelector("rss > channel")) throw new Error("Could not read the Jackett response.");
	return [...doc.querySelectorAll("rss > channel > item")].slice(0, 100).flatMap((item) => {
		const title = item.querySelector("title")?.textContent?.trim();
		if (!title || /(?:magnet:\?|https?:\/\/)/i.test(title)) return [];
		const attributes = [...item.getElementsByTagNameNS("*", "attr")];
		const attr = (name: string) => attributes.find((entry) => entry.getAttribute("name") === name)?.getAttribute("value");
		const candidates = [attr("magneturl"), item.querySelector("enclosure")?.getAttribute("url"), item.querySelector("link")?.textContent];
		const magnet = candidates.map((value) => value ? magnetForPlayback(value) : null).find(Boolean);
		if (!magnet) return [];
		const estimatedPeers = item.querySelector("jackettindexer")?.getAttribute("id") === "internetarchive";
		return [{ title: title.slice(0, 512), size: count(item.querySelector("size")?.textContent || attr("size")), seeders: estimatedPeers ? null : count(attr("seeders")), peers: estimatedPeers ? null : count(attr("peers")), magnet }];
	});
}
