import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

// Required campaign evidence is written once and never rewritten. Locally that is a directory outside the
// environment. In Azure it is a content-addressed OCI artifact in a dedicated evidence registry that only the
// journey identity can push to and the product runtime has no role on (see docs/decisions/campaign-evidence-store.md).
export type EvidenceReference = { reference: string; sha256: string; bytes: number };

export interface EvidenceStore {
  describe(): { kind: string; location: string; protection: string };
  put(path: string, content: Buffer | string, contentType: string): Promise<EvidenceReference>;
  /** Closes the evidence set. Returns the immutable reference of the whole set where the store has one. */
  seal(): Promise<{ reference: string; digest: string } | null>;
}

const SAFE_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

export function preparedEvidence(path: string, content: Buffer | string) {
  if (!SAFE_PATH.test(path) || path.includes("..")) throw new Error(`Unsafe evidence path: ${path}`);
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export class EvidenceWriteFailed extends Error {}

export class DirectoryEvidenceStore implements EvidenceStore {
  readonly #root: string;
  constructor(root: string) {
    this.#root = resolve(root);
  }
  describe() {
    return { kind: "local-directory", location: this.#root, protection: "write-once-by-convention-not-independently-protected" };
  }
  async put(path: string, content: Buffer | string): Promise<EvidenceReference> {
    const { bytes, sha256 } = preparedEvidence(path, content);
    const file = join(this.#root, ...path.split("/"));
    if (!file.startsWith(this.#root + sep)) throw new Error(`Unsafe evidence path: ${path}`);
    await mkdir(dirname(file), { recursive: true });
    try { await writeFile(file, bytes, { flag: "wx" }); } catch (error) {
      throw new EvidenceWriteFailed(`Evidence ${path} could not be written once: ${(error as NodeJS.ErrnoException).code}`);
    }
    return { reference: path, sha256, bytes: bytes.length };
  }
  async seal() { return null; }
}
