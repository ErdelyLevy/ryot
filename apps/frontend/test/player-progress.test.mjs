import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as checkpointHelpers from "../app/lib/player/checkpoint.ts";
import * as coverage from "../app/lib/player/coverage.ts";
import * as episode from "../app/lib/player/episode.ts";
import * as outbox from "../app/lib/player/outbox.ts";

// Run the actual hook, including its media listeners and promise queue, with a
// single React mount. Each VM represents a tab with its own network and media.
const { outputText } = ts.transpileModule(
	readFileSync(
		new URL("../app/lib/hooks/use-player-progress.ts", import.meta.url),
		"utf8",
	),
	{
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
		},
	},
);
const scope = {
	ownerId: "owner",
	metadataId: "title",
	episodeKey: "movie",
	sourceId: "source-a",
};

function profile() {
	const items = new Map();
	const locks = new Set();
	let queue = Promise.resolve();
	return {
		locks,
		checkpoint: null,
		sessionId: null,
		localStorage: {
			get length() {
				return items.size;
			},
			key: (index) => [...items.keys()][index],
			getItem: (key) => items.get(key) ?? null,
			setItem: (key, value) => items.set(key, value),
			removeItem: (key) => items.delete(key),
		},
		navigator: {
			locks: {
				request: (name, work) => {
					locks.add(name);
					const result = queue.then(work);
					queue = result.catch(() => undefined);
					return result;
				},
			},
		},
	};
}

async function mount(browser = profile(), sourceId = scope.sourceId) {
	const window = Object.assign(new EventTarget(), {
		localStorage: browser.localStorage,
	});
	const document = new EventTarget();
	const media = Object.assign(new EventTarget(), {
		currentTime: 0,
		duration: 100,
		readyState: 2,
		paused: true,
		playbackRate: 1,
		pause() {
			this.paused = true;
		},
	});
	let time = 0;
	const effects = [];
	const calls = [];
	const network = { lose: null, requireTakeover: false };
	const fetch = async (_url, options) => {
		let { checkpoint } = browser;
		const input = JSON.parse(options.body);
		calls.push(input);
		const { operation, release, takeOver } = input;
		if (operation === "start") {
			checkpoint = {
				seenId: "seen",
				completed: false,
				positionMs: 0,
				durationMs: 0,
				watchedRanges: [],
				...(input.restart ? {} : checkpoint),
				sourceId,
				eventSequence: 0,
				leaseVersion: (checkpoint?.leaseVersion ?? 0) + 1,
			};
			browser.sessionId = input.sessionId;
		}
		if (operation === "record") {
			checkpoint = {
				...input,
				eventSequence: input.sequence,
				completed: false,
			};
		}
		browser.checkpoint = checkpoint;
		if (operation === "recover")
			return Response.json({
				checkpoint:
					browser.sessionId === input.sessionId &&
					checkpoint?.sourceId === sourceId
						? checkpoint
						: null,
			});
		if (network.lose === (release ? "release" : operation)) {
			network.lose = null;
			throw new Error("response lost after commit");
		}
		if (operation === "start")
			return Response.json({
				claim: {
					takeoverRequired: network.requireTakeover && !takeOver,
					checkpoint,
				},
			});
		return Response.json({ checkpoint });
	};
	const modules = {
		react: {
			useCallback: (work) => work,
			useState: (init) => [
				typeof init === "function" ? init() : init,
				() => {},
			],
			useRef: (current) => ({ current }),
			useEffect: (mount) => effects.push(mount),
		},
		"~/lib/shared/react-query": {
			queryClient: { invalidateQueries() {} },
			queryFactory: {
				media: { userMetadataDetails: () => ({}), userMetadataList: {} },
				collections: { collectionContents: {} },
			},
		},
		"~/lib/player/checkpoint": checkpointHelpers,
		"~/lib/player/coverage": coverage,
		"~/lib/player/episode": episode,
		"~/lib/player/outbox": outbox,
	};
	const exports = {};
	runInNewContext(outputText, {
		require: (name) => modules[name],
		exports,
		crypto,
		AbortController,
		AbortSignal,
		performance: { now: () => time },
		window,
		document,
		navigator: browser.navigator,
		fetch,
	});
	const hook = exports.usePlayerProgress({
		...scope,
		sourceId,
		episode: { kind: "movie" },
		media,
	});
	const cleanup = effects.map((effect) => effect());
	await setImmediate();
	const play = async (seconds = 1) => {
		media.paused = false;
		media.dispatchEvent(new Event("playing"));
		if (!media.paused) {
			time += seconds * 1000;
			media.currentTime += seconds;
			media.dispatchEvent(new Event("timeupdate"));
		}
		await setImmediate();
	};
	return {
		hook,
		calls,
		media,
		window,
		network,
		play,
		unmount: () => {
			for (const dispose of cleanup) dispose?.();
		},
	};
}

