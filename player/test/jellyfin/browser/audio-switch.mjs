import assert from "node:assert/strict";
import { browser, createCard, frontend, gql, until } from "./support.mjs";

const { apiKey, metadataId } = await createCard("Ryot Proof Audio", "MOVIE");
const history = async () => (await gql("query($id:String!){userMetadataDetails(metadataId:$id){response{history{id state progress}}}}", { id: metadataId }, apiKey)).userMetadataDetails.response.history;
const checkpoint = async sourceId => (await gql("query($key:PlayerPlaybackKeyInput!){playerPlaybackCheckpoint(key:$key){seenId sourceId positionMs durationMs watchedRanges{startMs endMs}}}", { key: { metadataId, sourceId } }, apiKey)).playerPlaybackCheckpoint;
const network = [];
const { cdp, evaluate, close } = await browser({ onEvent: event => {
  if (event.method === "Network.responseReceived") network.push(event.params);
} });
try {
  const click = label => evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.offsetParent&&!x.disabled&&(${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));if(!b)return false;b.click();return true})()`);
  await cdp("Network.enable");
  assert.equal((await cdp("Network.setCookie", { url: frontend, name: "Auth", value: apiKey, httpOnly: true, sameSite: "Lax" })).success, true);
  await cdp("Page.navigate", { url: frontend + "/media/item/" + metadataId });
  await until(() => evaluate("(()=>{const tab=[...document.querySelectorAll('[role=tab]')].find(x=>x.offsetParent&&x.textContent.trim()==='Actions');if(!tab)return false;if(tab.getAttribute('aria-selected')!=='true')tab.click();return true})()"), "Actions tab missing");
  await until(() => click("Watch"), "Player button missing");
  await until(() => evaluate("!!document.querySelector('input[name=username]')"), "Jellyfin login missing");
  await evaluate("(()=>{for(const[name,value]of[['username','ryot-proof-alpha'],['password','Disposable alpha pass 9271']]){const i=document.querySelector('input[name='+name+']');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,value);i.dispatchEvent(new Event('input',{bubbles:true}));}})()");
  await until(() => click("Link account"), "Jellyfin link button missing");
  await until(() => click("Select"), "Jellyfin source missing");
  await until(() => evaluate("document.querySelector('video')?.readyState >=1"), "Original video not loaded");
  const initialResponse = network.find(event => new URL(event.response.url).pathname === "/api/player/jellyfin/play" && event.response.status === 200);
  assert.ok(initialResponse, "Initial source response missing");
  const { body, base64Encoded } = await cdp("Network.getResponseBody", { requestId: initialResponse.requestId });
  const initial = JSON.parse(base64Encoded ? Buffer.from(body, "base64").toString() : body);
  const sourceId = initial.id;
  assert.ok(sourceId);
  const attachAudio = async () => evaluate(`(async()=>{const v=document.querySelector('video');window.proofContext??=new AudioContext();window.proofAudio??=new WeakMap();if(!proofAudio.has(v)){const analyser=proofContext.createAnalyser();analyser.fftSize=4096;proofContext.createMediaElementSource(v).connect(analyser);proofAudio.set(v,analyser);}window.proofAnalyser=proofAudio.get(v);await proofContext.resume();await v.play()})()`);
  const tone = () => evaluate(`(()=>{const bins=new Float32Array(proofAnalyser.frequencyBinCount);proofAnalyser.getFloatFrequencyData(bins);const peak=f=>Math.max(...Array.from(bins).slice(Math.round(f/proofContext.sampleRate*proofAnalyser.fftSize)-2,Math.round(f/proofContext.sampleRate*proofAnalyser.fftSize)+3));return {low:peak(440),high:peak(880)}})()`);
  const expectTone = (wanted, other) => until(async () => { const result = await tone(); return result[wanted] > -70 && result[wanted] > result[other] + 8 && result; }, `${wanted} audio tone missing`);
  await attachAudio();
  await expectTone("low", "high");
  await until(() => evaluate("document.querySelector('video').currentTime >=5"), "Original playback did not reach 5 seconds");
  const before = await evaluate("(()=>{const v=document.querySelector('video');v.pause();return {position:v.currentTime,duration:v.duration}})()");
  const original = await until(async () => { const saved = await checkpoint(sourceId); return saved?.positionMs >= 4500 && saved; }, "Original checkpoint missing");
  assert.ok(Math.abs(before.duration - 24) < 1);
  const audioSelectPoint = () => evaluate(`(()=>{const label=[...document.querySelectorAll('label')].find(l=>l.textContent.trim()==='Audio track');const input=label?.control;if(!input||input.disabled)return false;input.scrollIntoView({block:'center'});const r=input.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const mouseClick = async point => {
    await cdp("Input.dispatchMouseEvent", {type:"mousePressed",button:"left",clickCount:1,...point});
    await cdp("Input.dispatchMouseEvent", {type:"mouseReleased",button:"left",clickCount:1,...point});
  };
  const changeAudio = async language => {
    await mouseClick(await until(audioSelectPoint,"Audio selector unavailable"));
    const option = await until(() => evaluate(`(()=>{const option=[...document.querySelectorAll('[role=option]')].find(x=>x.getBoundingClientRect().width>0&&x.getBoundingClientRect().height>0&&x.textContent.toUpperCase().includes(${JSON.stringify(language)}));if(!option)return false;const r=option.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`), `${language} option missing`);
    await mouseClick(option);
  };
  await evaluate("(()=>{window.proofOriginalVideo=document.querySelector('video');return true})()");
  await changeAudio("JPN");
  const switchedResponse = await until(() => network.find(event => new URL(event.response.url).pathname === `/api/player/jellyfin/stream/${initial.streamId}/audio` && event.response.status === 200), "Audio selection response missing");
  const audioBody = await cdp("Network.getResponseBody", { requestId: switchedResponse.requestId });
  const next = JSON.parse(audioBody.base64Encoded ? Buffer.from(audioBody.body,"base64").toString() : audioBody.body);
  assert.equal(next.id, sourceId);
  assert.notEqual(next.streamId, initial.streamId);
  const switched = await until(() => evaluate(`(()=>{const v=document.querySelector('video');return v!==proofOriginalVideo&&v?.readyState>=1&&!v.seeking&&Math.abs(v.currentTime-${before.position})<0.6&&v.paused&&{position:v.currentTime,duration:v.duration}})()`), "Audio switch did not restore paused position");
  assert.ok(Math.abs(switched.duration - before.duration) <= 1);
  await attachAudio();
  await expectTone("high", "low");
  await until(() => evaluate(`document.querySelector('video').currentTime >= ${before.position + 2}`), "Second track playback did not advance");
  const after = await evaluate("(()=>{const v=document.querySelector('video');v.pause();return v.currentTime})()");
  const saved = await until(async () => { const value = await checkpoint(sourceId); return value?.positionMs >= (after-0.8)*1000 && value; }, "Switched checkpoint missing");
  assert.equal(saved.seenId, original.seenId);
  assert.equal(saved.sourceId, original.sourceId);
  assert.ok(Math.abs(saved.positionMs - after*1000) < 900);
  assert.equal(saved.durationMs, original.durationMs);
  const entries = await history();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, original.seenId);
  assert.equal(entries[0].state, "IN_PROGRESS");
  assert.ok(network.some(event => new URL(event.response.url).pathname === `/api/player/jellyfin/stream/${next.streamId}/media.m3u8` && event.response.status === 200), "HLS manifest not requested");
  assert.ok(network.some(event => new URL(event.response.url).pathname.startsWith(`/api/player/jellyfin/stream/${next.streamId}/segment-`) && event.response.status === 200), "HLS segment not requested");
  await evaluate("(()=>{window.proofPreviousVideo=document.querySelector('video');return true})()");
  await changeAudio("ENG");
  const reverseResponse = await until(() => network.find(event => new URL(event.response.url).pathname === `/api/player/jellyfin/stream/${next.streamId}/audio` && event.response.status === 200), "Reverse audio selection response missing");
  const reverseBody = await cdp("Network.getResponseBody", { requestId: reverseResponse.requestId });
  const reverse = JSON.parse(reverseBody.base64Encoded ? Buffer.from(reverseBody.body,"base64").toString() : reverseBody.body);
  assert.equal(reverse.id,sourceId);
  assert.notEqual(reverse.streamId,next.streamId);
  await until(() => evaluate(`(()=>{const v=document.querySelector('video');return v!==proofPreviousVideo&&v?.readyState>=1&&!v.seeking&&Math.abs(v.currentTime-${after})<0.6&&v.paused})()`), "Reverse switch did not restore position");
  await until(() => network.some(event => new URL(event.response.url).pathname === `/api/player/jellyfin/stream/${next.streamId}/stop` && event.response.status === 200), "Previous HLS session stop missing");
  await attachAudio();
  await expectTone("low","high");
  await evaluate("document.querySelector('video').pause()");
  assert.equal((await checkpoint(sourceId)).seenId, original.seenId);
  assert.equal((await history()).length,1);
  for (const event of network) {
    const url = new URL(event.response.url);
    if (url.pathname.includes("/api/player/jellyfin/stream/")) {
      assert.equal(url.origin, frontend);
      assert.equal(url.search, "");
    }
  }
  await cdp("Input.dispatchKeyEvent", {type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
  await cdp("Input.dispatchKeyEvent", {type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
  await until(() => network.some(event => new URL(event.response.url).pathname === `/api/player/jellyfin/stream/${reverse.streamId}/stop` && event.response.status === 200), "HLS stream stop missing after closing");
  console.log("PASS browser: AAC track changed 440 → 880 → 440 Hz, timeline and same checkpoint preserved");
} catch (error) {
  console.error(await evaluate("document.body.innerText.slice(-1200)").catch(()=>""));
  throw error;
} finally {
  await close({ graceful: true });
}
