// Runs the prepared, pinned eForms SDK artefacts against a notice in a separate process.
// The compiled rules take seconds to load and several hundred megabytes while loaded, so one worker per
// artefact directory stays loaded while validations keep arriving and exits after an idle period.
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type FailedAssert = { id: string; role: string; location: string; text: string };

export type SdkRun =
  | {
    executed: true;
    sdk_version: string;
    sdk_sha256: string;
    notice_subtype: string;
    phase: string;
    rule_set: string;
    stylesheet_sha256: string;
    engine: Record<string, string>;
    xsd: { valid: boolean; errors: string[] };
    schematron: { active_patterns: number; fired_rules: number; failed_asserts: FailedAssert[] };
  }
  | { executed: false; reason: string };

type Pending = { id: number; done: (run: SdkRun) => void; timer: NodeJS.Timeout };
type Worker = { child: ChildProcess; pending: Pending[]; buffer: string; idle?: NodeJS.Timeout };

const here = dirname(fileURLToPath(import.meta.url));
const idleMs = 120_000;
const workers = new Map<string, Worker>();
let nextId = 1;

export function eformsSdkDir(): string {
  return resolve(process.env.EFORMS_SDK_DIR ?? resolve(here, "../../.eforms-sdk"));
}

function stop(sdkDir: string, worker: Worker, reason: string): void {
  if (workers.get(sdkDir) === worker) workers.delete(sdkDir);
  clearTimeout(worker.idle);
  for (const { done, timer } of worker.pending.splice(0)) {
    clearTimeout(timer);
    done({ executed: false, reason });
  }
  worker.child.kill();
}

function start(sdkDir: string): Worker {
  const child = spawn(process.execPath, [resolve(here, "sdk-worker.ts"), sdkDir], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const worker: Worker = { child, pending: [], buffer: "" };
  workers.set(sdkDir, worker);
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    worker.buffer += chunk;
    for (let end = worker.buffer.indexOf("\n"); end >= 0; end = worker.buffer.indexOf("\n")) {
      const line = worker.buffer.slice(0, end);
      worker.buffer = worker.buffer.slice(end + 1);
      let answer: { id?: unknown; run?: SdkRun } = {};
      try {
        answer = JSON.parse(line) as typeof answer;
      } catch { /* handled below as a mismatch */ }
      // An answer that is not for the oldest waiting request must never be delivered to it.
      if (!worker.pending.length || answer.id !== worker.pending[0].id || !answer.run) {
        return stop(sdkDir, worker, "The eForms SDK engine returned an unreadable result.");
      }
      const request = worker.pending.shift()!;
      clearTimeout(request.timer);
      request.done(answer.run);
    }
    if (!worker.pending.length) {
      worker.idle = setTimeout(() => stop(sdkDir, worker, "The eForms SDK engine was stopped."), idleMs);
      worker.idle.unref();
    }
  });
  child.stdin!.on("error", () => undefined);
  child.on("error", (error) => stop(sdkDir, worker, `The eForms SDK engine did not start: ${error.message}`));
  child.on("exit", (code, signal) => stop(sdkDir, worker, `The eForms SDK engine stopped before answering (${signal ?? `exit code ${code}`}).`));
  // A waiting request keeps this process alive through its timer; an idle worker must not.
  child.unref();
  for (const stream of [child.stdin, child.stdout] as Array<{ unref?: () => void } | null>) stream?.unref?.();
  return worker;
}

// Never throws: anything that prevents the pinned rules from running is reported as not executed.
export function runSdkValidation(xml: string, noticeSubtype: string, options: { sdkDir?: string; timeoutMs?: number } = {}): Promise<SdkRun> {
  const sdkDir = options.sdkDir ?? eformsSdkDir();
  return new Promise((done) => {
    const worker = workers.get(sdkDir) ?? start(sdkDir);
    clearTimeout(worker.idle);
    const timer = setTimeout(() => stop(sdkDir, worker, "The eForms SDK engine did not answer in time."), options.timeoutMs ?? 120_000);
    const id = nextId++;
    worker.pending.push({ id, done, timer });
    // One ASCII line per request: no character in the notice text can end the line early.
    const line = JSON.stringify({ id, noticeSubtype, xml }).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
    worker.child.stdin!.write(`${line}\n`);
  });
}