test("a lost release freezes observations and cannot reopen the lease on a later flush", async () => {
	const browser = profile();
	const { hook, play, network, calls, window, media } = await mount(browser);
	await play(23);
	network.lose = "release";
	await assert.rejects(hook.flush());
	assert.equal(browser.localStorage.length, 1);
	await play(18);
	assert.equal(media.paused, true);
	media.currentTime = 41;
	media.dispatchEvent(new Event("seeked"));
	assert.equal(media.currentTime, 23);
	await hook.flush();
	assert.deepEqual(calls.at(-1), calls.at(-2));
	assert.equal(calls.at(-1).positionMs, 23000);
	assert.equal(browser.localStorage.length, 0);
	const count = calls.length;
	await hook.flush();
	window.dispatchEvent(new Event("online"));
	media.dispatchEvent(new Event("pause"));
	await setImmediate();
	assert.equal(calls.length, count);
});

test("closing does not silently discard playback after an unconfirmed start", async () => {
	const browser = profile();
	const { hook, play, network } = await mount(browser);
	network.lose = "start";
	await play(10);
	await assert.rejects(hook.flush(), /Unsaved progress may be lost/);
});

for (const restart of [false, true]) {
	test(`recovers a committed ${restart ? "restart" : "start"} and sends preserved local observations`, async () => {
		const { hook, play, network, calls } = await mount();
		if (restart) hook.restart();
		network.lose = "start";
		await play(10);
		await hook.recoverUnconfirmedStart();
		assert.deepEqual(
			calls.map((body) => body.operation),
			["read", "start", "recover", "record"],
		);
		assert.equal(calls[2].sessionId, calls[1].sessionId);
		assert.equal(calls[3].sessionId, calls[1].sessionId);
		assert.equal(calls[3].positionMs, 10000);
		assert.deepEqual(calls[3].watchedRanges, [{ startMs: 0, endMs: 10000 }]);
	});
}

test("an unconfirmed claim whose lease changed cannot be recovered or resubmitted", async () => {
	const browser = profile();
	const { hook, play, network, calls } = await mount(browser);
	network.lose = "start";
	await play(10);
	browser.sessionId = "another-session";
	await hook.recoverUnconfirmedStart();
	assert.deepEqual(
		calls.map((body) => body.operation),
		["read", "start", "recover"],
	);
	await assert.rejects(hook.flush(), /Unsaved progress may be lost/);
	await hook.discardUnconfirmedStart();
	assert.equal(calls.at(-1).operation, "read");
});

test("claim recovery does not overwrite a changed baseline even with the same session", async () => {
	const browser = profile();
	const { hook, play, network, calls } = await mount(browser);
	network.lose = "start";
	await play(10);
	browser.checkpoint.positionMs = 25000;
	await hook.recoverUnconfirmedStart();
	assert.equal(calls.at(-1).operation, "recover");
	await assert.rejects(hook.flush(), /Unsaved progress may be lost/);
	assert.equal(browser.checkpoint.positionMs, 25000);
});

for (const restart of [false, true]) {
	test(`lost ${restart ? "restart" : "start"} waits for an explicit reload`, async () => {
		const { hook, play, network, window, calls } = await mount();
		if (restart) hook.restart();
		network.lose = "start";
		await play();
		window.dispatchEvent(new Event("online"));
		await assert.rejects(hook.flush(), /Unsaved progress may be lost/);
		await play();
		assert.deepEqual(
			calls.map((body) => body.operation),
			["read", "start"],
		);
		assert.equal(!!calls.at(-1).restart, restart);
		await hook.readCheckpoint();
		assert.equal(calls.at(-1).operation, "start");
		await hook.discardUnconfirmedStart();
		assert.equal(calls.at(-1).operation, "read");
	});
}

