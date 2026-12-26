import { randomBytes } from "node:crypto";

export class TorrentSelectionError extends Error {
	constructor(code) { super("Torrent selection failed"); this.code = code; }
}

export function createTorrentSelections({ resolveSelection, add, files, ttl = 300000, limit = 1000, now = Date.now }) {
	if (![resolveSelection, add, files, now].every(value => typeof value === "function") ||
		!Number.isSafeInteger(ttl) || ttl < 1 || !Number.isSafeInteger(limit) || limit < 1)
		throw new TorrentSelectionError("invalid_config");
	const entries = new Map();
	function validate(scope) {
		if (!scope || ![scope.owner, scope.metadataId, scope.episodeKey].every(value =>
			typeof value === "string" && /^[A-Za-z0-9_:-]{1,128}$/.test(value)))
			throw new TorrentSelectionError("selection_unavailable");
	}
	function clean() {
		const time = now();
		for (const [id, entry] of entries) if (entry.expires <= time) entries.delete(id);
	}
	function normalize(link) {
		if (typeof link !== "string" || link.length > 4096 || /[\r\n\0]/.test(link)) throw new TorrentSelectionError("unsupported_selection");
		let url;
		try { url = new URL(link); } catch { throw new TorrentSelectionError("unsupported_selection"); }
		const xt = url.searchParams.getAll("xt");
		if (url.protocol !== "magnet:" || url.host || url.pathname || url.hash || xt.length !== 1 ||
			!/^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(xt[0])) throw new TorrentSelectionError("unsupported_selection");
		return `magnet:?xt=${encodeURIComponent(xt[0])}`;
	}
	async function read(handle, entry) {
		const result = await files(entry.hash);
		if (!result || typeof result.pending !== "boolean" || !Array.isArray(result.files) || result.files.length > 1000)
			throw new TorrentSelectionError("invalid_response");
		const safeFiles = result.files.map(file => {
			if (!file || !Number.isSafeInteger(file.id) || file.id < 0 || !Number.isSafeInteger(file.length) || file.length < 0 ||
				typeof file.path !== "string" || !file.path || file.path.length > 1024 || /[\0\r\n]|magnet:|https?:\/\//i.test(file.path) ||
				file.path.toLowerCase().includes(entry.hash.toLowerCase())) throw new TorrentSelectionError("invalid_response");
			return { id: file.id, path: file.path, length: file.length };
		});
		return { handle, pending: result.pending, files: safeFiles };
	}
	async function start(id, scope) {
		validate(scope);
		const binding = { owner: scope.owner, metadataId: scope.metadataId, episodeKey: scope.episodeKey };
		const magnet = normalize(await resolveSelection(id, binding));
		const result = await add(magnet);
		if (!result || typeof result.hash !== "string" || !/^[a-f0-9]{40}$/i.test(result.hash)) throw new TorrentSelectionError("invalid_response");
		clean();
		while (entries.size >= limit) entries.delete(entries.keys().next().value);
		const handle = randomBytes(24).toString("base64url");
		const entry = { ...binding, hash: result.hash, expires: now() + ttl };
		entries.set(handle, entry);
		return read(handle, entry);
	}
	async function poll(handle, scope) {
		validate(scope);
		clean();
		const entry = entries.get(handle);
		if (!entry || entry.owner !== scope.owner || entry.metadataId !== scope.metadataId || entry.episodeKey !== scope.episodeKey)
			throw new TorrentSelectionError("selection_unavailable");
		return read(handle, entry);
	}
	return { start, poll };
}
