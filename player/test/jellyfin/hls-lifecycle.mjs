import assert from "node:assert/strict";

import { once } from "node:events";



const base = process.env.RYOT_HLS_LIFECYCLE_URL;
assert.match(base ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
const header = 'MediaBrowser Client="Ryot Fixture", Device="Proof", DeviceId="audio-proof", Version="1.0"';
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
  item = result.Items.find(item => item.Name.startsWith("HLS Lifecycle Proof"));
  if (!item) await delay(1000);
}
assert.ok(item, "Movie missing");

const { createServer } = await import("node:http");
const { request: httpRequest } = await import("node:http");
const { spawn, execFileSync } = await import("node:child_process");
const { fileURLToPath } = await import("node:url");
const container = process.env.RYOT_HLS_LIFECYCLE_CONTAINER;
assert.match(container, /^ryot-hls-lifecycle-[a-f0-9]{12}$/);
let failStops = false, delaySegment = false, abortedSegments = 0, failedStops = 0, successfulStops = 0;
const proxy = createServer((incoming, outgoing) => {
  const target = new URL(incoming.url, base);
  const stop = incoming.method === "DELETE" && target.pathname === "/Videos/ActiveEncodings";
  if (stop && failStops) { failedStops++; return outgoing.destroy(); }
  const delayed = delaySegment && /\/hls1\/main\/\d+\.ts$/.test(target.pathname);
  const upstream = httpRequest(target, { method: incoming.method, headers: { ...incoming.headers, host: target.host } }, response => {
    if (stop && response.statusCode === 204) successfulStops++;
    if (delayed) response.pause();
    const forward = () => { if (outgoing.destroyed) return response.destroy(); outgoing.writeHead(response.statusCode, response.headers); response.pipe(outgoing); response.resume(); };
    if (delayed) {
      const timer = setTimeout(forward, 10_000);
      outgoing.once("close", () => { clearTimeout(timer); if (!outgoing.writableEnded) response.destroy(); });
    } else forward();
  });
  upstream.on("error", () => { if (!outgoing.destroyed) outgoing.destroy(); });
  outgoing.once("close", () => { if (!outgoing.writableEnded) { if (delayed) abortedSegments++; upstream.destroy(); } });
  incoming.pipe(upstream);
});
proxy.listen(0,"127.0.0.1"); await once(proxy,"listening");
const proxyBase = `http://127.0.0.1:${proxy.address().port}`;
const reserve = createServer(); reserve.listen(0,"127.0.0.1"); await once(reserve,"listening");
const playerPort=reserve.address().port; await new Promise(resolve=>reserve.close(resolve));
const playerBase=`http://127.0.0.1:${playerPort}`;
const internalKey="test-hls-lifecycle-internal-key-9271";
const child=spawn(process.execPath,[fileURLToPath(new URL("../../service/server.mjs",import.meta.url))],{env:{...process.env,HOST:"127.0.0.1",PORT:String(playerPort),JELLYFIN_URL:proxyBase,RYOT_PLAYER_INTERNAL_KEY:internalKey,RYOT_PLAYER_LINK_KEY:"ab".repeat(32),RYOT_PLAYER_DATA_DIR:process.env.RYOT_HLS_LIFECYCLE_DATA,TORZNAB_URL:"",TORZNAB_API_KEY:""},stdio:"inherit",windowsHide:true});
const owner="lifecycle-owner";
const authHeaders={"X-Player-Key":internalKey,"X-Ryot-User-Id":owner};
async function player(path,data,signal=AbortSignal.timeout(30_000)){
  return fetch(playerBase+"/v1/"+path,{method:data===undefined?"GET":"POST",headers:{...authHeaders,...(data===undefined?{}:{"Content-Type":"application/json"})},body:data===undefined?undefined:JSON.stringify(data),signal});
}
async function expect(path,data,status=200){const reply=await player(path,data);assert.equal(reply.status,status,path.split("/")[0]);return reply;}
function encoderPids(){
  const output=execFileSync("docker",["top",container,"-eo","pid,comm,args"],{encoding:"utf8",windowsHide:true});
  return output.split(/\r?\n/).flatMap(line=>{const match=/^\s*(\d+)\s+ffmpeg\s+/.exec(line);return match&&line.includes("HLS Lifecycle Proof")?[Number(match[1])]:[]});
}
async function poll(load,timeout){const started=Date.now(); for(;;){const value=await load();if(value)return {value,ms:Date.now()-started};if(Date.now()-started>=timeout)return null;await delay(100);}}
try {
  assert.ok(await poll(()=>fetch(playerBase+"/health").then(r=>r.ok).catch(()=>false),30_000));
  await expect("link",{username:"allowed",password:"Disposable allowed password 9271"});
  const found=await (await expect("search",{metadataId:"lifecycle",title:"HLS Lifecycle Proof",year:2001,kind:"movie"})).json();
  assert.equal(found.items.length,1);
  const direct=await(await expect("play",{selectionId:found.items[0].id})).json();
  assert.equal(direct.audioTracks.length,2);
  const select=`stream/${direct.streamId}/audio`;
  const audio={index:direct.audioTracks[1].index};
  const selected=await(await expect(select,audio)).json();
  const active=`stream/${selected.streamId}`;
  const playlist=await(await expect(`${active}/media.m3u8`)).text();
  console.log("Long playlist segments",playlist.split(/\r?\n/).filter(line=>line.endsWith(".ts")).length);
  delaySegment=true;
  const cancellation=new AbortController();
  const pending=player(`${active}/segment-0.ts`,undefined,cancellation.signal).then(r=>r.arrayBuffer()).catch(()=>null);
  const seen=await poll(()=>{const pids=encoderPids();return pids.length?pids:null;},15_000);
  assert.ok(seen,"No active FFmpeg process observed before stop");
  console.log("FFmpeg PIDs before stop",seen.value,"observed after ms",seen.ms);
  cancellation.abort();
  await pending;
  const observedAbort=await poll(()=>abortedSegments>0,5_000);
  assert.ok(observedAbort,"Client segment abort did not propagate to test proxy");
  console.log("Client abort propagated to upstream request within ms",observedAbort.ms);
  const stillActive=encoderPids();
  console.log("FFmpeg after individual segment abort",stillActive);
  delaySegment=false;
  const beforeStop=encoderPids();
  assert.ok(beforeStop.some(pid=>seen.value.includes(pid)),"Encoder finished before explicit stop; process termination unproven");
  const start=Date.now();
  await expect(`${active}/stop`,{});
  const stopped=await poll(()=>seen.value.every(pid=>!encoderPids().includes(pid)),10_000);
  assert.ok(stopped,"FFmpeg PID remained after explicit stop");
  console.log("PASS active FFmpeg stopped",Date.now()-start,"ms");
  await expect(`${active}/media.m3u8`,undefined,404);
  if (process.env.RYOT_HLS_LIFECYCLE_ABORT_ONLY !== "1") {
  const first=await(await expect(select,audio)).json();
  const second=await(await expect(select,{index:direct.audioTracks[0].index})).json();
  await expect(select,audio,429);
  failStops=true;
  await expect(`stream/${first.streamId}/stop`,{},503);
  assert.ok(failedStops>0);
  await expect(select,audio,429);
  failStops=false;
  const restored=await poll(async()=>{const r=await player(select,audio);if(r.status===429){await r.body?.cancel();return null;}assert.equal(r.status,200);return r.json();},130_000);
  assert.ok(restored,"Failed stop reservation not recovered after network restored");
  console.log("PASS failed stop quota retained then recovered after ms",restored.ms,"successful upstream stops",successfulStops);
  await expect(`stream/${second.streamId}/stop`,{});
  await expect(`stream/${restored.value.streamId}/stop`,{});
  }
} finally {
  if(child.exitCode===null){const exited=once(child,"exit");child.kill();await exited;}
  proxy.closeAllConnections();await new Promise(resolve=>proxy.close(resolve));
}
