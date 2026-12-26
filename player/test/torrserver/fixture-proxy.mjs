import { createConnection, createServer } from "node:net";

createServer(client => {
  const upstream = createConnection({ host: "torrserver", port: 8090 });
  client.on("error", () => upstream.destroy());
  upstream.on("error", () => client.destroy());
  client.pipe(upstream).pipe(client);
}).listen(8090, "0.0.0.0");
