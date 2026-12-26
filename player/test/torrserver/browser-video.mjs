import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { browser } from "../jellyfin/browser/support.mjs";

const port = process.env.RYOT_TORR_VIDEO_PORT;
assert.match(port || "", /^\d{1,5}$/);
const { hash } = JSON.parse(await readFile(process.env.RYOT_TORR_VIDEO_INFO, "utf8"));
assert.match(hash, /^[a-f0-9]{40}$/i);
const target = `http://127.0.0.1:${port}/stream?link=${hash}&index=1&play=1`;
const chrome = await browser();
try {
  await chrome.cdp("Browser.setPermission", { permission: { name: "loopback-network" }, setting: "granted", origin: "https://example.com" });
  await chrome.cdp("Page.navigate", { url: "https://example.com/" });
  await new Promise(resolve => setTimeout(resolve, 3000));
  assert.equal(await chrome.evaluate("location.origin"), "https://example.com");
  const range = await chrome.evaluate(`fetch(${JSON.stringify(target)}, {headers:{Authorization:'Basic '+btoa('probe:probe-pass'),Range:'bytes=0-99'},credentials:'omit'}).then(async r=>({status:r.status,length:(await r.arrayBuffer()).byteLength}), e=>({error:e.name}))`);
  assert.deepEqual(range, { status: 206, length: 100 });
  console.log("PASS browser: authenticated local video Range via fetch");
  const playback = await chrome.evaluate(`new Promise(resolve => {
    const video = document.createElement('video');
    video.muted = true;
    video.src = ${JSON.stringify(target)};
    document.body.appendChild(video);
    const timer = setTimeout(() => resolve({ok:false,reason:'timeout'}), 20000);
    video.addEventListener('loadeddata', () => { video.currentTime = 3; }, {once:true});
    video.addEventListener('seeked', () => { clearTimeout(timer); resolve({ok:video.currentTime >= 2.9}); }, {once:true});
    video.addEventListener('error', () => { clearTimeout(timer); resolve({ok:false,reason:'media error',code:video.error?.code}); }, {once:true});
    video.play().catch(() => {});
  })`);
  if (!playback.ok) throw Error(`Browser video did not start: ${JSON.stringify(playback)}`);
  console.log("PASS browser: local TorrServer video started and sought");
} finally { await chrome.close(); }
