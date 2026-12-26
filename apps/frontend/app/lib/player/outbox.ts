import { z } from "zod";

const namespace = "ryot:player:outbox:v1:";
const maxDurationMs = 604_800_000;
const maxSequence = 2_147_483_647;
const maxEntryLength = 256 * 1024;
const identifier = z.string().min(1).max(128);
const milliseconds = z.number().int().min(0).max(maxDurationMs);
const sequence = z.number().int().min(1).max(maxSequence);
const episodeKey = z
	.string()
	.regex(
		/^(?:movie|show:(?:0|[1-9]\d{0,9}):(?:0|[1-9]\d{0,9})|anime:[1-9]\d{0,9})$/,
	)
	.refine((key) =>
		key
			.split(":")
			.slice(1)
			.every((part) => Number(part) <= maxSequence),
	);

const scopeSchema = z.object({
	ownerId: identifier,
	metadataId: identifier,
	episodeKey,
	sourceId: z.string().regex(/^[A-Za-z0-9:_-]{1,128}$/),
});

const eventSchema = z
	.object({
		operation: z.literal("record"),
		sessionId: z.string().regex(/^[A-Za-z0-9-]{16,64}$/),
		seenId: identifier,
		leaseVersion: sequence,
		sequence,
		positionMs: milliseconds,
		durationMs: milliseconds.min(1),
		watchedRanges: z
			.array(z.object({ startMs: milliseconds, endMs: milliseconds }))
			.max(4096),
		release: z.boolean(),
	})
	.refine(
		(event) =>
			event.positionMs <= event.durationMs &&
			event.watchedRanges.every(
				({ startMs, endMs }) => startMs < endMs && endMs <= event.durationMs,
			),
	);

const entrySchema = z.object({ scope: scopeSchema, event: eventSchema });

export type PlayerOutboxScope = z.infer<typeof scopeSchema>;
export type PlayerRecordEvent = z.infer<typeof eventSchema>;
export type PlayerOutboxEntry = z.infer<typeof entrySchema>;
type OutboxStorage = Pick<
	Storage,
	"length" | "key" | "getItem" | "setItem" | "removeItem"
>;

function scopePrefix(scope: PlayerOutboxScope) {
	return `${namespace}${JSON.stringify(scope)}:`;
}

function entryKey(entry: PlayerOutboxEntry) {
	return `${scopePrefix(entry.scope)}${entry.event.sessionId}`;
}

function readEntry(raw: string | null, key: string): PlayerOutboxEntry | null {
	if (raw === null || raw.length > maxEntryLength) return null;
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	const result = entrySchema.safeParse(value);
	return result.success && entryKey(result.data) === key ? result.data : null;
}

/** Persist the exact record body before sending it to Ryot. */
export function savePlayerOutbox(
	storage: OutboxStorage,
	scope: PlayerOutboxScope,
	event: PlayerRecordEvent,
) {
	const entry = entrySchema.parse({ scope, event });
	const raw = JSON.stringify(entry);
	if (raw.length > maxEntryLength)
		throw new RangeError("Player outbox entry is too large");
	storage.setItem(entryKey(entry), raw);
}

/** List pending records from the current owner, work, episode and source. */
export function listPlayerOutbox(
	storage: OutboxStorage,
	scope: PlayerOutboxScope,
) {
	const prefix = scopePrefix(scopeSchema.parse(scope));
	const entries: PlayerOutboxEntry[] = [];
	for (let index = 0; index < storage.length; index++) {
		const key = storage.key(index);
		if (!key?.startsWith(prefix)) continue;
		const entry = readEntry(storage.getItem(key), key);
		if (entry) entries.push(entry);
	}
	return entries;
}

/** List pending records for an episode, including other source versions. */
export function listPlayerEpisodeOutbox(
	storage: OutboxStorage,
	scope: Pick<PlayerOutboxScope, "ownerId" | "metadataId" | "episodeKey">,
) {
	const expected = scopeSchema
		.pick({ ownerId: true, metadataId: true, episodeKey: true })
		.parse(scope);
	const entries: PlayerOutboxEntry[] = [];
	for (let index = 0; index < storage.length; index++) {
		const key = storage.key(index);
		if (!key?.startsWith(namespace)) continue;
		const entry = readEntry(storage.getItem(key), key);
		if (
			entry &&
			entry.scope.ownerId === expected.ownerId &&
			entry.scope.metadataId === expected.metadataId &&
			entry.scope.episodeKey === expected.episodeKey
		)
			entries.push(entry);
	}
	return entries;
}

/**
 * Remove only the record that was acknowledged, if it is still pending.
 * The comparison and removal are synchronous but not atomic across tabs.
 * Callers coordinating changes to the same entry across tabs need an external lock.
 */
export function removePlayerOutbox(
	storage: OutboxStorage,
	scope: PlayerOutboxScope,
	event: PlayerRecordEvent,
) {
	const expected = entrySchema.parse({ scope, event });
	const key = entryKey(expected);
	const current = readEntry(storage.getItem(key), key);
	if (!current || JSON.stringify(current) !== JSON.stringify(expected))
		return false;
	storage.removeItem(key);
	return true;
}
