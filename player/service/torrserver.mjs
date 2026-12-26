const MAX_RESPONSE = 1024 * 1024;
const MAX_FILES = 1000;

export class TorrServerError extends Error {
	constructor(code) { super("TorrServer request failed"); this.code = code; }
}

function magnetHash(value) {
	if (value.length === 40) return value.toLowerCase();
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
	let bits = 0, accumulator = 0;
	const bytes = [];
	for (const char of value.toUpperCase()) {
		accumulator = (accumulator << 5) | alphabet.indexOf(char);
		bits += 5;
		if (bits >= 8) { bits -= 8; bytes.push((accumulator >>> bits) & 255); accumulator &= (1 << bits) - 1; }
	}
	return Buffer.from(bytes).toString("hex");
}

export function createTorrServer({ url, username, password, timeoutMs = 12000 }) {
	let base;
	try { base = new URL(url); } catch { throw new TorrServerError("invalid_config"); }
	if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash ||
		base.pathname !== "/" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 ||
		(username === undefined) !== (password === undefined) ||
		(username !== undefined && (typeof username !== "string" || typeof password !== "string" || username.includes(":") || /[\r\n]/.test(username + password))))
		throw new TorrServerError("invalid_config");
	const endpoint = new URL("/torrents", base);
	const authorization = username === undefined ? undefined : `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
	async function request(payload) {
		let response;
		try {
			response = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
				headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) }, body: JSON.stringify(payload) });
		} catch { throw new TorrServerError("unavailable"); }
		if (!response.ok || !response.body) throw new TorrServerError("upstream_error");
		const chunks = []; let size = 0;
		try {
			for await (const chunk of response.body) {
				size += chunk.length;
				if (size > MAX_RESPONSE) throw new TorrServerError("response_too_large");
				chunks.push(chunk);
			}
		} catch (error) { if (error instanceof TorrServerError) throw error; throw new TorrServerError("unavailable"); }
		try { const data = JSON.parse(Buffer.concat(chunks).toString("utf8")); if (!data || typeof data !== "object" || Array.isArray(data)) throw Error(); return data; }
		catch { throw new TorrServerError("invalid_response"); }
	}
	async function add(magnet) {
		if (typeof magnet !== "string" || magnet.length > 4096 || /[\r\n\0]/.test(magnet)) throw new TorrServerError("invalid_magnet");
		let parsed;
		try { parsed = new URL(magnet); } catch { throw new TorrServerError("invalid_magnet"); }
		const xt = parsed.searchParams.getAll("xt");
		if (parsed.protocol !== "magnet:" || parsed.host || parsed.pathname || parsed.hash || xt.length !== 1 || !/^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(xt[0])) throw new TorrServerError("invalid_magnet");
		const data = await request({ action: "add", link: magnet });
		if (typeof data.hash !== "string" || !/^[a-f0-9]{40}$/i.test(data.hash) || data.hash.toLowerCase() !== magnetHash(xt[0].slice(9))) throw new TorrServerError("invalid_response");
		return { hash: data.hash.toLowerCase() };
	}
	async function files(hash) {
		if (typeof hash !== "string" || !/^[a-f0-9]{40}$/i.test(hash)) throw new TorrServerError("invalid_hash");
		const data = await request({ action: "get", hash });
		if (typeof data.hash !== "string" || data.hash.toLowerCase() !== hash.toLowerCase()) throw new TorrServerError("invalid_response");
		if (data.file_stats == null) return { files: [], pending: true };
		if (!Array.isArray(data.file_stats) || data.file_stats.length > MAX_FILES) throw new TorrServerError("invalid_response");
		const seen = new Set();
		const files = data.file_stats.map(file => {
			if (!file || !Number.isSafeInteger(file.id) || file.id < 0 || seen.has(file.id) || typeof file.path !== "string" || !file.path || file.path.length > 1024 || /[\0\r\n]/.test(file.path) || !Number.isSafeInteger(file.length) || file.length < 0) throw new TorrServerError("invalid_response");
			seen.add(file.id);
			return { id: file.id, path: file.path, length: file.length };
		});
		return { files, pending: false };
	}
	return { add, files };
}
