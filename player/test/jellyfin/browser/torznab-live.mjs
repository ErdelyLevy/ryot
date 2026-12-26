import assert from "node:assert/strict";
import { browser, createCard, frontend, until } from "./support.mjs";

const { apiKey, metadataId } = await createCard("Ryot Synthetic Movie", "MOVIE");
const { cdp, evaluate, close } = await browser();
try {
  assert.equal((await cdp("Network.setCookie", {url:frontend,name:"Auth",value:apiKey,httpOnly:true,sameSite:"Lax"})).success, true);
  await cdp("Page.navigate", {url:frontend + "/media/item/" + metadataId});
  const click = label => evaluate(`(() => {const b=[...document.querySelectorAll('button')].find(x=>x.offsetParent&&!x.disabled&&(${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));if(!b)return false;b.click();return true})()`);
  await until(() => evaluate("(()=>{const tab=[...document.querySelectorAll('[role=tab]')].find(x=>x.offsetParent&&x.textContent.trim()==='Actions');if(!tab)return false;if(tab.getAttribute('aria-selected')!=='true')tab.click();return true})()"), "Actions tab missing");
  await until(() => click("Watch"), "Player button missing");
  await until(() => evaluate("document.body.innerText.includes('Public trackers and peers may see your IP address')"), "Search privacy notice missing");
  await until(() => click("Search torrents"), "Search button missing");
  await until(() => evaluate("document.body.innerText.includes('Seeders: 12')"), "Real Jackett synthetic result missing");
  assert.equal(await evaluate("document.body.innerText.includes('Ryot Synthetic Movie')"), true);
  await evaluate(`(() => {const input=[...document.querySelectorAll('input')].find(x=>x.labels && [...x.labels].some(l=>l.textContent.includes('Filter by title')));if(!input)throw Error('Filter missing');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'not present');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(() => evaluate("document.body.innerText.includes('No matching results.')"), "Filter failed");
  console.log("PASS browser: frontend and Player search real Jackett synthetic indexer");
} finally { await close(); }
