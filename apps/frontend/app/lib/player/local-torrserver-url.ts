export function localVideoUrl(port: number, hash: string, fileId: number) {
	if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{40}$/i.test(hash) || !Number.isSafeInteger(fileId) || fileId < 0) throw new Error("Invalid local source.");
	const url = new URL(`http://127.0.0.1:${port}/stream`);
	url.searchParams.set("link", hash);
	url.searchParams.set("index", String(fileId));
	url.searchParams.set("play", "1");
	return url.toString();
}
