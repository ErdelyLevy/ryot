import { createServer } from "node:http";

const port = Number(process.env.RYOT_JACKETT_FIXTURE_PORT || 19451);
const hash = process.env.RYOT_FIXTURE_MAGNET_HASH || "0123456789012345678901234567890123456789";
if (!/^[a-f0-9]{40}$/i.test(hash)) throw Error("Invalid synthetic torrent hash");
const trackers = [
	"udp://tracker.opentrackr.org:1337/announce",
	"udp://tracker.opentrackr.org:1337/announce",
	"https://private.example/announce?passkey=fixture-secret",
	"udp://tracker.opentrackr.org:1337/announce?passkey=fixture-secret",
];
const magnet = `magnet:?xt=urn:btih:${hash}${trackers.map(tracker => `&amp;tr=${encodeURIComponent(tracker)}`).join("")}&amp;xs=${encodeURIComponent("https://private.example/fixture-secret")}`;
createServer((request, response) => {
	response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
	response.end(`<html><body><table><tbody><tr><td><a href="${magnet}">Ryot Synthetic Movie</a></td></tr></tbody></table></body></html>`);
}).listen(port, "0.0.0.0");
