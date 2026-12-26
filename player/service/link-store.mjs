import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function encryptionKey(value) {
	if (!value) throw new Error("Missing RYOT_PLAYER_LINK_KEY");
	const key = Buffer.from(value, /^[a-f0-9]{64}$/i.test(value) ? "hex" : "base64url");
	if (key.length !== 32) throw new Error("RYOT_PLAYER_LINK_KEY must encode 32 bytes");
	return key;
}

export function createLinkStore(directory, key, server) {
	const filename = owner => join(directory, createHash("sha256").update(owner).digest("hex") + ".json");
	const aad = owner => Buffer.from(JSON.stringify([owner, server]));
	return {
		async get(owner) {
			try {
				const data = JSON.parse(await readFile(filename(owner), "utf8"));
				if (data.version !== 1) throw new Error("Invalid link version");
				const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(data.iv, "base64url"));
				decipher.setAAD(aad(owner));
				decipher.setAuthTag(Buffer.from(data.tag, "base64url"));
				const payload = Buffer.concat([decipher.update(Buffer.from(data.body, "base64url")), decipher.final()]);
				return JSON.parse(payload.toString("utf8"));
			} catch (error) {
				if (error.code === "ENOENT") return null;
				throw error;
			}
		},
		async put(owner, account) {
			await mkdir(directory, { recursive: true, mode: 0o700 });
			const iv = randomBytes(12);
			const cipher = createCipheriv("aes-256-gcm", key, iv);
			cipher.setAAD(aad(owner));
			const body = Buffer.concat([cipher.update(JSON.stringify(account), "utf8"), cipher.final()]);
			const path = filename(owner);
			const temporary = path + "." + randomBytes(8).toString("hex");
			try {
				await writeFile(temporary, JSON.stringify({
					version: 1,
					iv: iv.toString("base64url"),
					tag: cipher.getAuthTag().toString("base64url"),
					body: body.toString("base64url"),
				}), { mode: 0o600, flag: "wx" });
				await rename(temporary, path);
			} finally {
				await rm(temporary, { force: true });
			}
		},
		remove(owner) {
			return rm(filename(owner), { force: true });
		},
	};
}
