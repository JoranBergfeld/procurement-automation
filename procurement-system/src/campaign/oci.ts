import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { EvidenceWriteFailed, preparedEvidence, type EvidenceReference, type EvidenceStore } from "./evidence.ts";

// Campaign evidence as one OCI artifact in a dedicated evidence registry. Storage accounts are unusable for this:
// a tenant policy forces their public network access off, so a hosted CI runner could never read the evidence.
// An artifact is content-addressed: its manifest digest fixes every file, so a later rewrite is always detectable.
const MANIFEST = "application/vnd.oci.image.manifest.v1+json";
const ARTIFACT = "application/vnd.procurement.synthetic-campaign-evidence.v1";
const EMPTY = Buffer.from("{}");
const TITLE = "org.opencontainers.image.title";
const NAME = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/;
const TAG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

export type RegistryOptions = {
  registry: string;
  repository: string;
  /** An Entra token for Azure Resource Manager, exchanged for a registry token. Unused for a loopback test registry. */
  getAadToken?: () => Promise<string>;
  tenantId?: string;
};

const digestOf = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

class Registry {
  readonly #options: RegistryOptions;
  readonly #base: string;
  #token: string | undefined;

  constructor(options: RegistryOptions) {
    const loopback = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(options.registry);
    if (!loopback && !/^[a-z0-9]+\.azurecr\.io$/.test(options.registry)) throw new Error("Evidence registry must be an Azure container registry login server");
    if (!NAME.test(options.repository)) throw new Error("Invalid evidence repository name");
    this.#options = options;
    this.#base = `${loopback ? "http" : "https"}://${options.registry}`;
  }

  get location(): string { return `${this.#options.registry}/${this.#options.repository}`; }

