import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { build } from "vite";

const entry = new URL("../app/lib/player/jackett-browser.ts", import.meta.url);
const [{ output }] = await build({
	configFile: false,
	logLevel: "silent",
	publicDir: false,
	build: {
		write: false,
		lib: { entry: fileURLToPath(entry), name: "sources", formats: ["iife"] },
	},
});
const code = output.find((file) => file.type === "chunk" && file.isEntry).code;
const client = (fetch) => runInNewContext(`${code}\nsources`, { URL, fetch, TextDecoder, AbortSignal });
const settings = { apiKey: "test-key", url: "http://127.0.0.1:9117/api/v2.0/indexers/all/results/torznab/api" };
const magnet = `magnet:?xt=urn:btih:${"ab".repeat(20)}`;
const tracker = "&tr=" + encodeURIComponent("udp://tracker.opentrackr.org:1337/announce");
const privateParams = "&dn=private&tr=https%3A%2F%2Fprivate.test%2Fpasskey&xs=https%3A%2F%2Fprivate.test";

test("Jackett allows local HTTP and remote HTTPS without embedded credentials", async () => {
	let attempts = 0;
	const { validJackettUrl, searchBrowserJackett } = client(() => { attempts++; });
	for (const url of [settings.url, "http://localhost:9117", "http://[::1]:9117", "http://192.168.10.2", "http://172.31.0.1", "http://10.0.0.8", "https://jackett.test"]) {
		assert.ok(validJackettUrl(url), url);
	}
	for (const url of ["http://jackett.test", "http://172.32.0.1", "http://localhost.test", "https://user:pass@example.test", "https://jackett.test/?apikey=x", "https://jackett.test/#key", "file:///tmp/indexer"]) {
		assert.equal(validJackettUrl(url), false, url);
		await assert.rejects(searchBrowserJackett({ ...settings, url }, "Bunny"));
	}
	assert.equal(attempts, 0);
});

test("Jackett explains a blocked browser request without exposing the key", async () => {
	const { searchBrowserJackett } = client(async () => { throw new TypeError(settings.apiKey); });
	await assert.rejects(searchBrowserJackett(settings, "Bunny"), (error) => {
		assert.match(error.message, /CORS/);
		assert.ok(!error.message.includes(settings.apiKey));
		return true;
	});
});

test("JacRed returns only playable public magnets and strips private parameters", async () => {
	const { searchBrowserJacred } = client(async (url, options) => {
		assert.equal(url.origin, "https://jac-red.ru");
		assert.equal(url.searchParams.get("query"), "Bunny & friends");
		assert.equal(options.credentials, "omit");
		assert.equal(options.redirect, "error");
		return Response.json({ Results: [
			{ Title: "Bunny", MagnetUri: magnet + tracker + tracker + privateParams, Seeders: "7", Tracker: "rutor, kinozal", info: { types: ["serial"], voices: ["Studio"], videotype: "hdr", relased: 2020, quality: 1080, seasons: [1, 2] } },
			{ Title: "Invalid", MagnetUri: magnet + "&xt=ambiguous" },
			{ Title: "Private", MagnetUri: "https://private.test/download?key=secret" },
		] });
	});
	const items = await searchBrowserJacred("Bunny & friends");
	assert.equal(items.length, 1);
	assert.equal(items[0].magnet, magnet + tracker);
	assert.equal(items[0].seeders, 7);
	assert.deepEqual(JSON.parse(JSON.stringify(items[0].filterFields)), { tracker: ["rutor", "kinozal"], types: ["serial"], voices: ["Studio"], video: ["hdr"], year: ["2020"], quality: ["1080"], season: ["1", "2"] });
});

const chrome = [
	process.env.RYOT_PROOF_CHROME,
	"C:/Program Files/Google/Chrome/Application/chrome.exe",
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path) => path && existsSync(path));

test("Chrome reads Torznab XML, strips secrets and hides estimated Internet Archive peers", {
	skip: !chrome && "Set RYOT_PROOF_CHROME to run the native DOMParser test",
}, async () => {
	const xml = `<rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
		<item><title>Bunny</title><jackettindexer id="internetarchive">Internet Archive</jackettindexer>
		<torznab:attr name="seeders" value="1"/><torznab:attr name="peers" value="2"/>
		<torznab:attr name="magneturl" value="${(magnet + privateParams).replaceAll("&", "&amp;")}"/>
		<link>https://private.test/download?key=secret</link></item>
		<item><title>Other</title><enclosure url="${magnet}"/><torznab:attr name="seeders" value="7"/></item>
		</channel></rss>`;
	const dir = await mkdtemp(join(tmpdir(), "ryot-jackett-dom-"));
	try {
		const page = join(dir, "test.html");
		await writeFile(page, `<!doctype html><meta charset="utf-8"><body><script>
			window.fetch = async () => new Response(${JSON.stringify(xml)});
			${code}
			sources.searchBrowserJackett(${JSON.stringify(settings)}, "Bunny").then(items => {
				document.body.textContent = encodeURIComponent(JSON.stringify(items));
			}, () => { document.body.textContent = "search failed"; });
		</script></body>`);
		const { stdout } = await promisify(execFile)(chrome, [
			"--headless", "--no-first-run", "--disable-background-networking", "--disable-gpu",
			"--user-data-dir=" + join(dir, "profile"), "--dump-dom", pathToFileURL(page).href,
		], { timeout: 20000, windowsHide: true });
		const body = stdout.match(/<body>([^<]+)<\/body>/)?.[1];
		assert.ok(body && body !== "search failed", "Chrome could not read the XML fixture");
		const items = JSON.parse(decodeURIComponent(body));
		assert.equal(items.length, 2);
		assert.deepEqual(items[0], { title: "Bunny", magnet, size: null, seeders: null, peers: null });
		assert.equal(items[1].seeders, 7);
	} finally {
		await rm(dir, { recursive: true, force: true, maxRetries: 5 });
	}
});
