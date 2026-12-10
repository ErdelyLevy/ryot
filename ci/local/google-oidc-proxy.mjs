import http from "node:http";
import net from "node:net";

const allowedHosts = new Set([
	"accounts.google.com",
	"oauth2.googleapis.com",
	"www.googleapis.com",
	"openidconnect.googleapis.com",
]);

const server = http.createServer((_request, response) => {
	response.writeHead(405, { Allow: "CONNECT" });
	response.end("CONNECT required\n");
});

server.on("connection", (socket) => socket.on("error", () => {}));

server.on("connect", (request, clientSocket, initialData) => {
	clientSocket.on("error", () => {});
	const authority = request.url ?? "";
	const match = /^([a-z0-9.-]+):([0-9]+)$/i.exec(authority);
	const hostname = match?.[1].toLowerCase();

	if (!match || match[2] !== "443" || !hostname || !allowedHosts.has(hostname)) {
		clientSocket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
		return;
	}

	const upstream = net.connect({ host: hostname, port: 443 });
	let connected = false;
	let responseSent = false;
	const sendErrorResponse = (status, reason) => {
		if (responseSent || clientSocket.destroyed) return;
		responseSent = true;
		clientSocket.end(
			`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`,
		);
	};

	const closeTunnel = () => {
		clientSocket.destroy();
		upstream.destroy();
	};

	clientSocket.setTimeout(120_000, closeTunnel);
	upstream.setTimeout(10_000, () => {
		if (!connected) sendErrorResponse(504, "Gateway Timeout");
		upstream.destroy();
	});

	upstream.once("connect", () => {
		connected = true;
		upstream.setTimeout(120_000, closeTunnel);
		clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
		if (initialData.length > 0) upstream.write(initialData);
		clientSocket.pipe(upstream);
		upstream.pipe(clientSocket);
	});

	upstream.once("error", () => {
		if (!connected) sendErrorResponse(502, "Bad Gateway");
		upstream.destroy();
	});

	clientSocket.once("error", () => upstream.destroy());
	clientSocket.once("close", () => upstream.destroy());
});

server.on("clientError", (_error, socket) => {
	socket.on("error", () => {});
	if (socket.writable) {
		socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
	}
});

server.listen(3128, "0.0.0.0");
