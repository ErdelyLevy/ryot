import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const base = process.env.RYOT_SUBTITLE_PROOF_URL;
assert.match(base ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
const header = 'MediaBrowser Client="Ryot Fixture", Device="Proof", DeviceId="subtitle-proof", Version="1.0"';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function request(path, { method = "GET", token, data } = {}) {
  return fetch(base + path, {
    method,
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: token ? `${header}, Token="${token}"` : header,
      ...(data ? { "Content-Type": "application/json" } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
}
async function json(path, opts) {
  const res = await request(path, opts);
  assert.ok(res.ok, `${path}: ${res.status}`);
  const body = await res.text();
  return body ? JSON.parse(body) : null;
}
const auth = (Username, Pw) => json("/Users/AuthenticateByName", { method: "POST", data: { Username, Pw } });
const post = (path, data, token) => json(path, { method: "POST", data, token });

let info;
for (let i = 0; i < 60 && !info; i++) {
  info = await json("/System/Info/Public").catch(() => null);
  if (!info) await delay(1000);
}
assert.ok(info);
assert.ok(!info.StartupWizardCompleted, "Disposable Jellyfin required");
for (let attempt = 0; ; attempt++) {
  try {
    await post("/Startup/Configuration", { UiCulture: "en-US", MetadataCountryCode: "US", PreferredMetadataLanguage: "en" });
    break;
  } catch (error) {
    if (attempt === 59) throw error;
    await delay(1000);
  }
}
await json("/Startup/User");
await post("/Startup/User", { Name: "proof-admin", Password: "Disposable admin proof 9271" });
await post("/Startup/RemoteAccess", { EnableRemoteAccess: true, EnableAutomaticPortMapping: false });
await post("/Startup/Complete");
const adminToken = (await auth("proof-admin", "Disposable admin proof 9271")).AccessToken;
info = await json("/System/Info/Public");
console.log("Jellyfin runtime", info.Version ?? "unknown");
await post("/Library/VirtualFolders?name=Proof&paths=%2Fmedia&collectionType=movies&refreshLibrary=false", {
  LibraryOptions: { EnableInternetProviders: false, EnableRealtimeMonitor: false, PathInfos: [{ Path: "/media" }] },
}, adminToken);
await post("/Library/Refresh", undefined, adminToken);
const folder = (await json("/Library/VirtualFolders", { token: adminToken })).find(folder => folder.Name === "Proof");
assert.ok(folder);
const accounts = {};
for (const name of ["allowed", "denied"]) {
  const password = `Disposable ${name} password 9271`;
  const user = await post("/Users/New", { Name: name, Password: password }, adminToken);
  await post(`/Users/${user.Id}/Policy`, {
    ...user.Policy, IsAdministrator: false, EnableAllFolders: false,
    EnabledFolders: name === "allowed" ? [folder.ItemId] : [], EnableMediaPlayback: true,
  }, adminToken);
  accounts[name] = await auth(name, password);
}
let item;
for (let i = 0; i < 60 && !item; i++) {
  const result = await json("/Items?recursive=true&includeItemTypes=Movie", { token: accounts.allowed.AccessToken });
  item = result.Items.find(item => item.Name.startsWith("Embedded Subtitle Proof"));
  if (!item) await delay(1000);
}
assert.ok(item, "Movie missing");
const playback = await post(`/Items/${item.Id}/PlaybackInfo`, { UserId: accounts.allowed.User.Id }, accounts.allowed.AccessToken);
const source = playback.MediaSources[0];
const track = source.MediaStreams.find(stream => stream.Type === "Subtitle");
assert.ok(track, "Embedded subtitle track missing");
assert.equal(track.IsExternal, false);
console.log("Embedded stream", JSON.stringify({ Codec: track.Codec, Index: track.Index, IsExternal: track.IsExternal, IsTextSubtitleStream: track.IsTextSubtitleStream, Language: track.Language, SupportsExternalStream: track.SupportsExternalStream }));
const path = `/Videos/${item.Id}/${source.Id}/Subtitles/${track.Index}/Stream.vtt`;
const subtitle = await request(path, { token: accounts.allowed.AccessToken });
const body = await subtitle.text();
assert.equal(subtitle.status, 200);
assert.match(body, /^WEBVTT/);
assert.match(body, /Synthetic embedded subtitle/);
console.log("PASS embedded subtitle VTT extraction", subtitle.headers.get("content-type"));
const denied = await request(path, { token: accounts.denied.AccessToken });
console.log("Direct Jellyfin denied-account subtitle HTTP", denied.status);
await denied.body?.cancel();
const deniedItem = await request(`/Items/${item.Id}`, { token: accounts.denied.AccessToken });
console.log("Direct Jellyfin denied-account item HTTP", deniedItem.status);
assert.equal(deniedItem.status, 404, "Disjoint library must hide the item");
await deniedItem.body?.cancel();

const reserve = createServer();
reserve.listen(0, "127.0.0.1");
await once(reserve, "listening");
const port = reserve.address().port;
await new Promise(resolve => reserve.close(resolve));
const playerBase = `http://127.0.0.1:${port}`;
const internalKey = "test-embedded-subtitle-internal-key-9271";
const child = spawn(process.execPath, [fileURLToPath(new URL("../../service/server.mjs", import.meta.url))], {
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), JELLYFIN_URL: base,
    RYOT_PLAYER_INTERNAL_KEY: internalKey, RYOT_PLAYER_LINK_KEY: "ab".repeat(32),
    RYOT_PLAYER_DATA_DIR: process.env.RYOT_SUBTITLE_PROOF_DATA,
    TORZNAB_API_KEY: "", TORZNAB_URL: "" },
  stdio: "inherit", windowsHide: true,
});
async function gateway(path, owner, data, status = 200) {
  const res = await fetch(playerBase + "/v1/" + path, {
    method: data ? "POST" : "GET",
    headers: { "X-Player-Key": internalKey, "X-Ryot-User-Id": owner, ...(data ? { "Content-Type": "application/json" } : {}) },
    signal: AbortSignal.timeout(15_000), body: data ? JSON.stringify(data) : undefined,
  });
  assert.equal(res.status, status, `${path.split("/")[0]} for ${owner}`);
  return res;
}
try {
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    if (child.exitCode !== null) throw Error("Player exited early");
    ready = await fetch(playerBase + "/health").then(r => r.ok).catch(() => false);
    if (!ready) await delay(500);
  }
  assert.ok(ready, "Player not ready");
  for (const owner of ["allowed", "denied"]) {
    const linked = await gateway("link", owner, { username: owner, password: `Disposable ${owner} password 9271` });
    assert.equal((await linked.json()).linked, true);
  }
  const search = { metadataId: "subtitle-proof", title: "Embedded Subtitle Proof", kind: "movie", year: 2001 };
  const found = await (await gateway("search", "allowed", search)).json();
  assert.equal(found.items.length, 1);
  assert.deepEqual((await (await gateway("search", "denied", search)).json()).items, []);
  const stream = await (await gateway("play", "allowed", { selectionId: found.items[0].id })).json();
  assert.ok(stream.subtitles.some(s => s.index === track.Index), "Player did not expose embedded subtitle");
  const subtitlePath = `stream/${stream.streamId}/subtitle-${track.Index}.vtt`;
  const playerSubtitle = await gateway(subtitlePath, "allowed");
  assert.match(playerSubtitle.headers.get("content-type"), /^text\/vtt/);
  assert.match(await playerSubtitle.text(), /Synthetic embedded subtitle/);
  await (await gateway(subtitlePath, "denied", undefined, 404)).body?.cancel();
  await (await gateway(`stream/${stream.streamId}/subtitle-9999.vtt`, "allowed", undefined, 404)).body?.cancel();
  const allowedUser = await json(`/Users/${accounts.allowed.User.Id}`, { token: adminToken });
  try {
    await post(`/Users/${allowedUser.Id}/Policy`, { ...allowedUser.Policy, EnabledFolders: [] }, adminToken);
    await (await gateway(subtitlePath, "allowed", undefined, 404)).body?.cancel();
  } finally {
    await post(`/Users/${allowedUser.Id}/Policy`, allowedUser.Policy, adminToken);
  }
  console.log("PASS Player embedded VTT, foreign owner, unlisted index and revoked folder denied");
} finally {
  if (child.exitCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
}
