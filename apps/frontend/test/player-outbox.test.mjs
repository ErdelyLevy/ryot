import assert from "node:assert/strict";
import { test } from "node:test";
import {
	listPlayerEpisodeOutbox,
	listPlayerOutbox,
	removePlayerOutbox,
	savePlayerOutbox,
} from "../app/lib/player/outbox.ts";

class MemoryStorage {
	items = new Map();

	get length() {
		return this.items.size;
	}
	key(index) {
		return [...this.items.keys()][index] ?? null;
	}
	getItem(key) {
		return this.items.get(key) ?? null;
	}
	setItem(key, value) {
		this.items.set(key, value);
	}
	removeItem(key) {
		this.items.delete(key);
	}
}

const scope = {
	ownerId: "user-a",
	metadataId: "media-a",
	episodeKey: "anime:5",
	sourceId: "jellyfin:source-a",
};

const event = {
	operation: "record",
	sessionId: "12345678-12345678-12345678-12345678",
	seenId: "seen-a",
	leaseVersion: 1,
	sequence: 1,
	positionMs: 2000,
	durationMs: 10_000,
	watchedRanges: [{ startMs: 0, endMs: 2000 }],
	release: false,
};

test("an outbox retains the exact event without stream grants or credentials", () => {
	const storage = new MemoryStorage();
	const record = structuredClone(event);
	savePlayerOutbox(
		storage,
		{ ...scope, token: "secret" },
		{
			...record,
			streamId: "grant-secret",
			credentials: "secret",
		},
	);
	record.watchedRanges[0].endMs = 3000;
	assert.deepEqual(listPlayerOutbox(storage, scope), [{ scope, event }]);
	assert.match(storage.key(0), /^ryot:player:outbox:v1:/);
	assert.doesNotMatch(
		storage.getItem(storage.key(0)),
		/secret|streamId|credentials|token/,
	);
});

test("episode lookup includes other sources without including other owners or episodes", () => {
	const storage = new MemoryStorage();
	const secondSource = { ...scope, sourceId: "jellyfin:source-b" };
	savePlayerOutbox(storage, scope, event);
	savePlayerOutbox(storage, secondSource, event);
	savePlayerOutbox(storage, { ...scope, ownerId: "user-b" }, event);
	savePlayerOutbox(storage, { ...scope, episodeKey: "anime:6" }, event);
	assert.deepEqual(listPlayerEpisodeOutbox(storage, scope), [
		{ scope, event },
		{ scope: secondSource, event },
	]);
});

test("outbox lookup isolates every part of the scope even for the same session ID", () => {
	const storage = new MemoryStorage();
	const variants = [
		{ ...scope, ownerId: "user-b" },
		{ ...scope, metadataId: "media-b" },
		{ ...scope, episodeKey: "anime:6" },
		{ ...scope, sourceId: "jellyfin:source-b" },
	];
	savePlayerOutbox(storage, scope, event);
	for (const variant of variants) {
		assert.deepEqual(listPlayerOutbox(storage, variant), []);
		assert.equal(removePlayerOutbox(storage, variant, event), false);
		savePlayerOutbox(storage, variant, { ...event, release: true });
	}
	assert.deepEqual(listPlayerOutbox(storage, scope), [{ scope, event }]);
	assert.equal(storage.length, variants.length + 1);
	for (const variant of variants) {
		assert.deepEqual(listPlayerOutbox(storage, variant), [
			{
				scope: variant,
				event: { ...event, release: true },
			},
		]);
	}
});

test("sessions coexist and a delayed acknowledgement cannot remove a changed record", () => {
	const storage = new MemoryStorage();
	const other = { ...event, sessionId: "87654321-87654321-87654321-87654321" };
	savePlayerOutbox(storage, scope, event);
	savePlayerOutbox(storage, scope, other);
	assert.deepEqual(listPlayerOutbox(storage, scope), [
		{ scope, event },
		{ scope, event: other },
	]);
	const newer = { ...event, sequence: 2, positionMs: 3000 };
	savePlayerOutbox(storage, scope, newer);
	assert.equal(removePlayerOutbox(storage, scope, event), false);
	assert.equal(
		removePlayerOutbox(storage, scope, { ...newer, positionMs: 2000 }),
		false,
	);
	assert.equal(
		removePlayerOutbox(storage, scope, { ...newer, release: true }),
		false,
	);
	assert.equal(
		removePlayerOutbox(storage, scope, { ...newer, watchedRanges: [] }),
		false,
	);
	assert.equal(
		removePlayerOutbox(storage, scope, structuredClone(newer)),
		true,
	);
	assert.equal(removePlayerOutbox(storage, scope, newer), false);
	assert.deepEqual(listPlayerOutbox(storage, scope), [{ scope, event: other }]);
});

