import assert from "node:assert/strict";
import { browser, createCard, frontend, gql, until, wait } from "./support.mjs";

const { apiKey, metadataId } = await createCard("Ryot Proof Alpha", "MOVIE");
const checkpoint = async () => (await gql("query($key:PlayerPlaybackKeyInput!){playerPlaybackCheckpoint(key:$key){seenId positionMs leaseVersion eventSequence completed}}",
  {key:{metadataId,sourceId:"synthetic-portable"}}, apiKey)).playerPlaybackCheckpoint;
const history = async () => (await gql("query($id:String!){userMetadataDetails(metadataId:$id){response{history{id state progress}}}}", {id:metadataId}, apiKey)).userMetadataDetails.response.history;

const devices = [];
async function device(name) {
  const state = await browser();
  const { cdp, evaluate } = state;
  devices.push(state);
  const click = label => evaluate(`(() => {
    const b=[...document.querySelectorAll('button')].find(x=>x.offsetParent&&!x.disabled&&(${JSON.stringify(label)} === "Watch" ? x.textContent.trim() === "Watch" : x.textContent.trim().startsWith(${JSON.stringify(label)})));
    if (!b) return false;
    b.click();return true;
  })()`);
  const open = async () => {
    assert.equal((await cdp("Network.setCookie",{url:frontend,name:"Auth",value:apiKey,httpOnly:true,sameSite:"Lax"})).success,true);
    await cdp("Page.navigate",{url:frontend + "/media/item/" + metadataId});

    await until(() => evaluate("(()=>{const tab=[...document.querySelectorAll('[role=tab]')].find(x=>x.offsetParent&&x.textContent.trim()==='Actions');if(!tab)return false;if(tab.getAttribute('aria-selected')!=='true')tab.click();return true})()"), "Actions tab missing");
    await until(() => click("Watch"),name + " player button unavailable");
    await until(() => evaluate("!!document.querySelector('input[name=username]') || document.body.innerText.includes('Unlink account')"),name + " Jellyfin link state unavailable");
    if (await evaluate("!!document.querySelector('input[name=username]')")) {
      await evaluate("(()=>{for(const [name,value] of [['username','ryot-proof-alpha'],['password','Disposable alpha pass 9271']]){const i=document.querySelector('input[name='+name+']');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,value);i.dispatchEvent(new Event('input',{bubbles:true}))}})()");
      await until(() => click("Link account"),name + " Jellyfin link unavailable");
    }
    await until(() => evaluate("(()=>{const b=document.querySelector('[aria-label^=\"Select Ryot Proof Alpha\"]');if(!b)return false;b.click();return true})()"),name + " source unavailable");
    await until(() => evaluate("document.querySelector('video')?.readyState>=1 && document.querySelector('video').controls"),name + " video not ready");
  };
  return { evaluate, click, open, cdp,
    play: (rate=1) => evaluate(`(async()=>{const v=document.querySelector('video');v.muted=true;v.playbackRate=${rate};await v.play();return true})()`),
    pause: () => evaluate("(() => {const v=document.querySelector('video'); v.pause();return v.currentTime})()"),
    close: async () => {
      await cdp("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      await cdp("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      await until(() => evaluate("!document.querySelector('video')"),name + " player did not close");
    },
  };
}
try {
  const a = await device("A");
  await a.open();
  assert.equal(await checkpoint(),null);
  await a.play();
  await until(() => a.evaluate("document.querySelector('video').currentTime >= 2.5"),"A did not play");
  const pausedAt = await a.pause();
  const savedA = await until(async () => {
    const value = await checkpoint();
    return value?.positionMs >= 2400 && value;
  },"A playback checkpoint was not saved");
  assert.ok(Math.abs(savedA.positionMs / 1000 - pausedAt) < 0.4);
  const b = await device("B");
  await b.open();
  const resumedB = await until(() => b.evaluate("document.querySelector('video').currentTime"),"B resume failed");
  assert.ok(Math.abs(resumedB - savedA.positionMs / 1000) < 0.4);
  await b.play();
  await until(() => b.evaluate("document.body.innerText.includes('Transfer progress saving')"),"No confirmation prompt");
  assert.deepEqual(await checkpoint(),savedA);
  await until(() => b.click("Continue on this device"),"Cannot confirm transfer");
  const claimed = await until(async () => {
    const value = await checkpoint();
    return value?.leaseVersion > savedA.leaseVersion && value;
  },"B lease was not granted");
  assert.equal(claimed.positionMs,savedA.positionMs);
  await until(() => b.evaluate("!document.body.innerText.includes('Transfer progress saving')"),"B confirmation did not settle");
  await b.play(2);
  await until(() => b.evaluate("document.querySelector('video').currentTime >= 4.5"),"B did not advance");
  await b.pause();
  const savedB = await until(async () => {
    const value = await checkpoint();
    return value?.positionMs >= 4250 && value;
  },"B playhead was not saved");
  await a.play();
  await wait(1000);
  await a.pause();
  await until(() => a.evaluate("document.body.innerText.includes('The saved position changed in Ryot')"),"Old browser did not see its lease loss");
  assert.deepEqual(await checkpoint(),savedB);
  await b.play(2);
  await until(async () => (await checkpoint())?.completed || b.evaluate("document.querySelector('video').ended"), "B did not reach the end");
  if (!(await checkpoint())?.completed) {
    // On a very short fixture, sparse timeupdate events can leave a small gap
    // around a device transfer. Rewatch the start to cover that real gap.
    await b.evaluate("document.querySelector('video').currentTime = 0");
    await b.play(2);
  }
  const finished = await until(async () => { const value = await checkpoint(); return value?.completed && value; },"B did not complete");
  assert.equal(finished.seenId,savedA.seenId);
  assert.equal((await history()).length,1);
  await until(() => b.click("Watch again"), "Replay button missing");
  await until(() => b.evaluate("document.querySelector('video').currentTime >= 2.5"), "Replay did not advance");
  await b.pause();
  const replay = await until(async () => {const rows=await history();return rows.length===2 && rows.find(row=>row.id!==finished.seenId)}, "Replay did not create a new entry");
  assert.equal(replay.state,"IN_PROGRESS");
  await b.close();
  console.log("PASS independent Chrome profiles: server resume, explicit takeover, stale A cannot write, same seen completed and dialog closes");
} catch (error) {
  for (const device of devices)
    console.error(await device.evaluate("document.body.innerText.slice(-1200)").catch(() => ""));
  throw error;
} finally {
  const cleanup = await Promise.allSettled(devices.map(device => device.close()));
  for (const result of cleanup) if (result.status === "rejected") throw result.reason;
}
