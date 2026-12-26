import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { randomUUID } from "node:crypto";

assert.equal(process.platform, "win32", "This browser acceptance runner requires Windows");
assert.ok(process.argv.includes("--disposable"), "Pass --disposable only for a throwaway Ryot/Jellyfin test stack");
assert.ok(typeof WebSocket === "function", "Node.js 22 or newer is required");

function loopback(value, pathname) {
  const url = new URL(value);
  assert.equal(url.protocol, "http:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(url.port && !url.username && !url.password && !url.search && !url.hash);
  assert.equal(url.pathname, pathname);
  return url.href;
}

export const frontend = new URL(loopback(process.env.RYOT_PROOF_FRONTEND_URL || "http://127.0.0.1:19480", "/")).origin;
const endpoint = loopback(process.env.RYOT_PROOF_GRAPHQL_URL || "http://127.0.0.1:11303/backend/graphql", "/backend/graphql");
const chromePath = process.env.RYOT_PROOF_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
assert.ok((await stat(chromePath)).isFile(), "Set RYOT_PROOF_CHROME to the Chrome executable");

export const wait = (ms = 250) => new Promise(resolve => setTimeout(resolve, ms));
export async function until(get, reason) {
  const deadline = Date.now() + 40_000;
  do {
    const result = await get();
    if (result) return result;
    await wait();
  } while (Date.now() < deadline);
  throw Error(reason);
}

export async function gql(query, variables, token) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = "Bearer " + token;
  const response = await fetch(endpoint, {
    method: "POST", headers, body: JSON.stringify({query, variables}),
    redirect: "error", signal: AbortSignal.timeout(15_000),
  });
  assert.ok(response.ok, "GraphQL HTTP " + response.status);
  const body = await response.json();
  assert.ok(!body.errors, JSON.stringify(body.errors));
  return body.data;
}

export async function createCard(title, lot, specifics = {}) {
  const password = { username: "VideoProof" + randomUUID().replaceAll("-", ""), password: "Disposable fixture only 9287!" };
  const { registerUser } = await gql("mutation($i:RegisterUserInput!){registerUser(input:$i){__typename ... on StringIdObject{id}}}", { i: { data: { password } } });
  assert.ok(registerUser.id);
  const { loginUser: { apiKey } } = await gql("mutation($i:AuthUserInput!){loginUser(input:$i){... on ApiKeyResponse{apiKey}}}", { i: { password } });
  assert.ok(apiKey);
  const { createCustomMetadata: { id: metadataId } } = await gql("mutation($i:CreateCustomMetadataInput!){createCustomMetadata(input:$i){id}}", { i: {
    title, lot, assets: { remoteImages: [], remoteVideos: [], s3Images: [], s3Videos: [] }, ...specifics,
  } }, apiKey);
  assert.ok(metadataId);
  return { apiKey, metadataId };
}

export async function browser(options = {}) {
  const tempRoot = await realpath(tmpdir());
  const profile = options.profile ? await realpath(options.profile) : await mkdtemp(join(tempRoot, "ryot-proof-chrome-"));
  assert.equal(dirname(profile), tempRoot);
  assert.ok(basename(profile).startsWith("ryot-proof-chrome-"));
  // A reused disposable profile may retain the previous process's debugger port.
  await rm(join(profile, "DevToolsActivePort"), { force: true });
  const chrome = spawn(chromePath, [
    "--headless", "--no-first-run", "--disable-background-networking", "--disable-gpu",
    "--autoplay-policy=no-user-gesture-required", "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1", "--user-data-dir=" + profile, "about:blank",
  ], { windowsHide: true, stdio: "ignore" });
  let spawnError, socket;
  chrome.on("error", error => { spawnError = error; });

  const close = async ({ keepProfile = false, graceful = false } = {}) => {
    if (graceful && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({id: 2147483647, method: "Browser.close"}));
      await Promise.race([
        new Promise(resolve => chrome.once("exit", resolve)),
        new Promise(resolve => setTimeout(resolve, 5000)),
      ]);
    }
    socket?.close();
    if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
      // Only terminate the process tree launched with our disposable profile.
      try { execFileSync("taskkill.exe", ["/PID", String(chrome.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); }
      catch (error) {
        if (chrome.exitCode === null && chrome.signalCode === null) {
          const tasks = execFileSync("tasklist.exe", ["/FI", `PID eq ${chrome.pid}`, "/FO", "CSV", "/NH"], { windowsHide: true, encoding: "utf8" });
          if (tasks.includes(`"${chrome.pid}"`)) throw error;
        }
      }
    }
    if (keepProfile) return;
    const resolved = await realpath(profile).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!resolved) return;
    assert.equal(resolved, profile);
    assert.equal(dirname(resolved), tempRoot);
    await rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };

  try {
    const debugPort = (await until(() => {
      if (spawnError) throw spawnError;
      return readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => null);
    }, "Chrome debugger did not start")).split("\n")[0].trim();
    assert.match(debugPort, /^\d+$/);
    // Node fetch rejects certain otherwise valid ephemeral ports (for example 6000).
    const targets = await new Promise((resolve, reject) => {
      const request = get({ hostname: "127.0.0.1", port: Number(debugPort), path: "/json/list", timeout: 5000 }, response => {
        if (response.statusCode !== 200) { response.resume(); reject(Error("Chrome debugger returned " + response.statusCode)); return; }
        let body = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { body += chunk; });
        response.on("end", () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
        response.on("error", reject);
      });
      request.on("timeout", () => request.destroy(Error("Chrome debugger timed out")));
      request.on("error", reject);
    });
    const debuggerUrl = new URL(targets.find(target => target.type === "page").webSocketDebuggerUrl);
    assert.equal(debuggerUrl.origin, "ws://127.0.0.1:" + debugPort);
    socket = new WebSocket(debuggerUrl);
    const pending = new Map();
    socket.addEventListener("message", event => {
      const response = JSON.parse(event.data);
      if (response.method) options.onEvent?.(response);
      pending.get(response.id)?.(response);
      pending.delete(response.id);
    });
    await new Promise((ok, fail) => {
      const timeout = setTimeout(() => fail(Error("Chrome WebSocket connection timed out")), 5000);
      socket.addEventListener("open", () => { clearTimeout(timeout); ok(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timeout); fail(Error("Chrome WebSocket connection failed")); }, { once: true });
    });
    let commandId = 0;
    function cdp(method, params = {}) {
      const id = ++commandId;
      return new Promise((ok, fail) => {
        if (socket.readyState !== WebSocket.OPEN) return fail(Error("Chrome WebSocket closed"));
        const timeout = setTimeout(() => {
          pending.delete(id);
          fail(Error("Chrome command timed out: " + method));
        }, 15_000);
        pending.set(id, response => {
          clearTimeout(timeout);
          if (response.error) fail(Error(response.error.message));
          else ok(response.result);
        });
        socket.send(JSON.stringify({id, method, params}));
      });
    }
    const evaluate = async expression => {
      const reply = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
      return reply.result.value;
    };
    return { cdp, evaluate, close, profile };
  } catch (error) {
    await close();
    throw error;
  }
}
