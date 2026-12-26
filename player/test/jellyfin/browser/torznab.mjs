import assert from "node:assert/strict";
import { browser, createCard, frontend, until } from "./support.mjs";

const { apiKey, metadataId } = await createCard("Proof Search Movie", "MOVIE");
const { cdp, evaluate, close } = await browser();
try {
  const installMock = `(() => {
    const original = window.fetch;
    window.__proofSearchCalls = 0;
    window.fetch = function(input, init) {
      if (typeof input === 'string' && input === '/api/player/torznab') {
        window.__proofSearchCalls++;
        window.__proofSearchBody = JSON.parse(init.body);
        return Promise.resolve(new Response(JSON.stringify({items:[
          {id:'one',title:'Alpha release',size:1073741824,seeders:4,peers:1},
          {id:'two',title:'Beta release',size:2147483648,seeders:9,peers:2}
        ]}), {status:200, headers:{'Content-Type':'application/json'}}));
      }
      return original.call(this, input, init);
    };
  })()`;
  assert.equal((await cdp("Network.setCookie", {url:frontend,name:"Auth",value:apiKey,httpOnly:true,sameSite:"Lax"})).success, true);
  await cdp("Page.navigate", {url:frontend + "/media/item/" + metadataId});
  const click = label => evaluate(`(() => {const b=[...document.querySelectorAll('button')].find(x=>x.offsetParent&&!x.disabled&&(${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));if(!b)return false;b.click();return true})()`);
  await until(() => evaluate("(()=>{const tab=[...document.querySelectorAll('[role=tab]')].find(x=>x.offsetParent&&x.textContent.trim()==='Actions');if(!tab)return false;if(tab.getAttribute('aria-selected')!=='true')tab.click();return true})()"), "Actions tab missing");
  await until(() => click("Watch"), "Player button missing");
  await until(() => evaluate("document.body.innerText.includes('Public trackers and peers may see your IP address')"), "Search privacy notice missing");
  await evaluate(installMock);
  assert.equal(await evaluate("window.__proofSearchCalls"), 0);
  await until(() => click("Search torrents"), "Search button missing");
  await until(() => evaluate("document.body.innerText.includes('Alpha release') && document.body.innerText.includes('Beta release')"), "Search results missing");
  assert.deepEqual(await evaluate("window.__proofSearchBody"), { metadataId, episode: { kind: "movie" } });
  await evaluate(`(() => {const input=[...document.querySelectorAll('input')].find(x=>x.labels && [...x.labels].some(l=>l.textContent.includes('Filter by title')));if(!input)throw Error('Filter missing');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Beta');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(() => evaluate("document.body.innerText.includes('Beta release') && !document.body.innerText.includes('Alpha release')"), "Filter failed");
  assert.equal(await evaluate("window.__proofSearchCalls"), 1);
  console.log("PASS browser: Jackett search notice, explicit action and filtering (mocked response)");
} finally { await close(); }
