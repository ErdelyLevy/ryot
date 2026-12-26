import assert from "node:assert/strict";
import test from "node:test";
import { publicMagnetResultSchema } from "../app/lib/player/public-magnet.ts";

test("player accepts only the normalized magnet and exact public tracker parameters", () => {
	const hash = "0123456789abcdef0123456789abcdef01234567";
	const magnet = `magnet:?xt=urn:btih:${hash}`;
	const allowed = [
		"udp://tracker.opentrackr.org:1337/announce",
		"udp://open.demonii.com:1337/announce",
		"udp://open.stealth.si:80/announce",
		"udp://tracker.torrent.eu.org:451/announce",
	];
	const parameters = values => values.map(tracker => `&tr=${encodeURIComponent(tracker)}`).join("");
	const withTrackers = magnet + parameters(allowed);
	assert.deepEqual(publicMagnetResultSchema.parse({ magnet }), { magnet, hash });
	assert.deepEqual(publicMagnetResultSchema.parse({ magnet: withTrackers }), { magnet: withTrackers, hash });
	for (const value of [
		magnet + parameters([allowed[0], allowed[0]]),
		magnet + parameters(["udp://user:secret@tracker.opentrackr.org:1337/announce"]),
		magnet + parameters(["udp://tracker.opentrackr.org:1337/announce?token=secret"]),
		magnet + parameters(["udp://tracker.opentrackr.org.attacker.test:1337/announce"]),
		magnet + parameters(["udp://127.0.0.1:1337/announce"]),
		magnet + "&xs=https%3A%2F%2Fexample.test",
		magnet + "\n",
		magnet + "&xt=urn:btih:" + hash,
	]) {
		assert.equal(publicMagnetResultSchema.safeParse({ magnet: value }).success, false, value);
	}
});
