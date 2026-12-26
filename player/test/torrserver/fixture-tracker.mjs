import { lookup } from "node:dns/promises";
import { createServer } from "node:http";

createServer(async (request, response) => {
  if (!request.url.startsWith("/announce")) { response.writeHead(404).end(); return; }
  let peers = Buffer.alloc(0);
  try {
    const address = (await lookup("fixture-seeder", { family: 4 })).address.split(".").map(Number);
    peers = Buffer.from([...address, 51413 >> 8, 51413 & 255]);
  } catch {}
  const body = Buffer.concat([Buffer.from(`d8:intervali10e5:peers${peers.length}:`), peers, Buffer.from("e")]);
  response.writeHead(200, { "Content-Type": "text/plain", "Content-Length": body.length }).end(body);
}).listen(6969, "0.0.0.0");
