import assert from "node:assert/strict";
import { browser, createCard, frontend, gql, until, wait } from "./support.mjs";

const { apiKey, metadataId } = await createCard("Ryot Proof Series", "SHOW", {
  showSpecifics: { seasons: [{ id: 1, seasonNumber: 1, name: "Season 1", backdropImages: [], posterImages: [],
    episodes: [4,5].map(episodeNumber => ({ id: episodeNumber, name: "Playback episode " + episodeNumber, episodeNumber, posterImages: [] })) }] },
});
const history = async () => (await gql("query($id:String!){userMetadataDetails(metadataId:$id){response{history{id state progress animeExtraInformation{episode} showExtraInformation{season episode}} collections{details{collectionName}}}}}", {id:metadataId}, apiKey)).userMetadataDetails.response;
const { cdp, evaluate, close } = await browser();
try {
  const click = label => evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.offsetParent && !x.disabled && (${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));
    if (!b) return false; b.click(); return true;
  })()`);
  assert.equal((await cdp("Network.setCookie", {url:frontend, name:"Auth", value:apiKey, httpOnly:true, sameSite:"Lax"})).success, true);
  await cdp("Page.navigate", {url:frontend + "/media/item/" + metadataId});

  await until(() => click("Seasons"), "Show seasons tab unavailable");
  await until(() => evaluate("(()=>{const a=[...document.querySelectorAll('a')].find(x=>x.offsetParent && x.textContent.trim()==='1. Season 1');if(!a)return false;a.click();return true})()"), "Season unavailable");
  await until(() => evaluate("(()=>{const b=[...document.querySelectorAll('[role=dialog] button')].filter(x=>x.textContent.trim()==='Watch');if(b.length!==2)return false;b[1].click();return true})()"), "Episode 5 play button missing");
  await until(() => evaluate("!!document.querySelector('input[name=username]')"), "Jellyfin login missing");
  await evaluate("(() => { for (const [name,value] of [['username','ryot-proof-alpha'],['password','Disposable alpha pass 9271']]) { const input=document.querySelector('input[name='+name+']'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value); input.dispatchEvent(new Event('input',{bubbles:true})); } })()");
  await until(() => click("Link account"), "Jellyfin link button missing");
  await until(() => click("Select"), "Jellyfin source missing");
  await until(() => evaluate("document.querySelector('video')?.readyState >= 1"), "Video not loaded");
  await evaluate("(async()=>{const v=document.querySelector('video');v.muted=true;await v.play()})()");
  await until(() => evaluate("document.querySelector('video').currentTime >= 2.5"), "Playback did not progress");

  await evaluate("document.querySelector('video').pause()");
  const partial = await until(async () => {const data=await history();return Number(data.history[0]?.progress)>=10 && data.history[0]}, "Episode progress missing");
  assert.deepEqual(partial.showExtraInformation,{season:1,episode:5});
  await evaluate("(async()=>{const v=document.querySelector('video');v.playbackRate=2;await v.play()})()");
  const completed = await until(async () => {const data=await history();return data.history[0]?.state==='COMPLETED' && data}, "Episode completion missing");
  assert.equal(completed.history.length,1);
  assert.equal(completed.history[0].id,partial.id);
  assert.deepEqual(completed.history[0].showExtraInformation,{season:1,episode:5});
  assert.ok(!completed.collections.some(item=>item.details.collectionName==='Completed'));
  console.log('PASS browser: Show S1E5 launched from episode list and completed via Jellyfin without completing series');
} catch (error) {
  console.error(await evaluate("document.body.innerText.slice(-1200)").catch(() => ""));
  throw error;
} finally {
  await close();
}
