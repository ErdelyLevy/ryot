import assert from "node:assert/strict";

const jellyfin = "http://127.0.0.1:19337";
const player = "http://127.0.0.1:19338";
const internal = "local-jellyfin-proof-internal-key-9271";
const admin = { username: "ryot-proof-admin", password: "Disposable admin pass 9271" };
const accounts = {
  a: { username: "ryot-proof-alpha", password: "Disposable alpha pass 9271" },
  b: { username: "ryot-proof-beta", password: "Disposable beta pass 9271" },
};
const wait = (ms = 500) => new Promise(resolve => setTimeout(resolve, ms));
const headers = 'MediaBrowser Client="Ryot Fixture", Device="Proof", DeviceId="ryot-jellyfin-proof", Version="1.0"';

async function jf(path, { method = "GET", data, token } = {}) {
  const response = await fetch(jellyfin + path, {
    method,
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: token ? `${headers}, Token="${token}"` : headers,
      ...(data ? {"Content-Type":"application/json"} : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!response.ok) {
    const error = Error(`Jellyfin ${method} ${path.split("?")[0]} returned ${response.status}: ${(await response.text()).slice(0, 1000)}`);
    error.status = response.status;
    throw error;
  }
  const payload = await response.text();
  return payload ? JSON.parse(payload) : null;
}

const auth = account => jf("/Users/AuthenticateByName", {
  method:"POST", data:{ Username: account.username, Pw: account.password },
});

async function boot() {
  let info;
  for (let i=0;i<60;i++) {
    info = await jf("/System/Info/Public").catch(() => null);
    if (info) break;
    await wait(1000);
  }
  assert.ok(info);
  if (!info.StartupWizardCompleted) {
    for (let attempt = 0; ; attempt++) {
      try {
        await jf("/Startup/Configuration", {method:"POST",data:{ UiCulture:"en-US", MetadataCountryCode:"US", PreferredMetadataLanguage:"en" }});
        break;
      } catch (error) {
        if ((error.status !== 503 && !(error instanceof TypeError) && error.name !== "TimeoutError") || attempt >= 59) throw error;
        await wait(1000);
      }
    }
    await jf("/Startup/User");
    await jf("/Startup/User",{method:"POST",data:{ Name:admin.username, Password:admin.password }});
    await jf("/Startup/RemoteAccess",{method:"POST",data:{ EnableRemoteAccess:true, EnableAutomaticPortMapping:false }});
    await jf("/Startup/Complete",{method:"POST"});
  }
  info = await jf("/System/Info/Public");
  console.log("Jellyfin runtime", info.Version ?? "unknown");
  return (await auth(admin)).AccessToken;
}

async function seed(adminToken) {
  let libraries = await jf("/Library/VirtualFolders",{token:adminToken});
  for (const [name, path, collectionType] of [["Alpha", "/media/a", "movies"], ["Beta", "/media/b", "movies"], ["Series", "/media/shows", "tvshows"]]) {
    if (libraries.some(folder => folder.Name === name)) continue;
    const query = new URLSearchParams({name,paths:path,collectionType,refreshLibrary:"false"});
    await jf("/Library/VirtualFolders?" + query, {
      method:"POST", token:adminToken,
      data:{LibraryOptions:{EnableInternetProviders:false,EnableRealtimeMonitor:false,PathInfos:[{Path:path}]}},
    });
  }
  await jf("/Library/Refresh",{method:"POST",token:adminToken});
  const list = await jf("/Users",{token:adminToken});
  libraries = await jf("/Library/VirtualFolders",{token:adminToken});
  for (const [key, account] of Object.entries(accounts)) {
    const id = list.find(user => user.Name === account.username)?.Id ??
      (await jf("/Users/New",{method:"POST",token:adminToken,data:{ Name:account.username, Password:account.password }})).Id;
    const user = await jf("/Users/" + id,{token:adminToken});
    const allowed = key === "a" ? ["Alpha","Series"] : ["Beta"];
    const folders = libraries.filter(library => allowed.includes(library.Name)).map(library => library.ItemId);
    assert.equal(folders.length,allowed.length);
    await jf(`/Users/${id}/Policy`,{method:"POST",token:adminToken,data:{
      ...user.Policy, IsAdministrator:false, EnableAllFolders:false, EnabledFolders:folders, EnableMediaPlayback:true,
    }});
  }
  for (let attempt=0;attempt<80;attempt++) {
    const result = await jf("/Items?recursive=true&includeItemTypes=Movie,Episode",{token:adminToken}).catch(() => null);
    if (result?.Items?.length >= 6) {
      console.log("Seeded two users with disjoint libraries, test movies and E4/E5");
      return;
    }
    await wait(1000);
  }
  throw Error("Jellyfin did not scan the synthetic libraries");
}

async function gateway(path, owner, { method = "GET", data, range, status = 200 } = {}) {
  const response = await fetch(player + "/v1/" + path,{
    method,
    signal: AbortSignal.timeout(15_000),
    headers:{
      "X-Player-Key":internal,"X-Ryot-User-Id":owner,
      ...(data ? {"Content-Type":"application/json"} : {}),
      ...(range ? {"Range":range} : {}),
    },
    body:data ? JSON.stringify(data) : undefined,
  });
  if (response.status !== status) {
    await response.body?.cancel();
    throw Error(`Player ${method} ${path.split("/")[0]} returned ${response.status}, expected ${status}`);
  }
  return response;
}
const request = async (path,owner,data,status=200) =>
  (await gateway(path,owner,{method:"POST",data,status})).json();

const check = process.argv[2] === "check";
let playerReady = false;
for (let attempt = 0; attempt < 60 && !playerReady; attempt++) {
  playerReady = await fetch(player + "/health").then(response => response.ok).catch(() => false);
  if (!playerReady) await wait(1000);
}
assert.ok(playerReady, "Player did not become ready");
const adminToken = await boot();
if (!check) await seed(adminToken);
const ownerA="ryot_test_alpha";
const ownerB="ryot_test_beta";
for (const [owner,key] of [[ownerA,"a"],[ownerB,"b"]]) {
  const linked = await (await gateway("link",owner)).json();
  if (check) assert.equal(linked.linked,true,"encrypted link did not persist across restart");
  if (!linked.linked) assert.equal((await request("link",owner,accounts[key])).linked,true);
}
const alpha = { metadataId:"meta_alpha", title:"Ryot Proof Alpha", year:2001, kind:"movie" };
const beta = { metadataId:"meta_beta", title:"Ryot Proof Beta", year:2002, kind:"movie" };
const adminItems = await jf("/Items?recursive=true&includeItemTypes=Movie&fields=ProviderIds&searchTerm=Ryot%20Proof%20Alpha", {token:adminToken});
const adminAlpha = adminItems.Items.find(item => item.Name.startsWith("Ryot Proof Alpha"));
assert.ok(adminAlpha);
const fullAlpha = await jf(`/Items/${adminAlpha.Id}`, {token:adminToken});
await jf(`/Items/${adminAlpha.Id}`, {method:"POST",token:adminToken,data:{...fullAlpha,ProviderIds:{...fullAlpha.ProviderIds,Tmdb:"92710001"}}});
const byId = await request("search",ownerA,{...alpha,title:"Unrelated title",providerIds:{Tmdb:"92710001"}});
assert.equal(byId.items.length,1,"provider ID should find a differently named movie");
assert.match(byId.items[0].title,/Ryot Proof Alpha/);
assert.deepEqual((await request("search",ownerB,{...alpha,title:"Unrelated title",providerIds:{Tmdb:"92710001"}})).items,[]);
const sourceA = await request("search",ownerA,alpha);
const sourceB = await request("search",ownerB,beta);
assert.equal(sourceA.items.length,1);
assert.equal(sourceB.items.length,1);
assert.deepEqual((await request("search",ownerB,alpha)).items,[]);
assert.deepEqual((await request("search",ownerA,beta)).items,[]);
const unsupported = await request("search",ownerA,{metadataId:"meta_unsupported",title:"Ryot Proof Unsupported",kind:"movie"});
assert.equal(unsupported.items.length,1);
const unsupportedResult = await gateway("play",ownerA,{method:"POST",data:{selectionId:unsupported.items[0].id},status:422});
assert.equal((await unsupportedResult.json()).code,"UNSUPPORTED_CONTAINER");
const multiple = await request("search",ownerA,{metadataId:"meta_versions",title:"Ryot Proof Variants",kind:"movie"});
assert.equal(multiple.items.length,1);
const versionList = await request("variants",ownerA,{selectionId:multiple.items[0].id});
assert.equal(versionList.variants.length,2);
const playable = versionList.variants.find(variant => variant.playable);
const incompatible = versionList.variants.find(variant => !variant.playable);
assert.ok(playable && incompatible);
assert.equal(incompatible.reason,"UNSUPPORTED_CONTAINER");
await request("variants",ownerB,{selectionId:multiple.items[0].id},404);
await request("play",ownerA,{selectionId:multiple.items[0].id,variantId:incompatible.id},422);
const chosen = await request("play",ownerA,{selectionId:multiple.items[0].id,variantId:playable.id});
assert.equal(chosen.type,"mp4");
await request("play",ownerB,{selectionId:sourceA.items[0].id},404);
const streamA = await request("play",ownerA,{selectionId:sourceA.items[0].id});
assert.equal(streamA.type,"mp4");
assert.equal(streamA.subtitles.length, 2, "external and embedded text subtitles expected");
const subtitlePaths = streamA.subtitles.map(track => `stream/${streamA.streamId}/subtitle-${track.index}.vtt`);
const subtitleContents = [];
for (const subtitle of subtitlePaths) {
  const textTrack = await gateway(subtitle,ownerA);
  assert.match(textTrack.headers.get("content-type"),/^text\/vtt/);
  subtitleContents.push(await textTrack.text());
  await (await gateway(subtitle,ownerB,{status:404})).body?.cancel();
}
assert.ok(subtitleContents.some(contents => /Synthetic subtitle/.test(contents)));
assert.ok(subtitleContents.some(contents => /Synthetic embedded subtitle/.test(contents)));
const remembered = await request("search",ownerA,{...alpha,title:"Unrelated title"});
assert.equal(remembered.items.length,1);
assert.equal(remembered.items[0].detail,"Выбирали ранее");
assert.deepEqual((await request("search",ownerB,{...alpha,title:"Unrelated title"})).items,[]);
assert.deepEqual((await request("search",ownerA,{...alpha,metadataId:"another_card",title:"Unrelated title"})).items,[]);
assert.equal((await request("validate-source",ownerA,{...alpha,sourceId:streamA.id,streamId:streamA.streamId})).valid,true);
assert.equal((await request("validate-source",ownerA,{...beta,sourceId:streamA.id,streamId:streamA.streamId})).valid,false);
const file = `stream/${streamA.streamId}/media.mp4`;
const range = await gateway(file,ownerA,{range:"bytes=0-63",status:206});
assert.match(range.headers.get("content-range"),/^bytes 0-63\//);
assert.equal((await range.arrayBuffer()).byteLength,64);
await (await gateway(file,ownerB,{range:"bytes=0-63",status:404})).body?.cancel();
const alphaUser = (await jf("/Users",{token:adminToken})).find(user => user.Name === accounts.a.username);
const policy = alphaUser.Policy;
try {
  await jf(`/Users/${alphaUser.Id}/Policy`,{method:"POST",token:adminToken,data:{...policy,EnabledFolders:[]}});
  await (await gateway(file,ownerA,{range:"bytes=0-63",status:404})).body?.cancel();
  for (const subtitle of subtitlePaths) await (await gateway(subtitle,ownerA,{status:404})).body?.cancel();
} finally {
  await jf(`/Users/${alphaUser.Id}/Policy`,{method:"POST",token:adminToken,data:policy});
}

if (process.env.RYOT_PROOF_AUDIO_ONLY === "1") {
  const audioScope = { metadataId:"meta_audio", title:"Ryot Proof Audio", year:2005, kind:"movie" };
  const found = await request("search",ownerA,audioScope);
  assert.equal(found.items.length,1);
  const direct = await request("play",ownerA,{selectionId:found.items[0].id});
  assert.equal(direct.type,"mp4");
  assert.equal(direct.audioTracks.length,2);
  const track = direct.audioTracks.find(item=>item.language === "jpn");
  assert.ok(track);
  const audioPath = `stream/${direct.streamId}/audio`;
  await (await gateway(audioPath,ownerB,{method:"POST",data:{index:track.index},status:404})).body?.cancel();
  const hls = await request(audioPath,ownerA,{index:track.index});
  assert.equal(hls.id,direct.id);
  assert.notEqual(hls.streamId,direct.streamId);
  assert.equal(hls.type,"hls");
  const manifestPath = `stream/${hls.streamId}/media.m3u8`;
  const manifest = await (await gateway(manifestPath,ownerA)).text();
  assert.match(manifest,/^#EXTM3U/);
  assert.match(manifest,/#EXT-X-ENDLIST/);
  const segmentName = manifest.split(/\r?\n/).find(line=>/^segment-\d+\.ts$/.test(line));
  assert.ok(segmentName,"Opaque HLS segment missing");
  const segmentPath = `stream/${hls.streamId}/${segmentName}`;
  const segment = await gateway(segmentPath,ownerA);
  assert.match(segment.headers.get("content-type"),/^video\/mp2t/);
  assert.ok((await segment.arrayBuffer()).byteLength>0);
  for (const route of [manifestPath,segmentPath]) await (await gateway(route,ownerB,{status:404})).body?.cancel();
  try {
    await jf(`/Users/${alphaUser.Id}/Policy`,{method:"POST",token:adminToken,data:{...policy,EnabledFolders:[]}});
    for (const route of [manifestPath,segmentPath]) await (await gateway(route,ownerA,{status:404})).body?.cancel();
  } finally {
    await jf(`/Users/${alphaUser.Id}/Policy`,{method:"POST",token:adminToken,data:policy});
  }
  await (await gateway(`stream/${hls.streamId}/stop`,ownerA,{method:"POST",data:{},status:404})).body?.cancel();
  const replacement = await request(audioPath,ownerA,{index:track.index});
  assert.equal((await request(`stream/${replacement.streamId}/stop`,ownerA,{})).stopped,true);
  console.log("PASS real Jellyfin HLS: opaque media, foreign owner and revoked access denied");
}

const e5 = { metadataId:"meta_series",title:"Ryot Proof Series",kind:"show",season:1,episode:5 };
const show = await request("search",ownerA,e5);
assert.equal(show.items.length,1);
assert.match(show.items[0].detail,/S1E5/);
assert.deepEqual((await request("search",ownerB,e5)).items,[]);
const streamE5 = await request("play",ownerA,{selectionId:show.items[0].id});
assert.equal((await request("validate-source",ownerA,{...e5,episode:4,sourceId:streamE5.id,streamId:streamE5.streamId})).valid,false);
const anonymous = await fetch(player + "/v1/link");
assert.equal(anonymous.status,403);
console.log("PASS real Jellyfin: own-library search, owner-bound selections and streams, revoked folder denied, 206 Range, E5 scope");
