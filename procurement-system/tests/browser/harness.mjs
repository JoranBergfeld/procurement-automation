// Drives a locally installed Chromium-based browser over the DevTools protocol, using keyboard input only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, resolve } from "node:path";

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
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: ":memory:", WORKSPACE_PROFILE: "test" }, stdio: ["ignore", "pipe", "inherit"],
  });
  const [chunk] = await once(server.stdout, "data");
  const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
  return {
    base,
    async login(identity) {
      const response = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
      const cookie = response.headers.get("set-cookie");
      assert.ok(cookie, `Login for ${identity} returned ${response.status} without a session cookie`);
      return cookie.split(";")[0];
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

let launches = 0;

class BrowserDidNotStart extends Error {}

/** Starts the browser. A browser that does not come up is started once more before the failure is reported. */
export async function openBrowser(executable, root) {
  try { return await launch(executable, root); } catch (error) {
    if (!(error instanceof BrowserDidNotStart)) throw error;
    process.emitWarning(`${error.message}; starting the browser once more`);
    return launch(executable, root);
  }
}

async function launch(executable, root) {
  // One throwaway profile per launch, so a profile that could not be removed never blocks the next browser.
  const dir = resolve(root, `.browser-check-${process.pid}-${++launches}`);
  mkdirSync(dir);
  const browser = spawn(executable, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "about:blank"],
  // On Linux the browser keeps a socket under TMPDIR, and a socket path has a short length limit. Reaching the
  // profile through the working directory keeps that path short however deep the checkout is.
  { cwd: root, env: { ...process.env, TMPDIR: `/proc/self/cwd/${basename(dir)}` }, stdio: ["ignore", "ignore", "pipe"] });
  // What the browser said on its way down is the only clue when it does not start.
  let said = "";
  browser.stderr.on("data", (chunk) => { said = (said + chunk).slice(-1500); });
  const exited = new Promise((done) => browser.once("exit", done));
  const running = () => browser.exitCode === null && browser.signalCode === null;
  let socket;
  let quit;
  const close = async () => {
    // Ask the browser to close first: it then ends its own helper processes. A killed browser leaves helpers behind
    // on Windows, and they hold the profile directory and the error pipe.
    if (running() && quit) await Promise.race([quit().then(() => exited, () => {}), new Promise((r) => setTimeout(r, 5000).unref())]);
    socket?.close();
    if (running()) {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(browser.pid), "/T", "/F"], { stdio: "ignore" });
      if (running()) browser.kill();
      await exited;
    }
    // A helper that is still alive holds the error pipe open; an open pipe would keep this process from ending.
    browser.stderr.destroy();
    // The browser's helper processes can hold profile files for a while after it exits. A profile that cannot be
    // removed is left behind (it is ignored by git) with a warning; it must never fail or hang a journey.
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }); } catch (error) {
      process.emitWarning(`Browser profile ${dir} could not be removed: ${error.code ?? error.message}`);
    }
  };
  try {
    // The browser writes its debugging port to a file and starts listening a moment later. Wait for a complete
    // port number and for the endpoint to answer, not just for the file to appear.
    const portFile = resolve(dir, "DevToolsActivePort");
    const pause = () => new Promise((r) => setTimeout(r, 100));
    let port = "";
    for (let i = 0; i < 300 && !/^\d+$/.test(port) && browser.exitCode === null && browser.signalCode === null; i++) {
      // On Windows the browser can still hold the file while it writes it; a busy file is read again on the next turn.
      if (existsSync(portFile)) {
        try { port = readFileSync(portFile, "utf8").split("\n")[0].trim(); }
        catch (error) { if (error.code !== "EBUSY") throw error; }
      }
      if (!/^\d+$/.test(port)) await pause();
    }
    if (!/^\d+$/.test(port)) {
      throw new BrowserDidNotStart(`The browser must start (exit code ${browser.exitCode}, signal ${browser.signalCode}): ${said.trim() || "it said nothing"}`);
    }
    const endpoint = async (path) => {
      for (let attempt = 0; ; attempt++) {
        try { return await (await fetch(`http://127.0.0.1:${port}${path}`)).json(); } catch (error) {
          if (attempt >= 50) throw error;
          await pause();
        }
      }
    };
    const version = (await endpoint("/json/version")).Browser;
    const targets = await endpoint("/json/list");
    socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
    await once(socket, "open");
    let id = 0;
    const pending = new Map();
    // Counts of main-frame load starts and finishes, so a caller can tell whether a key press began a navigation.
    const loads = { started: 0, finished: 0 };
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === "Page.frameStartedLoading") loads.started += 1;
      if (message.method === "Page.loadEventFired") loads.finished += 1;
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
    quit = () => cmd("Browser.close");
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
    // Modifiers: 2 is Control, 8 is Shift.
    const key = async (key, modifiers = 0) => {
      const code = { a: "KeyA", " ": "Space" }[key] ?? key;
      const windowsVirtualKeyCode = { Tab: 9, Enter: 13, " ": 32, ArrowUp: 38, ArrowDown: 40, a: 65 }[key];
      const text = { Enter: "\r", " ": " " }[key];
      await cmd("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode, modifiers });
      if (text) await cmd("Input.dispatchKeyEvent", { type: "char", key, code, windowsVirtualKeyCode, text, unmodifiedText: text });
      await cmd("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode, modifiers });
    };
    await cmd("Page.enable");
    return { version, cmd, evaluate, wait, key, loads, close };
  } catch (error) {
    await close();
    throw error;
  }
}
