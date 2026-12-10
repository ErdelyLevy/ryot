import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const path = process.argv[2] ?? "tmp/wheel-owner-audit/snapshot.json";
const snapshot = JSON.parse(readFileSync(resolve(path), "utf8"));
const kinds = ["presets", "history", "virtual_collections"];
const hashPattern = /^[0-9a-f]{32}$/;
const aliases = new Map();
const conflicts = new Set();

function verifyRows(rows) {
	if (!Array.isArray(rows) || rows.some((row) => !hashPattern.test(row.id))) {
		throw new Error("Invalid snapshot rows");
	}
	if (new Set(rows.map((row) => row.id)).size !== rows.length) {
		throw new Error("Duplicate snapshot identifiers");
	}
}

verifyRows(snapshot.users);
for (const kind of kinds) verifyRows(snapshot[kind]);
for (const user of snapshot.users) {
	for (const key of new Set([user.id, user.oidc].filter(Boolean))) {
		if (!hashPattern.test(key)) throw new Error("Invalid account alias");
		if (!aliases.has(key)) aliases.set(key, new Set());
		aliases.get(key).add(user.id);
	}
}
for (const ids of aliases.values()) {
	if (ids.size > 1) for (const id of ids) conflicts.add(id);
}

function resolveOwner(row) {
	if (row.owner === null || row.owner_blank) return null;
	if (!hashPattern.test(row.owner)) throw new Error("Invalid owner");
	const matches = aliases.get(row.owner);
	if (!matches || matches.size !== 1) return null;
	const candidate = matches.values().next().value;
	return conflicts.has(candidate) ? null : candidate;
}

function simulate(rowsByKind) {
	const changes = Object.fromEntries(kinds.map((kind) => [kind, 0]));
	for (const kind of kinds) {
		for (const row of rowsByKind[kind]) {
			const target = resolveTarget(kind, row, rowsByKind);
			if (!target || target === row.owner || (kind === "presets" && row.empty)) continue;
			row.owner = target;
			changes[kind]++;
		}
	}
	return changes;
}

function resolveTarget(kind, row, rowsByKind) {
	if (kind === "history" && row.owner === null && row.preset_id) {
		const preset = rowsByKind.presets.find((candidate) => candidate.id === row.preset_id);
		return preset ? resolveOwner(preset) : null;
	}
	return resolveOwner(row);
}

function withoutOwner(row) {
	const { owner: _owner, ...other } = row;
	return JSON.stringify(other);
}

const trial = structuredClone(snapshot);
const changes = simulate(trial);
const repeated = simulate(trial);
if (Object.values(repeated).some((count) => count !== 0)) {
	throw new Error("Owner simulation is not idempotent");
}
for (const kind of kinds) {
	for (let i = 0; i < snapshot[kind].length; i++) {
		const original = snapshot[kind][i];
		const result = trial[kind][i];
		if (withoutOwner(original) !== withoutOwner(result)) {
			throw new Error("Snapshot content or relationships changed");
		}
		if ((!resolveTarget(kind, original, snapshot) || (kind === "presets" && original.empty)) && original.owner !== result.owner) {
			throw new Error("Excluded owner changed");
		}
	}
}
const presets = new Set(snapshot.presets.map((row) => row.id));
const history = new Set(snapshot.history.map((row) => row.id));
const collections = new Set(snapshot.virtual_collections.map((row) => row.id));
const missingPresets = snapshot.history.filter((row) => row.preset_id && !presets.has(row.preset_id)).length;
const missingBaseHistory = snapshot.history.filter((row) => row.base_history_id && !history.has(row.base_history_id)).length;
const missingCollections = snapshot.presets.flatMap((row) => row.virtual_ids).filter((id) => !collections.has(id)).length;
process.stdout.write(`${JSON.stringify({ changes, repeated, missingPresets, missingBaseHistory, missingCollections, conflictingAccounts: conflicts.size }, null, 2)}\n`);
