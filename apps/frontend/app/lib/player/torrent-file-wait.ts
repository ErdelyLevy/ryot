function delay(milliseconds: number, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		signal.throwIfAborted();
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", abort);
			resolve();
		}, milliseconds);
		function abort() {
			clearTimeout(timer);
			reject(signal.reason);
		}
		signal.addEventListener("abort", abort, { once: true });
	});
}

export async function waitForTorrentFiles<T>(
	load: (signal: AbortSignal) => Promise<T | null>,
	signal: AbortSignal,
	timeoutMs = 45_000,
	intervalMs = 2_500,
) {
	const deadline = AbortSignal.timeout(timeoutMs);
	const waitSignal = AbortSignal.any([signal, deadline]);
	try {
		while (true) {
			waitSignal.throwIfAborted();
			const files = await load(waitSignal);
			waitSignal.throwIfAborted();
			if (files !== null) return files;
			await delay(intervalMs, waitSignal);
		}
	} catch (error) {
		if (deadline.aborted && !signal.aborted) return null;
		throw error;
	}
}
