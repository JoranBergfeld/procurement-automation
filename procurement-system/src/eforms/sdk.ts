// Runs the prepared, pinned eForms SDK artefacts against one notice in a short-lived child process.
// The compiled rules need several hundred megabytes while loaded; a child keeps that out of the server.
import { execFile } from "node:child_process";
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

const here = dirname(fileURLToPath(import.meta.url));

export function eformsSdkDir(): string {
  return resolve(process.env.EFORMS_SDK_DIR ?? resolve(here, "../../.eforms-sdk"));
}

// Never throws: anything that prevents the pinned rules from running is reported as not executed.
export function runSdkValidation(xml: string, noticeSubtype: string, options: { sdkDir?: string; timeoutMs?: number } = {}): Promise<SdkRun> {
  return new Promise((done) => {
    const child = execFile(process.execPath, [resolve(here, "sdk-worker.ts")], {
      timeout: options.timeoutMs ?? 120_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    }, (error, stdout) => {
      if (error) return done({ executed: false, reason: `The eForms SDK engine did not complete: ${error.message.split("\n")[0]}` });
      try {
        done(JSON.parse(stdout) as SdkRun);
      } catch {
        done({ executed: false, reason: "The eForms SDK engine returned an unreadable result." });
      }
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(JSON.stringify({ sdkDir: options.sdkDir ?? eformsSdkDir(), noticeSubtype, xml }));
  });
}