  async #authorization(): Promise<Record<string, string>> {
    if (!this.#options.getAadToken) return {};
    if (!this.#token) {
      const service = this.#options.registry;
      const exchange = await this.#form("/oauth2/exchange", {
        grant_type: "access_token", service, access_token: await this.#options.getAadToken(),
        ...(this.#options.tenantId ? { tenant: this.#options.tenantId } : {}),
      });
      const access = await this.#form("/oauth2/token", {
        grant_type: "refresh_token", service, scope: `repository:${this.#options.repository}:pull,push`, refresh_token: exchange.refresh_token,
      });
      this.#token = String(access.access_token);
    }
    return { authorization: `Bearer ${this.#token}` };
  }

  async #form(path: string, values: Record<string, string>): Promise<Record<string, string>> {
    const response = await fetch(this.#base + path, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(values).toString(), signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new EvidenceWriteFailed(`Evidence registry sign-in returned HTTP ${response.status}`);
    return await response.json() as Record<string, string>;
  }

  async request(method: string, path: string, init: { headers?: Record<string, string>; body?: Buffer } = {}): Promise<Response> {
    const url = /^https?:\/\//.test(path) ? path : `${this.#base}${path.startsWith("/") ? path : `/v2/${this.#options.repository}/${path}`}`;
    try {
      return await fetch(url, { method, body: init.body ? new Uint8Array(init.body) : undefined, signal: AbortSignal.timeout(120_000),
        headers: { ...(await this.#authorization()), ...(init.headers ?? {}) } });
    } catch (error) {
      if (error instanceof EvidenceWriteFailed) throw error;
      // A sign-in or network error holds no evidence content; its first line says what to fix.
      throw new EvidenceWriteFailed(`Evidence registry unreachable: ${(error as Error).name}: ${String((error as Error).message).split("\n")[0].slice(0, 240)}`);
    }
  }

  async pushBlob(bytes: Buffer): Promise<string> {
    const digest = digestOf(bytes);
    const started = await this.request("POST", "blobs/uploads/");
    const location = started.headers.get("location");
    if (started.status !== 202 || !location) throw new EvidenceWriteFailed(`Evidence upload could not start: HTTP ${started.status}`);
    const done = await this.request("PUT", `${location}${location.includes("?") ? "&" : "?"}digest=${encodeURIComponent(digest)}`,
      { headers: { "content-type": "application/octet-stream" }, body: bytes });
    if (done.status !== 201) throw new EvidenceWriteFailed(`Evidence upload returned HTTP ${done.status}`);
    return digest;
  }
}

export class OciEvidenceStore implements EvidenceStore {
  readonly #registry: Registry;
  readonly #tag: string;
  readonly #layers: { mediaType: string; digest: string; size: number; annotations: Record<string, string> }[] = [];

  constructor(options: RegistryOptions & { tag: string }) {
    if (!TAG.test(options.tag)) throw new Error("Invalid evidence tag");
    this.#registry = new Registry(options);
    this.#tag = options.tag;
  }

  describe() {
    return { kind: "oci-artifact-in-evidence-registry", location: `${this.#registry.location}:${this.#tag}`,
      protection: "content-addressed-artifact;journey-identity-push-only-no-delete;product-runtime-has-no-role" };
  }

  async put(path: string, content: Buffer | string, contentType: string): Promise<EvidenceReference> {
    const { bytes, sha256 } = preparedEvidence(path, content);
    if (this.#layers.some((layer) => layer.annotations[TITLE] === path)) throw new EvidenceWriteFailed(`Evidence ${path} was already written`);
    const digest = await this.#registry.pushBlob(bytes);
    this.#layers.push({ mediaType: contentType, digest, size: bytes.length, annotations: { [TITLE]: path } });
    return { reference: path, sha256, bytes: bytes.length };
  }

  async seal() {
    // A campaign's tag is written once; an existing tag is never replaced by this client.
    const existing = await this.#registry.request("HEAD", `manifests/${this.#tag}`, { headers: { accept: MANIFEST } });
    if (existing.status !== 404) throw new EvidenceWriteFailed(`Evidence tag ${this.#tag} already exists or cannot be checked: HTTP ${existing.status}`);
    const config = await this.#registry.pushBlob(EMPTY);
    const manifest = Buffer.from(JSON.stringify({
      schemaVersion: 2, mediaType: MANIFEST, artifactType: ARTIFACT,
      config: { mediaType: "application/vnd.oci.empty.v1+json", digest: config, size: EMPTY.length },
      layers: this.#layers,
      annotations: { "org.opencontainers.image.created": new Date().toISOString(), "procurement.synthetic-only": "true" },
    }));
    const pushed = await this.#registry.request("PUT", `manifests/${this.#tag}`, { headers: { "content-type": MANIFEST }, body: manifest });
    if (pushed.status !== 201) throw new EvidenceWriteFailed(`Evidence manifest returned HTTP ${pushed.status}`);
    const digest = digestOf(manifest);
    return { reference: `${this.#registry.location}@${digest}`, digest };
  }
}

/** Retrieves one evidence artifact, verifying every file against the manifest. Returns the manifest digest pulled. */
export async function pullEvidence(options: RegistryOptions & { reference: string; output: string }): Promise<{ digest: string; files: string[] }> {
  const registry = new Registry(options);
  if (!TAG.test(options.reference) && !/^sha256:[0-9a-f]{64}$/.test(options.reference)) throw new Error("Invalid evidence reference");
  const response = await registry.request("GET", `manifests/${options.reference}`, { headers: { accept: MANIFEST } });
  if (response.status !== 200) throw new Error(`Evidence manifest returned HTTP ${response.status}`);
  const raw = Buffer.from(await response.arrayBuffer());
  const digest = digestOf(raw);
  if (options.reference.startsWith("sha256:") && options.reference !== digest) throw new Error("Evidence manifest does not match the requested digest");
  const manifest = JSON.parse(raw.toString("utf8")) as { artifactType?: string; layers: { digest: string; size: number; annotations?: Record<string, string> }[] };
  if (manifest.artifactType !== ARTIFACT) throw new Error("Not a campaign evidence artifact");
  const root = resolve(options.output);
  const files: string[] = [];
  for (const layer of manifest.layers) {
    const path = layer.annotations?.[TITLE] ?? "";
    preparedEvidence(path, "");
    const file = join(root, ...path.split("/"));
    if (!file.startsWith(root + sep)) throw new Error(`Unsafe evidence path: ${path}`);
    const blob = await registry.request("GET", `blobs/${layer.digest}`);
    if (blob.status !== 200) throw new Error(`Evidence file ${path} returned HTTP ${blob.status}`);
    const bytes = Buffer.from(await blob.arrayBuffer());
    if (digestOf(bytes) !== layer.digest) throw new Error(`Evidence file ${path} does not match its digest`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
    files.push(path);
  }
  return { digest, files };
}
