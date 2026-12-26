import assert from "node:assert/strict";
import { createTorznab, publicMagnet } from "../../service/torznab.mjs";

const client = createTorznab({ url: process.env.RYOT_TEST_JACKETT_URL, apiKey: process.env.RYOT_TEST_JACKETT_KEY });
const scope = { owner: "fixture-owner", metadataId: "fixture-card", episodeKey: "movie" };
const results = await client.search({ query: "Ryot" }, scope);
assert.equal(results.length, 1);
assert.equal(results[0].title, "Ryot Synthetic Movie");
assert.equal(results[0].seeders, 12);
assert.doesNotMatch(JSON.stringify(results), /magnet:|https?:|apikey/i);
const upstream = client.resolveSelection(results[0].id, scope);
assert.match(upstream, /fixture-secret/);
const hash = process.env.RYOT_FIXTURE_MAGNET_HASH || "0123456789012345678901234567890123456789";
assert.equal(publicMagnet(upstream), `magnet:?xt=urn:btih:${hash}&tr=${encodeURIComponent("udp://tracker.opentrackr.org:1337/announce")}`);
console.log("PASS Jackett: synthetic indexer search through Player Torznab client");
