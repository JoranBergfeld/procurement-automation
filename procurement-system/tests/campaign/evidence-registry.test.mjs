import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OciEvidenceStore, pullEvidence } from "../../src/campaign/oci.ts";
import { DirectoryEvidenceStore, EvidenceWriteFailed } from "../../src/campaign/evidence.ts";

const sha = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

// A minimal OCI distribution registry: blob upload, manifest by tag or digest, and blob download.
async function registry(run) {
  const blobs = new Map();
  const manifests = new Map();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, "http://registry");
    const route = /^\/v2\/(.+)\/(blobs\/uploads|blobs|manifests)\/(.*)$/.exec(url.pathname);
    if (!route) return res.writeHead(404).end();
    const [, repository, kind, name] = route;
    if (kind === "blobs/uploads" && req.method === "POST") return res.writeHead(202, { location: `/v2/${repository}/blobs/uploads/session-1` }).end();
    if (kind === "blobs/uploads" && req.method === "PUT") {
      if (sha(body) !== url.searchParams.get("digest")) return res.writeHead(400).end();
      blobs.set(sha(body), body);
      return res.writeHead(201).end();
    }
    if (kind === "blobs" && req.method === "GET") return blobs.has(name) ? res.writeHead(200).end(blobs.get(name)) : res.writeHead(404).end();
    if (kind === "manifests" && req.method === "PUT") {
      manifests.set(name, body);
      manifests.set(sha(body), body);
      return res.writeHead(201, { "docker-content-digest": sha(body) }).end();
    }
    if (kind === "manifests") return manifests.has(name) ? res.writeHead(200).end(req.method === "HEAD" ? undefined : manifests.get(name)) : res.writeHead(404).end();
    res.writeHead(405).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const directory = await mkdtemp(join(tmpdir(), "evidence-pull-"));
  try { await run({ registry: `127.0.0.1:${server.address().port}`, blobs, directory }); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(directory, { recursive: true, force: true }); }
}

test("campaign evidence is pushed as one content-addressed artifact and retrieved unchanged by its digest", async () => {
  await registry(async ({ registry: host, directory }) => {
    const options = { registry: host, repository: "campaign-evidence/prod-sim" };
    const store = new OciEvidenceStore({ ...options, tag: "job-campaign-abc123" });
    const image = Buffer.from([0, 1, 2, 255]);
    const reference = await store.put("campaigns/C1/summary.json", '{"status":"completed"}', "application/json");
    await store.put("campaigns/C1/tenders/t/scripted/workspace.sqlite", image, "application/vnd.sqlite3");
    assert.equal(reference.sha256, createHash("sha256").update('{"status":"completed"}').digest("hex"));
    const sealed = await store.seal();
    assert.match(sealed.reference, /^127\.0\.0\.1:\d+\/campaign-evidence\/prod-sim@sha256:[0-9a-f]{64}$/);

    const pulled = await pullEvidence({ ...options, reference: "job-campaign-abc123", output: directory });
    assert.equal(pulled.digest, sealed.digest);
    assert.deepEqual(pulled.files.sort(), ["campaigns/C1/summary.json", "campaigns/C1/tenders/t/scripted/workspace.sqlite"]);
    assert.equal(await readFile(join(directory, "campaigns", "C1", "summary.json"), "utf8"), '{"status":"completed"}');
    assert.deepEqual(await readFile(join(directory, "campaigns", "C1", "tenders", "t", "scripted", "workspace.sqlite")), image);
    await pullEvidence({ ...options, reference: sealed.digest, output: join(directory, "by-digest") });
  });
});

test("an existing evidence tag is never replaced, and a file is never written twice", async () => {
  await registry(async ({ registry: host }) => {
    const options = { registry: host, repository: "campaign-evidence/test", tag: "job-1" };
    const first = new OciEvidenceStore(options);
    await first.put("campaigns/C1/summary.json", "first", "application/json");
    await assert.rejects(first.put("campaigns/C1/summary.json", "again", "application/json"), EvidenceWriteFailed);
    await first.seal();
    const second = new OciEvidenceStore(options);
    await second.put("campaigns/C1/summary.json", "rewritten", "application/json");
    await assert.rejects(second.seal(), /already exists/);
  });
});

test("retrieval rejects a file that no longer matches the manifest, and unsafe paths are refused", async () => {
  await registry(async ({ registry: host, blobs, directory }) => {
    const options = { registry: host, repository: "campaign-evidence/test" };
    const store = new OciEvidenceStore({ ...options, tag: "job-2" });
    await store.put("campaigns/C1/summary.json", "original", "application/json");
    await assert.rejects(store.put("../outside.json", "x", "application/json"), /Unsafe evidence path/);
    await store.seal();
    blobs.set(sha(Buffer.from("original")), Buffer.from("tampered"));
    await assert.rejects(pullEvidence({ ...options, reference: "job-2", output: directory }), /does not match its digest/);
    assert.throws(() => new OciEvidenceStore({ registry: "example.com", repository: "x", tag: "t" }), /Azure container registry/);
  });
});

test("the local evidence directory is write-once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evidence-local-"));
  try {
    const store = new DirectoryEvidenceStore(directory);
    await store.put("campaigns/C1/summary.json", "first", "application/json");
    await assert.rejects(store.put("campaigns/C1/summary.json", "second", "application/json"), EvidenceWriteFailed);
    assert.equal(await readFile(join(directory, "campaigns", "C1", "summary.json"), "utf8"), "first");
    assert.equal(await store.seal(), null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
