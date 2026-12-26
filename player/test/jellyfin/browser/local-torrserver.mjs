import assert from "node:assert/strict";
import { browser, createCard, frontend, until } from "./support.mjs";

const { apiKey, metadataId } = await createCard("Proof Local Setup", "MOVIE");
const { cdp, evaluate, close } = await browser();
try {
  assert.equal((await cdp("Network.setCookie", { url: frontend, name: "Auth", value: apiKey, httpOnly: true, sameSite: "Lax" })).success, true);
  await cdp("Page.navigate", { url: `${frontend}/media/item/${metadataId}` });
  const click = label => evaluate(`(() => {const button=[...document.querySelectorAll('button')].find(x=>x.offsetParent&&!x.disabled&&(${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));if(!button)return false;button.click();return true})()`);
  await until(() => evaluate("(()=>{const tab=[...document.querySelectorAll('[role=tab]')].find(x=>x.offsetParent&&x.textContent.trim()==='Actions');if(!tab)return false;if(tab.getAttribute('aria-selected')!=='true')tab.click();return true})()"), "Actions tab missing");
  await until(() => click("Watch"), "Player button missing");
  await until(() => click("Set up TorrServer"), "Local setup missing");
  await until(() => evaluate("document.body.innerText.includes('Download accs.db')"), "Setup instructions missing");
  await evaluate(`(() => {
    window.__localCalls = [];
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (typeof input !== 'string' || !input.startsWith('http://127.0.0.1:')) return original(input, init);
      window.__localCalls.push({url: input, options: init});
      return Promise.resolve(new Response(null, {status: init.headers.Authorization ? 200 : 401}));
    };
    URL.createObjectURL = blob => { window.__config = blob.text(); return 'blob:fixture'; };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function() {};
  })()`);
  const enter = (label, value) => evaluate(`(() => {const input=[...document.querySelectorAll('input')].find(x=>x.labels&&[...x.labels].some(l=>l.textContent.includes(${JSON.stringify(label)}))); if(!input) throw Error('Input missing'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await enter("TorrServer username", "test-user");
  await enter("TorrServer password", "test-password");
  await until(() => click("Download accs.db"), "Download button missing");
  assert.deepEqual(JSON.parse(await evaluate("window.__config")), { "test-user": "test-password" });
  await until(() => click("Check connection"), "Check button missing");
  await until(() => evaluate("document.body.innerText.includes('TorrServer connected')"), "Connection result missing");
  const calls = await evaluate("window.__localCalls.map(({url,options})=>({url,credentials:options.credentials,auth:!!options.headers.Authorization}))");
  assert.deepEqual(calls, [
    {url:"http://127.0.0.1:8090/torrents",credentials:"omit",auth:false},
    {url:"http://127.0.0.1:8090/torrents",credentials:"omit",auth:true},
  ]);
  assert.equal(await evaluate("[...document.querySelectorAll('input')].find(x=>x.type==='password').value"), "");
  console.log("PASS browser: local TorrServer setup and connection check (mocked service)");
} finally { await close(); }
