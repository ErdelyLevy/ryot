import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { browser, createCard, frontend, gql, until } from "./support.mjs";

const project = process.env.RYOT_PROOF_JELLYFIN_PROJECT;
assert.match(project ?? "", /^ryot-player-test-[a-f0-9]{12}$/);
const compose = fileURLToPath(new URL("../compose.yaml", import.meta.url));
const playerUrl = "http://127.0.0.1:19338";
function playerCommand(command) {
  execFileSync("docker", ["compose", "--project-name", project, "-f", compose, command, "player"], {stdio:"ignore",windowsHide:true});
}
async function playerReady() {
  return fetch(`${playerUrl}/health`, { signal: AbortSignal.timeout(1000) }).then(response => response.ok).catch(() => false);
}
const { apiKey, metadataId } = await createCard("Ryot Proof Alpha", "MOVIE");
const history = async () => (await gql("query($id:String!){userMetadataDetails(metadataId:$id){response{history{id state progress}}}}", { id: metadataId }, apiKey)).userMetadataDetails.response.history;
const { cdp, evaluate, close } = await browser();
try {
  const click = label => evaluate(`(() => {const b=[...document.querySelectorAll('button')].find(x=>x.offsetParent&&!x.disabled&&(${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));if(!b)return false;b.click();return true})()`);
  assert.equal((await cdp("Network.setCookie", {url:frontend,name:"Auth",value:apiKey,httpOnly:true,sameSite:"Lax"})).success,true);
  await cdp("Page.navigate", {url:frontend + "/media/item/" + metadataId});
  await until(() => evaluate("(()=>{const tab=[...document.querySelectorAll('[role=tab]')].find(x=>x.offsetParent&&x.textContent.trim()==='Actions');if(!tab)return false;if(tab.getAttribute('aria-selected')!=='true')tab.click();return true})()"), "Actions tab missing");
  await until(() => click("Watch"), "Player button missing");
  await until(() => evaluate("!!document.querySelector('input[name=username]')"), "Jellyfin login missing");
  await evaluate("(()=>{for(const [name,value] of [['username','ryot-proof-alpha'],['password','Disposable alpha pass 9271']]){const i=document.querySelector('input[name='+name+']');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,value);i.dispatchEvent(new Event('input',{bubbles:true}))}})()");
  await until(() => click("Link account"), "Jellyfin link button missing");
  await until(() => click("Select"), "Jellyfin source missing");
  await until(() => evaluate("document.querySelector('video')?.readyState >= 1"), "Video not loaded");
  await evaluate("(async()=>{const v=document.querySelector('video');v.muted=true;await v.play()})()");
  await until(() => evaluate("document.querySelector('video').currentTime >= 2.5"), "Playback did not progress");
  await evaluate("document.querySelector('video').pause()");
  const before = await until(async () => { const rows=await history();return Number(rows[0]?.progress)>=10 && rows[0] }, "Initial progress missing");
  await evaluate("(async()=>{await document.querySelector('video').play()})()");
  await until(() => evaluate("document.querySelector('video').currentTime >= 5"), "Additional playback missing");
  await evaluate("window.proofOriginalFetch=window.fetch;window.fetch=(...args)=>{let b;try{b=JSON.parse(args[1]?.body)}catch{};return b?.operation==='record'?Promise.reject(new Error('offline proof')):window.proofOriginalFetch(...args)}");
  await until(() => click("Choose source"), "Source button missing");
  await until(() => evaluate("document.body.innerText.includes('Save not confirmed')"), "Missing failed save warning");
  const pausedAt = await evaluate("document.querySelector('video').currentTime");
  await evaluate("window.fetch=window.proofOriginalFetch");
  // Force the recovery request to run while the disposable service is down.
  playerCommand("stop");
  await until(async () => !(await playerReady()), "Player did not stop");
  await until(() => click("Restore source"), "Renewal button missing");
  await until(() => evaluate("[...document.querySelectorAll('button')].some(b=>b.offsetParent && b.textContent.trim()==='Retry connection')"), "Offline renewal did not offer link retry");
  playerCommand("start");
  await until(playerReady, "Player did not become ready after restart");
  await until(() => click("Retry connection"), "Renewal link retry missing");
  let retriedSearch = false;
  await until(async () => {
    if (await evaluate("(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.offsetParent&&!x.disabled&&(x.getAttribute('aria-label')||'').startsWith('Select Ryot Proof Alpha'));if(!b)return false;b.click();return true})()")) return true;
    if (!retriedSearch && await evaluate("document.body.innerText.includes('The Jellyfin request failed')")) retriedSearch = await click("Retry search");
    return false;
  }, "Renewal source missing after Player readiness and link retry");
  await until(() => evaluate("document.querySelector('video')?.readyState >= 1"), "Renewed video not loaded");
  const restored = await until(() => evaluate("document.querySelector('video')?.currentTime || 0"), "Renewed position missing");
  assert.ok(Math.abs(restored-pausedAt)<0.6, `Renewed position ${restored}, expected ${pausedAt}`);
  const recovered = await until(async () => {const rows=await history();return Number(rows[0]?.progress)>Number(before.progress)+10 && rows[0]}, "Pending progress not recovered");
  assert.equal(recovered.id,before.id);
  console.log("PASS browser: renewed source retained position and saved pending progress");
} catch (error) {
  console.error(await evaluate("document.body.innerText.slice(-1200)").catch(() => ""));
  throw error;
} finally {
  await close();
}