test("retry sends the exact failed record before releasing a newer position", async () => {
	const { hook, play, network, calls } = await mount();
	network.lose = "record";
	await play(12);
	await play(4);
	await hook.flush();
	const records = calls.filter((body) => body.operation === "record");
	assert.equal(records.length, 3);
	assert.deepEqual(records[0], records[1]);
	assert.equal(records[2].release, true);
	assert.equal(records[2].sequence, 2);
	assert.equal(records[2].positionMs, 16000);
});

test("reopening a tab recovers the exact release, without a new claim", async () => {
	const browser = profile();
	const first = await mount(browser);
	await first.play();
	first.network.lose = "release";
	await assert.rejects(first.hook.flush());
	const second = await mount(browser);
	assert.deepEqual(
		second.calls.map((body) => body.operation),
		["record", "read"],
	);
	assert.deepEqual(second.calls[0], first.calls.at(-1));
	assert.equal(browser.localStorage.length, 0);
	first.unmount();
	await setImmediate();
	assert.equal(browser.localStorage.length, 0);
});

test("a second tab's acknowledgement preserves the live tab's newer observations", async () => {
	const browser = profile();
	const a = await mount(browser);
	a.network.lose = "record";
	await a.play(12);
	await a.play(4);
	const b = await mount(browser);
	assert.deepEqual(
		b.calls.map((body) => body.operation),
		["record", "read"],
	);
	assert.equal(browser.localStorage.length, 0);
	await a.hook.flush();
	assert.deepEqual(
		a.calls.slice(-2).map((body) => body.operation),
		["read", "record"],
	);
	assert.equal(a.calls.at(-1).positionMs, 16000);
	assert.equal(a.calls.at(-1).sequence, 2);
});

test("a missing record and changed lease cannot trigger a stale write", async () => {
	const browser = profile();
	const a = await mount(browser);
	a.network.lose = "record";
	await a.play();
	await mount(browser);
	browser.checkpoint.leaseVersion++;
	await assert.rejects(a.hook.flush());
	assert.equal(a.calls.at(-1).operation, "read");
	assert.equal(browser.localStorage.length, 0);
});

test("without Web Locks a visible pending record blocks new claims and stays untouched", async () => {
	const browser = profile();
	const a = await mount(browser);
	a.network.lose = "record";
	await a.play();
	browser.navigator = {};
	const b = await mount(browser, "source-b");
	await b.play();
	await b.hook.flush();
	assert.equal(b.calls.length, 0);
	assert.equal(browser.localStorage.length, 1);
});

test("a full local store does not suppress online saves or in-memory retries", async () => {
	const browser = profile();
	browser.localStorage.setItem = () => {
		throw new Error("quota exceeded");
	};
	const a = await mount(browser);
	a.network.lose = "record";
	await a.play();
	await a.hook.flush();
	const records = a.calls.filter((body) => body.operation === "record");
	assert.deepEqual(records[0], records[1]);
	assert.equal(records.at(-1).release, true);
	assert.equal(browser.localStorage.length, 0);
});

test("lost takeover is never resubmitted by another click or online event", async () => {
	const a = await mount();
	a.network.requireTakeover = true;
	await a.play();
	a.network.lose = "start";
	await a.hook.takeOver();
	await a.hook.takeOver();
	a.window.dispatchEvent(new Event("online"));
	await a.hook.flush();
	assert.equal(a.calls.filter((body) => body.takeOver).length, 1);
});

for (const sourceId of [scope.sourceId, "source-b"]) {
	test(`takeover rechecks a pending ${sourceId} under the shared episode lock`, async () => {
		const browser = profile();
		const a = await mount(browser);
		const b = await mount(browser, sourceId);
		b.network.requireTakeover = true;
		await b.play();
		a.network.lose = "record";
		await a.play();
		assert.equal(browser.localStorage.length, 1);
		await b.hook.takeOver();
		assert.equal(browser.locks.size, 1);
		assert.deepEqual(
			b.calls.map((body) => body.operation),
			["read", "start"],
		);
		assert.equal(browser.localStorage.length, 1);
		if (sourceId !== scope.sourceId) {
			await b.hook.readCheckpoint();
			await b.hook.flush();
			assert.equal(browser.localStorage.length, 1);
			assert.equal(b.calls.length, 2);
		}
		await b.hook.discardRecovery();
		assert.equal(browser.localStorage.length, 0);
		assert.equal(b.calls.at(-1).operation, "read");
	});
}
