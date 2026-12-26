import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { browser, until } from "./support.mjs";

const root = await realpath(tmpdir());
const dir = await mkdtemp(join(root, "ryot-audio-proof-"));
let server, browserSession;
try {
  const file = join(dir, "audio.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=44100", "-map", "0:v", "-map", "1:a", "-map", "2:a", "-t", "12", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn", "-movflags", "+faststart", file], { windowsHide: true });
  const media = await readFile(file);
  const shaka = await readFile(new URL("../../../../apps/frontend/node_modules/shaka-player/dist/shaka-player.compiled.js", import.meta.url));
  server = createServer((req, res) => {
    if (req.url === "/") { res.setHeader("Content-Type", "text/html"); return res.end('<video controls></video><script src="/shaka.js"></script>'); }
    if (req.url === "/shaka.js") { res.setHeader("Content-Type", "text/javascript"); return res.end(shaka); }
    if (req.url !== "/audio.mp4") { res.statusCode = 404; return res.end(); }
    res.setHeader("Content-Type", "video/mp4"); res.setHeader("Accept-Ranges", "bytes");
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    if (range) {
      const start = Number(range[1]); const end = range[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1;
      res.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${media.length}`, "Content-Length": end-start+1 });
      return res.end(media.subarray(start, end+1));
    }
    res.setHeader("Content-Length", media.length); res.end(media);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/`;
  browserSession = await browser();
  const { cdp, evaluate } = browserSession;
  console.log("Chrome", (await cdp("Browser.getVersion")).product);
  await cdp("Page.navigate", { url });
  await until(() => evaluate("!!document.querySelector('video') && !!window.shaka"), "Player page not loaded");
  await evaluate("window.video = document.querySelector('video'); video.src='/audio.mp4'");
  await until(() => evaluate("video.readyState >= 2"), "Native MP4 not loaded");
  console.log("Native", await evaluate(`({audioTracks: typeof video.audioTracks, tracks: video.audioTracks ? [...video.audioTracks].map(t=>({language:t.language, enabled:t.enabled})) : null})`));
  await evaluate(`(async()=>{window.ctx = new AudioContext(); window.analyser=ctx.createAnalyser(); analyser.fftSize=4096; ctx.createMediaElementSource(video).connect(analyser); await ctx.resume(); await video.play();})()`);
  const frequency = `(()=>{const bins=new Float32Array(analyser.frequencyBinCount); analyser.getFloatFrequencyData(bins); const search=(freq)=>Math.max(...Array.from(bins).slice(Math.round(freq/ctx.sampleRate*analyser.fftSize)-2, Math.round(freq/ctx.sampleRate*analyser.fftSize)+3)); return {a:search(440),b:search(880)};})()`;
  const nativeTone = await until(async () => { const tone = await evaluate(frequency); return Number.isFinite(tone.a) && tone.a > -70 && tone; }, "Native audio tone missing");
  console.log("Native tone", nativeTone);
  await evaluate("video.pause(); video.removeAttribute('src'); video.load();");
  await evaluate(`(async()=>{shaka.polyfill.installAll(); window.player=new shaka.Player(); await player.attach(video); await player.load('/audio.mp4');})()`);
  console.log("Shaka", await evaluate(`({version:shaka.Player.version, mode:player.getLoadMode(), variants:player.getVariantTracks(), audio:player.getAudioTracks?.(), languages:player.getAudioLanguages?.()})`));
  await evaluate("video.play()");
  const shakaTone = await until(async () => { const tone = await evaluate(frequency); return Number.isFinite(tone.a) && tone.a > -70 && tone; }, "Shaka audio tone missing");
  console.log("Shaka tone before selection", shakaTone);
  const selection = await evaluate(`(()=>{const audio=player.getAudioTracks?.()??[]; const variant=player.getVariantTracks().find(t=>t.language==='ja'||t.language==='jpn'); if (audio.length>1) {player.selectAudioTrack(audio[1]);return 'audio';} if (variant) {player.selectVariantTrack(variant,true);return 'variant';} return 'no second track';})()`);
  console.log("Shaka selection", selection);
  if (selection !== "no second track") {
    const switched = await until(async () => { const tone = await evaluate(frequency); return tone.b > tone.a + 6 && tone; }, "Shaka second tone did not become dominant");
    console.log("Shaka tone after selection", switched);
  }
  await evaluate("player.destroy()");
} finally {
  await browserSession?.close();
  if (server) {server.closeAllConnections(); await new Promise(resolve => server.close(resolve));}
  const resolved = await realpath(dir);
  assert.equal(dirname(resolved), root);
  assert.ok(basename(resolved).startsWith("ryot-audio-proof-"));
  await rm(resolved, { recursive: true, force: true });
}