test("malformed, oversized and misaddressed storage entries are skipped and preserved", () => {
	const storage = new MemoryStorage();
	savePlayerOutbox(storage, scope, event);
	const key = storage.key(0);
	const prefix = key.slice(0, -event.sessionId.length);
	const malformed = [
		"invalid JSON",
		"x".repeat(256 * 1024 + 1),
		JSON.stringify({
			scope,
			event: { ...event, sessionId: "other-session-0002", durationMs: 0 },
		}),
		JSON.stringify({ scope, event }), // Valid body stored under a different session key.
		JSON.stringify({
			scope: { ...scope, ownerId: "user-b" },
			event: { ...event, sessionId: "other-session-0004" },
		}),
	];
	for (const [index, raw] of malformed.entries()) {
		storage.setItem(`${prefix}other-session-000${index}`, raw);
	}
	storage.setItem("ryot:player:outbox:v2:future", "future data");
	storage.setItem("unrelated", "user data");
	assert.deepEqual(listPlayerOutbox(storage, scope), [{ scope, event }]);
	assert.equal(storage.length, malformed.length + 3);
	assert.equal(removePlayerOutbox(storage, scope, event), true);
	assert.equal(storage.getItem("unrelated"), "user data");
	assert.equal(storage.getItem("ryot:player:outbox:v2:future"), "future data");
});

test("outbox validates event and scope bounds before writing", () => {
	const storage = new MemoryStorage();
	for (const invalid of [
		{ ...event, sequence: 0 },
		{ ...event, leaseVersion: 2_147_483_648 },
		{ ...event, durationMs: 604_800_001 },
		{ ...event, positionMs: -1 },
		{ ...event, positionMs: event.durationMs + 1 },
		{ ...event, positionMs: 2.5 },
		{ ...event, watchedRanges: [{ startMs: 1, endMs: 0 }] },
		{ ...event, watchedRanges: [{ startMs: 0, endMs: event.durationMs + 1 }] },
		{ ...event, watchedRanges: Array(4097).fill(event.watchedRanges[0]) },
		{ ...event, sessionId: "short" },
	]) {
		assert.throws(() => savePlayerOutbox(storage, scope, invalid));
	}
	for (const invalid of [
		{ ...scope, ownerId: "" },
		{ ...scope, metadataId: "x".repeat(129) },
		{ ...scope, episodeKey: "anime:0" },
		{ ...scope, episodeKey: "anime:2147483648" },
		{ ...scope, episodeKey: "show:01:2" },
		{ ...scope, sourceId: "https://player" },
	]) {
		assert.throws(() => savePlayerOutbox(storage, invalid, event));
	}
	assert.equal(storage.length, 0);
	const maximal = {
		...event,
		durationMs: 604_800_000,
		positionMs: 604_800_000,
		watchedRanges: Array(4096).fill({
			startMs: 604_799_999,
			endMs: 604_800_000,
		}),
	};
	savePlayerOutbox(storage, scope, maximal);
	assert.deepEqual(listPlayerOutbox(storage, scope), [
		{ scope, event: maximal },
	]);
});

test("storage access errors propagate to the caller", () => {
	const storage = new MemoryStorage();
	savePlayerOutbox(storage, scope, event);
	const failure = new Error("storage unavailable");
	const fail = () => {
		throw failure;
	};
	for (const [method, operation] of [
		["setItem", () => savePlayerOutbox(storage, scope, event)],
		["key", () => listPlayerOutbox(storage, scope)],
		["getItem", () => listPlayerOutbox(storage, scope)],
		["getItem", () => removePlayerOutbox(storage, scope, event)],
		["removeItem", () => removePlayerOutbox(storage, scope, event)],
	]) {
		storage[method] = fail;
		assert.throws(operation, (error) => error === failure);
		delete storage[method];
	}
	Object.defineProperty(storage, "length", { get: fail });
	assert.throws(
		() => listPlayerOutbox(storage, scope),
		(error) => error === failure,
	);
});
