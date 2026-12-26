import assert from "node:assert/strict";

import { once } from "node:events";



const base = process.env.RYOT_AUDIO_HLS_URL;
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
  item = result.Items.find(item => item.Name.startsWith("Audio HLS Proof"));
  if (!item) await delay(1000);
}
assert.ok(item, "Movie missing");
const playback = await post(`/Items/${item.Id}/PlaybackInfo`, { UserId: accounts.allowed.User.Id }, accounts.allowed.AccessToken);
const source = playback.MediaSources[0];

const tracks = source.MediaStreams.filter(stream => stream.Type === "Audio");
assert.equal(tracks.length, 2);
const hlsFiles = new Map();
for (const track of tracks) {
  const query = new URLSearchParams({ MediaSourceId: source.Id, DeviceId: "audio-proof", PlaySessionId: `audio-proof-${track.Index}`, VideoCodec: "h264", AudioCodec: "aac", AudioStreamIndex: String(track.Index), TranscodingMaxAudioChannels: "2", SegmentContainer: "ts", EnableAutoStreamCopy: "true", AllowVideoStreamCopy: "true", AllowAudioStreamCopy: "true", MinSegments: "1", SegmentLength: "4", BreakOnNonKeyFrames: "false" });
  const path = `/Videos/${item.Id}/master.m3u8?${query}`;
  const response = await request(path, { token: accounts.allowed.AccessToken });
  assert.equal(response.status, 200);
  const manifest = await response.text();
  console.log("master", manifest.replace(/(?:api_key|Token)=[^&\s]+/gi, "credential=REDACTED"));
  const variant = manifest.split(/\r?\n/).find(line => line && !line.startsWith("#"));
  assert.ok(variant);
  const variantUrl = new URL(variant, base + path);
  const variantRes = await request(variantUrl.pathname + variantUrl.search, { token: accounts.allowed.AccessToken });
  assert.equal(variantRes.status, 200);
  const playlist = await variantRes.text();
  console.log("playlist", playlist.replace(/(?:api_key|Token)=[^&\s]+/gi, "credential=REDACTED"));
  const durations = [...playlist.matchAll(/#EXTINF:([\d.]+)/g)].map(match=>Number(match[1]));
  assert.ok(Math.abs(durations.reduce((a,b)=>a+b,0)-24)<1);
  const segments = playlist.split(/\r?\n/).filter(line=>line&&!line.startsWith("#"));
  hlsFiles.set(`/track-${track.Index}.m3u8`, Buffer.from(playlist.replace(/hls1\/main\/([0-9]+)\.ts[^\r\n]*/g, (_, id) => `/track-${track.Index}-${id}.ts`)));
  for (const index of segments.keys()) {
    const segmentUrl = new URL(segments[index], variantUrl);
    const segment = await request(segmentUrl.pathname + segmentUrl.search, { token: accounts.allowed.AccessToken });
    assert.equal(segment.status, 200);
    const bytes = Buffer.from(await segment.arrayBuffer());
    hlsFiles.set(`/track-${track.Index}-${index}.ts`,bytes);
    if (![0, Math.floor(segments.length/2)].includes(index)) continue;
    const {execFileSync} = await import("node:child_process");
    const pcm = execFileSync("ffmpeg", ["-hide_banner","-loglevel","error","-i","pipe:0","-vn","-ac","1","-ar","44100","-f","s16le","pipe:1"], {input:bytes, maxBuffer:4_000_000,windowsHide:true});
    let crossings=0;
    for (let i=44102*2; i<Math.min(pcm.length,44102*6); i+=2) if(pcm.readInt16LE(i-2)<=0&&pcm.readInt16LE(i)>0) crossings++;
    const seconds=(Math.min(pcm.length,44102*6)-44102*2)/2/44100;
    const frequency=crossings/seconds;
    console.log("audio track",track.Index,"segment",index,"Hz",frequency);
    assert.ok(Math.abs(frequency-(track.Index===tracks[0].Index?440:880))<25);
  }
}

const { browser, until } = await import("./browser/support.mjs");
const { createServer: httpServer } = await import("node:http");
const {readFile} = await import("node:fs/promises");
const shaka = await readFile(new URL("../../../apps/frontend/node_modules/shaka-player/dist/shaka-player.compiled.js", import.meta.url));
const server = httpServer((req,res)=>{
  if(req.url==="/") return res.writeHead(200,{"Content-Type":"text/html"}).end('<video controls></video><script src="/shaka.js"></script>');
  if(req.url==="/shaka.js") return res.writeHead(200,{"Content-Type":"text/javascript"}).end(shaka);
  const data=hlsFiles.get(req.url);
  if(!data) return res.writeHead(404).end();
  res.writeHead(200,{"Content-Type":req.url.endsWith(".ts")?"video/mp2t":"application/vnd.apple.mpegurl"}).end(data);
});
server.listen(0,"127.0.0.1"); await once(server,"listening");
let session;
try {
  session=await browser();
  const {cdp,evaluate}=session;
  await cdp("Page.navigate",{url:`http://127.0.0.1:${server.address().port}/`});
  await until(()=>evaluate("!!window.shaka"),"Shaka not loaded");
  await evaluate("(async()=>{shaka.polyfill.installAll(); window.video=document.querySelector('video'); window.player=new shaka.Player(); await player.attach(video);})()");
  for(const track of tracks){
    await evaluate(`player.load('/track-${track.Index}.m3u8')`);
    const duration=await evaluate("video.duration");
    assert.ok(Math.abs(duration-24)<1, `duration ${duration}`);
    await evaluate("video.currentTime=12.5; video.play()");
    const position=await until(()=>evaluate("!video.seeking && video.currentTime>12.5 && video.currentTime<15 && video.readyState>=2 && video.currentTime"),"HLS absolute seek failed");
    console.log("Chrome HLS audio index",track.Index,"duration",duration,"seek",position);
    await evaluate("video.pause(); player.unload()");
  }
  await evaluate("player.destroy()");
} finally {
  await session?.close({graceful:true});
  server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
}
for(const track of tracks){
  const stopped=await request(`/Videos/ActiveEncodings?deviceId=audio-proof&playSessionId=audio-proof-${track.Index}`,{method:"DELETE",token:accounts.allowed.AccessToken});
  console.log("Stop encoding",track.Index,stopped.status);
  assert.ok(stopped.ok);
}
