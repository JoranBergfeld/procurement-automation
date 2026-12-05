import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const chrome = process.env.CHROME_PATH || "/usr/bin/google-chrome";

test("keyboard journeys in both languages on the local browser", { skip: !existsSync(chrome), timeout: 60000 }, async () => {
  const dir = resolve(root, `.browser-check-${process.pid}`);
  mkdirSync(dir);
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: ":memory:" }, stdio: ["ignore", "pipe", "inherit"],
  });
  let browser, socket;
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    async function login(identity) {
      return (await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
    }
    async function post(path, cookie, values) {
      return fetch(base + path, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(values), redirect: "manual" });
    }
    const officer = await login("officer-case-001"), admin = await login("admin-amber-pine");
    for (const n of ["001", "002"]) {
      assert.equal((await post("/cases", officer, { reference: `CASE-${n}-SYNTHETIC`, need: "Synthetic need", quantity: "10" })).status, 303);
      assert.equal((await post(`/limits/SYN-LIMIT-${n}/publish`, officer, { policy_version: n === "001" ? "policy-limits-v3" : "policy-limits-v7",
        maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000" })).status, 201);
      for (const action of ["view-case", "submit-offer"]) {
        assert.equal((await post("/access/grants", admin, { subject: "supplier-amber-pine", organisation: "org-amber-pine", case: `SYN-LIMIT-${n}`, action })).status, 303);
      }
    }
    browser = spawn(chrome, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
      "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "about:blank"],
    { cwd: root, env: { ...process.env, TMPDIR: `/proc/self/cwd/.browser-check-${process.pid}` }, stdio: "ignore" });
    const portFile = resolve(dir, "DevToolsActivePort");
    for (let i = 0; i < 100 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(existsSync(portFile), "Chrome must start");
    const port = readFileSync(portFile, "utf8").split("\n")[0];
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
      const timeout = setTimeout(() => { pending.delete(current); reject(new Error(`CDP timeout: ${method}`)); }, 5000);
      pending.set(current, { resolve: (value) => { clearTimeout(timeout); resolve(value); }, reject: (error) => { clearTimeout(timeout); reject(error); } });
      socket.send(JSON.stringify({ id: current, method, params }));
    });
    const evaluate = async (expression) => (await cmd("Runtime.evaluate", { expression, returnByValue: true })).result.value;
    const wait = async (expression) => {
      for (let i = 0; i < 100; i++) {
        try { if (await evaluate(expression)) return; } catch {}
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail(`Browser did not reach ${expression}; ${await evaluate("location.href + ' ' + document.body.innerText")}`);
    };
    const navigate = async (path, expected = path.split("?")[0]) => {
      await cmd("Page.navigate", { url: base + path });
      await wait(`location.pathname === ${JSON.stringify(expected)} && document.readyState === "complete"`);
    };
    const key = async (key, modifiers = 0) => {
      const code = key === "a" ? "KeyA" : key;
      const windowsVirtualKeyCode = { Tab: 9, Enter: 13, ArrowDown: 40, a: 65 }[key];
      await cmd("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode, modifiers });
      if (key === "Enter") await cmd("Input.dispatchKeyEvent", { type: "char", key, code, windowsVirtualKeyCode, text: "\r", unmodifiedText: "\r" });
      await cmd("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode, modifiers });
    };
    const tabTo = async (selector) => {
      for (let i = 0; i < 30; i++) {
        if (await evaluate(`document.activeElement.matches(${JSON.stringify(selector)})`)) {
          assert.notEqual(await evaluate("getComputedStyle(document.activeElement).outlineStyle"), "none");
          return;
        }
        await key("Tab");
      }
      assert.fail(`Keyboard could not reach ${selector}`);
    };
    const names = async () => {
      const tree = await cmd("Accessibility.getFullAXTree");
      for (const node of tree.nodes.filter((n) => ["button", "link", "textbox", "spinbutton", "combobox", "checkbox"].includes(n.role?.value) && !n.ignored)) {
        assert.ok(node.name?.value, `Missing accessible name: ${JSON.stringify(node)}`);
      }
    };
    await cmd("Page.enable");
    await cmd("Emulation.setDeviceMetricsOverride", { width: 640, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const [lang, n, version] of [["et", "001", "offer-A-v1"], ["en", "002", "offer-C-v2"]]) {
      await cmd("Network.clearBrowserCookies");
      await navigate("/workspace");
      assert.equal(await evaluate("document.documentElement.lang"), "et");
      if (lang === "en") {
        await tabTo("select[name=language]"); await key("ArrowDown");
        await tabTo('form[action="/workspace/language"] button'); await key("Enter");
        await wait('document.documentElement.lang === "en"');
      }
      await tabTo('a[href*="officer-case-001"]'); await key("Enter");
      await wait('location.pathname === "/workspace/officer"');
      await tabTo(`a[href="/workspace/officer/CASE-${n}-SYNTHETIC"]`); await key("Enter");
      await wait(`location.pathname === "/workspace/officer/CASE-${n}-SYNTHETIC" && document.body.innerText.includes("CASE-${n}-REQ-V1")`);
      await names();
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
      await tabTo('input[name="quantity"]'); await key("a", 2);
      await cmd("Input.insertText", { text: "12" });
      assert.equal(await evaluate('document.querySelector("input[name=quantity]").value'), "12");
      await tabTo('form[action$="/edit"] button'); await key("Enter");
      await wait(`document.body.innerText.includes("CASE-${n}-REQ-V2")`);
      await tabTo('form[action$="/approve"] button'); await key("Enter");
      await wait(`document.body.innerText.includes(${JSON.stringify(lang === "et" ? "Kinnitatud" : "Approved")})`);
      await navigate("/login?identity=supplier-amber-pine&workspace=1", "/workspace/supplier");
      await wait('location.pathname === "/workspace/supplier"');
      await tabTo(`a[href="/workspace/supplier/SYN-LIMIT-${n}/${version}"]`); await key("Enter");
      await wait(`location.pathname === "/workspace/supplier/SYN-LIMIT-${n}/${version}" && document.body.innerText.includes(${JSON.stringify(version)})`);
      await names();
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
      await tabTo('form[action$="/sign"] button'); await key("Enter");
      await wait(`document.body.innerText.includes(${JSON.stringify(lang === "et" ? "Allkirjastamine simuleeritud" : "Signing simulated")})`);
      await names();
      await tabTo('form[action$="/submit"] button'); await key("Enter");
      await wait(`[...document.querySelectorAll('[role=status]')].some((e) => e.innerText.includes(${JSON.stringify(lang === "et" ? "Vastu võetud" : "Accepted")}))`);
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    }
  } finally {
    socket?.close();
    if (browser && browser.exitCode === null && browser.signalCode === null) { browser.kill(); await once(browser, "exit"); }
    if (server.exitCode === null && server.signalCode === null) { server.kill(); await once(server, "exit"); }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
