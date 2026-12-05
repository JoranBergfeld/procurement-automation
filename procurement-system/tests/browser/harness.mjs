// Drives a locally installed Chromium-based browser over the DevTools protocol, using keyboard input only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const candidates = [
  process.env.CHROME_PATH,
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];
export const findBrowser = () => candidates.find((path) => path && existsSync(path));

export async function startPortal(root) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: ":memory:" }, stdio: ["ignore", "pipe", "inherit"],
  });
  const [chunk] = await once(server.stdout, "data");
  const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
  return {
    base,
    async login(identity) {
      return (await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
    },
    post(path, cookie, values) {
      return fetch(base + path, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(values), redirect: "manual" });
    },
    get: (path, cookie) => fetch(base + path, { headers: { cookie }, redirect: "manual" }),
    async stop() {
      if (server.exitCode === null && server.signalCode === null) { server.kill(); await once(server, "exit"); }
    },
  };
}

export async function openBrowser(executable, root) {
  const dir = resolve(root, `.browser-check-${process.pid}`);
  mkdirSync(dir);
  const browser = spawn(executable, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "about:blank"],
  { cwd: root, env: { ...process.env, TMPDIR: `/proc/self/cwd/.browser-check-${process.pid}` }, stdio: "ignore" });
  let socket;
  const close = async () => {
    socket?.close();
    if (browser.exitCode === null && browser.signalCode === null) { browser.kill(); await once(browser, "exit"); }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    const portFile = resolve(dir, "DevToolsActivePort");
    for (let i = 0; i < 150 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(existsSync(portFile), "The browser must start");
    const port = readFileSync(portFile, "utf8").split("\n")[0];
    const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).Browser;
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
    await once(socket, "open");
    let id = 0;
    const pending = new Map();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id); pending.delete(message.id);
        message.error ? reject(new Error(message.error.message)) : resolve(message.result);
      }
    });
    const cmd = (method, params = {}) => new Promise((resolve, reject) => {
      const current = ++id;
      const timeout = setTimeout(() => { pending.delete(current); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
      pending.set(current, { resolve: (value) => { clearTimeout(timeout); resolve(value); }, reject: (error) => { clearTimeout(timeout); reject(error); } });
      socket.send(JSON.stringify({ id: current, method, params }));
    });
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    const wait = async (expression) => {
      for (let i = 0; i < 100; i++) {
        try { if (await evaluate(expression)) return; } catch {}
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail(`Browser did not reach ${expression}; ${await evaluate("location.href + ' ' + document.body.innerText")}`);
    };
    const key = async (key, modifiers = 0) => {
      const code = key === "a" ? "KeyA" : key;
      const windowsVirtualKeyCode = { Tab: 9, Enter: 13, ArrowDown: 40, a: 65 }[key];
      await cmd("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode, modifiers });
      if (key === "Enter") await cmd("Input.dispatchKeyEvent", { type: "char", key, code, windowsVirtualKeyCode, text: "\r", unmodifiedText: "\r" });
      await cmd("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode, modifiers });
    };
    await cmd("Page.enable");
    return { version, cmd, evaluate, wait, key, close };
  } catch (error) {
    await close();
    throw error;
  }
}
