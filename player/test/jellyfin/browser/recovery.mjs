import assert from "node:assert/strict";
import { browser, createCard, frontend, gql, until } from "./support.mjs";

const { apiKey, metadataId } = await createCard("Ryot Proof Alpha", "MOVIE");
const history = async () => (await gql("query($id:String!){userMetadataDetails(metadataId:$id){response{history{id state progress}}}}", { id: metadataId }, apiKey)).userMetadataDetails.response.history;
const instances = [];
let profile;
async function openPlayer(device, first) {
  const { cdp, evaluate } = device;
  const click = label => evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.offsetParent&&!x.disabled&&(${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));if(!b)return false;b.click();return true; })()`);
  assert.equal((await cdp("Network.setCookie", {url:frontend,name:"Auth",value:apiKey,httpOnly:true,sameSite:"Lax"})).success,true);
  await cdp("Page.navigate", {url:frontend + "/media/item/" + metadataId});
  await until(() => evaluate("(()=>{const tab=[...document.querySelectorAll('[role=tab]')].find(x=>x.offsetParent&&x.textContent.trim()==='Actions');if(!tab)return false;if(tab.getAttribute('aria-selected')!=='true')tab.click();return true})()"), "Actions tab missing");
  await until(() => click("Watch"), "Player button missing");
  if (first) {
    await until(() => evaluate("!!document.querySelector('input[name=username]')"), "Jellyfin login missing");
    await evaluate("(()=>{for(const [name,value] of [['username','ryot-proof-alpha'],['password','Disposable alpha pass 9271']]){const i=document.querySelector('input[name='+name+']');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,value);i.dispatchEvent(new Event('input',{bubbles:true}))}})()");
    await until(() => click("Link account"), "Jellyfin link button missing");
  }
  await until(() => click("Select"), "Jellyfin source missing");
  await until(() => evaluate("document.querySelector('video')?.readyState >= 1"), "Video not loaded");
}
try {
  const first = await browser();
  instances.push(first);
  profile = first.profile;
  await openPlayer(first, true);
  await first.evaluate("(async()=>{const v=document.querySelector('video');v.muted=true;await v.play()})()");
  await until(() => first.evaluate("document.querySelector('video').currentTime >= 2.5"), "Playback did not progress");
  await first.evaluate("document.querySelector('video').pause()");
  const before = await until(async () => { const rows = await history(); return Number(rows[0]?.progress) >= 10 && rows[0]; }, "Initial progress missing");
  await first.evaluate("(async()=>{await document.querySelector('video').play()})()");
  await until(() => first.evaluate("document.querySelector('video').currentTime >= 5"), "Additional playback missing");
  await first.evaluate("window.proofOriginalFetch=window.fetch;window.fetch=(...args)=>{let b;try{b=JSON.parse(args[1]?.body)}catch{};return b?.operation==='record'?Promise.reject(new Error('offline proof')):window.proofOriginalFetch(...args)}");
  await first.evaluate("document.querySelector('video').pause()");
  await until(() => first.evaluate("Object.keys(localStorage).some(k=>k.startsWith('ryot:player:outbox:v1:'))"), "Unconfirmed event was not stored");
  // Keep the failed event queued while Chrome closes normally and flushes data.
  assert.equal(await first.evaluate("Object.keys(localStorage).some(k=>k.startsWith('ryot:player:outbox:v1:'))"), true, "Pending event was acknowledged before termination");
  await first.close({keepProfile:true, graceful:true});
  const second = await browser({profile});
  instances.push(second);
  await second.cdp("Page.navigate", {url: frontend + "/"});
  await until(() => second.evaluate("location.origin === " + JSON.stringify(frontend)), "Browser origin did not load");
  assert.equal(await second.evaluate("Object.keys(localStorage).some(k=>k.startsWith('ryot:player:outbox:v1:'))"), true, "Pending event did not survive browser termination");
  await openPlayer(second, false);
  const recovered = await until(async () => {const rows=await history();return Number(rows[0]?.progress)>Number(before.progress)+10 && rows[0]}, "Pending progress was not recovered");
  assert.equal(recovered.id,before.id);
  assert.equal((await history()).length,1);
  await until(() => second.evaluate("!Object.keys(localStorage).some(k=>k.startsWith('ryot:player:outbox:v1:'))"), "Acknowledged event remained in outbox");
  console.log("PASS browser: pending event recovered after browser restart");
} catch (error) {
  for (const device of instances) console.error(await device.evaluate("document.body.innerText.slice(-1200)").catch(() => ""));
  throw error;
} finally {
  for (const device of instances.reverse()) await device.close();
}
