import assert from "node:assert/strict";
import { browser, createCard, frontend, gql, until } from "./support.mjs";

const { apiKey, metadataId } = await createCard("Ryot Proof Variants", "MOVIE");
const history = async () => (await gql("query($id:String!){userMetadataDetails(metadataId:$id){response{history{id state progress}}}}", { id: metadataId }, apiKey)).userMetadataDetails.response.history;
const { cdp, evaluate, close } = await browser();
try {
  const click = label => evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.offsetParent && !x.disabled && (${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));
    if (!b) return false; b.click(); return true;
  })()`);
  assert.equal((await cdp("Network.setCookie", { url: frontend, name: "Auth", value: apiKey, httpOnly: true, sameSite: "Lax" })).success, true);
  await cdp("Page.navigate", { url: frontend + "/media/item/" + metadataId });
  await until(() => evaluate("(()=>{const tab=[...document.querySelectorAll('[role=tab]')].find(x=>x.offsetParent&&x.textContent.trim()==='Actions');if(!tab)return false;if(tab.getAttribute('aria-selected')!=='true')tab.click();return true})()"), "Actions tab missing");
  await until(() => click("Watch"), "Player button missing");
  await until(() => evaluate("!!document.querySelector('input[name=username]')"), "Jellyfin login missing");
  await evaluate("(() => { for (const [name,value] of [['username','ryot-proof-alpha'],['password','Disposable alpha pass 9271']]) { const input=document.querySelector('input[name='+name+']'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value); input.dispatchEvent(new Event('input',{bubbles:true})); } })()");
  await until(() => click("Link account"), "Jellyfin link button missing");
  await until(() => click("Select"), "Jellyfin movie missing");
  await until(() => evaluate("document.body.innerText.includes('Select a version')"), "Version selector missing");
  const state = await evaluate("(()=>{const buttons=[...document.querySelectorAll('button[aria-label^=\\\"Select version\\\"]')];return {count:buttons.length,enabled:buttons.filter(x=>!x.disabled).length,text:document.body.innerText}})()");
  assert.equal(state.count, 2);
  assert.equal(state.enabled, 1);
  assert.match(state.text, /Only MP4 containers are supported/);
  await until(() => evaluate("(()=>{const b=[...document.querySelectorAll('button[aria-label^=\\\"Select version\\\"]')].find(x=>!x.disabled);if(!b)return false;b.click();return true})()"), "Playable version missing");
  await until(() => evaluate("document.querySelector('video')?.readyState >= 1"), "Video not loaded");
  await evaluate("(async()=>{const v=document.querySelector('video');v.muted=true;await v.play()})()");
  await until(() => evaluate("document.querySelector('video').currentTime >= 2.5"), "Playback did not progress");
  await evaluate("document.querySelector('video').pause()");
  const partial = await until(async () => { const rows = await history(); return Number(rows[0]?.progress) >= 10 && rows[0]; }, "Progress missing");
  assert.equal(partial.state, "IN_PROGRESS");
  console.log("PASS browser: version selection, incompatible variant disabled, playback saved");
} catch (error) {
  console.error(await evaluate("document.body.innerText.slice(-1200)").catch(() => ""));
  throw error;
} finally {
  await close();
}
