import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { browser, createCard, frontend, gql, until } from "./support.mjs";

const port = process.env.RYOT_TORR_VIDEO_PORT;
assert.match(port || "", /^\d{1,5}$/);
const fixtureInfo = JSON.parse(await readFile(process.env.RYOT_TORR_VIDEO_INFO, "utf8"));
const fixtureTorrent = await readFile(join(dirname(process.env.RYOT_TORR_VIDEO_INFO), "fixture.torrent"));
const fixtureVideo = await readFile(join(dirname(process.env.RYOT_TORR_VIDEO_INFO), "fixture.mp4"));
const authorization = `Basic ${Buffer.from("probe:probe-pass").toString("base64")}`;
const base = `http://127.0.0.1:${port}`;
function fixtureRequest(action) {
  return fetch(`${base}/torrents`, {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ action, hash: fixtureInfo.hash }),
    signal: AbortSignal.timeout(15000),
  });
}
async function preloadFixture() {
  const form = new FormData();
  form.append("file", new Blob([fixtureTorrent], { type: "application/x-bittorrent" }), "fixture.torrent");
  const uploaded = await fetch(`${base}/torrent/upload`, { method: "POST", headers: { authorization }, body: form, signal: AbortSignal.timeout(15000) });
  assert.equal(uploaded.status, 200);
  assert.equal((await uploaded.json()).hash, fixtureInfo.hash);
  const stream = await fetch(`${base}/stream?link=${fixtureInfo.hash}&index=1&play=1`, { headers: { authorization, Range: "bytes=0-99" }, signal: AbortSignal.timeout(60000) });
  assert.equal(stream.status, 206);
  assert.deepEqual(Buffer.from(await stream.arrayBuffer()), fixtureVideo.subarray(0, 100));
}
async function checkPlayback(isShow) {
const { apiKey, metadataId } = isShow
  ? await createCard("Ryot Synthetic Series", "SHOW", {
    showSpecifics: { seasons: [{ id: 1, seasonNumber: 1, name: "Season 1", backdropImages: [], posterImages: [],
      episodes: [4, 5].map(episodeNumber => ({ id: episodeNumber, name: "Playback episode " + episodeNumber, episodeNumber, posterImages: [] })) }] },
  })
  : await createCard("Ryot Synthetic Movie", "MOVIE");
const history = async () => (await gql("query($id:String!){userMetadataDetails(metadataId:$id){response{history{id state progress showExtraInformation{season episode}} collections{details{collectionName}}}}}", {id:metadataId}, apiKey)).userMetadataDetails.response;
const addRequests = new Map();
const getRequests = new Map();
const { cdp, evaluate, close } = await browser({ onEvent(event) {
  if (event.method === "Network.requestWillBeSent") {
    const { request, requestId } = event.params;
    if (request.url !== `http://127.0.0.1:${port}/torrents` || request.method !== "POST" || !request.postData) return;
    const body = JSON.parse(request.postData);
    if (body.action === "add") addRequests.set(requestId, { body });
    if (body.action === "get") getRequests.set(requestId, { body });
  }
  if (event.method === "Network.responseReceived") {
    const entry = addRequests.get(event.params.requestId) || getRequests.get(event.params.requestId);
    if (entry) entry.status = event.params.response.status;
  }
} });
try {
  await cdp("Network.enable");
  const click = label => evaluate(`(() => {const button=[...document.querySelectorAll('button')].find(x=>x.offsetParent&&!x.disabled&&(${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));if(!button)return false;button.click();return true})()`);
  const enter = (label, value) => evaluate(`(() => {const input=[...document.querySelectorAll('input')].find(x=>x.labels&&[...x.labels].some(l=>l.textContent.includes(${JSON.stringify(label)})));if(!input)throw Error('Missing input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const waitForFiles = () => until(() => evaluate("document.body.innerText.includes('fixture.mp4')"), "Torrent files missing after automatic metadata polling");
  assert.equal((await cdp("Network.setCookie", {url:frontend,name:"Auth",value:apiKey,httpOnly:true,sameSite:"Lax"})).success,true);
  await cdp("Page.navigate", {url:`${frontend}/media/item/${metadataId}`});
  if (isShow) {
    await until(() => click("Seasons"), "Show seasons tab unavailable");
    await until(() => evaluate("(()=>{const a=[...document.querySelectorAll('a')].find(x=>x.offsetParent && x.textContent.trim()==='1. Season 1');if(!a)return false;a.click();return true})()"), "Season unavailable");
    await until(() => evaluate("(()=>{const b=[...document.querySelectorAll('[role=dialog] button')].filter(x=>x.textContent.trim()==='Watch');if(b.length!==2)return false;b[1].click();return true})()"), "Episode 5 play button missing");
  } else {
    await until(() => evaluate("(()=>{const tab=[...document.querySelectorAll('[role=tab]')].find(x=>x.offsetParent&&x.textContent.trim()==='Actions');if(!tab)return false;if(tab.getAttribute('aria-selected')!=='true')tab.click();return true})()"), "Actions tab missing");
    await until(() => click("Watch"), "Player button missing");
  }
  await until(() => click("Set up TorrServer"), "Setup missing");
  await enter("Local port",port);
  await enter("TorrServer username","probe");
  await enter("TorrServer password","probe-pass");
  await until(() => click("Check connection"), "Connection button missing");
  await until(() => evaluate("document.body.innerText.includes('TorrServer connected')"), "Connection failed");
  await until(() => click("Search torrents"), "Search missing");
  await until(() => evaluate("document.body.innerText.includes('Seeders: 12')"), "Jackett result missing");
  // Reset only the synthetic torrent. Its private tracker cannot be reached
  // from the magnet, which lets the browser observe genuinely missing metadata.
  assert.equal((await fixtureRequest("rem")).status, 200);
  assert.equal((await fixtureRequest("get")).status, 404);
  await until(() => click("Show files"), "File list action missing");
  const expectedMagnet = `magnet:?xt=urn:btih:${fixtureInfo.hash}&tr=${encodeURIComponent("udp://tracker.opentrackr.org:1337/announce")}`;
  const firstAdd = await until(() => [...addRequests.values()].find(entry => entry.status === 200), "TorrServer add request did not succeed");
  assert.equal(firstAdd.body.link, expectedMagnet);
  await until(() => evaluate("document.body.innerText.includes('TorrServer is looking for peers and files')"), "Metadata waiting status not shown");
  await until(() => [...getRequests.values()].some(entry => entry.status === 200), "Initial metadata request did not succeed");
  assert.equal(await evaluate("document.body.innerText.includes('fixture.mp4')"), false);
  const pending = await fixtureRequest("get");
  assert.equal(pending.status, 200);
  assert.ok(!(await pending.json()).file_stats?.length, "Fixture metadata unexpectedly available before upload");
  const initialGetCount = getRequests.size;
  await preloadFixture();
  await waitForFiles();
  assert.ok(getRequests.size > initialGetCount, "Metadata was not requested again automatically");
  await until(() => click("Search torrents"), "Repeat search missing");
  await until(() => evaluate("!document.body.innerText.includes('fixture.mp4')"), "Old files remained after repeat search");
  await until(() => click("Show files"), "File list action missing after repeat search");
  await waitForFiles();
  await until(() => [...addRequests.values()].filter(entry => entry.status === 200).length === 2, "Repeat TorrServer add request did not succeed");
  assert.equal(addRequests.size, 2);
  for (const entry of addRequests.values()) assert.equal(entry.body.link, expectedMagnet);
  await until(() => evaluate("(() => {const button=[...document.querySelectorAll('[role=dialog] button')].find(x=>x.offsetParent&&!x.disabled&&x.textContent.trim()==='Watch');if(!button)return false;button.click();return true})()"), "File playback action missing");
  await until(() => evaluate("document.querySelector('video')?.readyState >= 1"), "Video not loaded");
  await evaluate("(async()=>{const v=document.querySelector('video');v.muted=true;await v.play()})()");
  await until(() => evaluate("document.querySelector('video').currentTime >= 2.5"), "Video did not progress");
  await evaluate("document.querySelector('video').pause()");
  const seen = await until(async () => { const data=await history();return data.history.find(entry=>Number(entry.progress)>0); }, "Ryot checkpoint missing");
  assert.ok(["IN_PROGRESS", "COMPLETED"].includes(seen.state));
  if (isShow) {
    assert.deepEqual(seen.showExtraInformation, { season: 1, episode: 5 });
    const data = await history();
    assert.equal(data.history.length, 1);
    assert.ok(!data.collections.some(item=>item.details.collectionName==='Completed'));
  }
  console.log(`PASS browser: real Jackett and local TorrServer selection, playback and Ryot checkpoint (${isShow ? "Show S1E5 only" : "Movie"})`);
} catch (error) {
  console.error(await evaluate("document.body.innerText.slice(-1200)").catch(()=>""));
  throw error;
} finally { await close(); }
}

await checkPlayback(false);
await checkPlayback(true);
