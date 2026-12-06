import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { createXRoadAdapterServer, loadXRoadAdapterConfig } from "../../src/officer-workspace/a2a-xroad.ts";
import { checkFreshness, sha256, signEnvelope, verifyEnvelope } from "../../src/officer-workspace/xroad-signatures.ts";
import { closeWorkspaceServers, createOfficerServer } from "../../src/officer-workspace/server.ts";
import { openCheckpointWorkspace } from "../../src/storage/checkpoint.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { regionalDatastore } from "../support/regional-datastore.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const serviceId = "EE/GOV/123/authority/procurement";
const servicePath = `/r1/${serviceId}/rpc`;
const caseId = "SYN-LIMIT-001";
const secondCase = "SYN-LIMIT-002";
const term = "delivery-adjustment-units";
const clients = [
  { keyId: "amber-key", clientId: "EE/COM/100/agents", agentId: "agent-amber-pine-01", organisation: "org-amber-pine" },
  { keyId: "silver-key", clientId: "EE/COM/200/agents", agentId: "agent-silver-birch-01", organisation: "org-silver-birch" },
];

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function close(server) {
  server.closeAllConnections?.();
  await new Promise((done, reject) => server.close((error) => error ? reject(error) : done()));
}

function certificates(directory, name) {
  const key = join(directory, `${name}.key`);
  const cert = join(directory, `${name}.crt`);
  execFileSync(process.env.OPENSSL || "openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1",
    "-subj", `/CN=${name}`, "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
    "-addext", "extendedKeyUsage=serverAuth,clientAuth",
  ], { stdio: "ignore" });
  return { key, cert };
}

async function fixture({ geo = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "procurement-xroad-"));
  const servers = [];
  let store;
  try {
    const adapterCert = certificates(directory, "adapter");
    const serverCert = certificates(directory, "security-server");
    const supplierCert = certificates(directory, "supplier");
    const adapterCa = join(directory, "provider-ca.pem");
    await writeFile(adapterCa, Buffer.concat([await readFile(serverCert.cert), await readFile(supplierCert.cert)]));
    const buyer = generateKeyPairSync("ed25519");
    const buyerPrivate = join(directory, "buyer-private.pem");
    const buyerPublic = join(directory, "buyer-public.pem");
    await writeFile(buyerPrivate, buyer.privateKey.export({ type: "pkcs8", format: "pem" }));
    await writeFile(buyerPublic, buyer.publicKey.export({ type: "spki", format: "pem" }));
    const signers = await Promise.all(clients.map(async (client) => {
      const pair = generateKeyPairSync("ed25519");
      const privateFile = join(directory, `${client.keyId}-private.pem`);
      const publicFile = join(directory, `${client.keyId}-public.pem`);
      await writeFile(privateFile, pair.privateKey.export({ type: "pkcs8", format: "pem" }));
      await writeFile(publicFile, pair.publicKey.export({ type: "spki", format: "pem" }));
      return { ...client, ...pair, privateFile, publicFile };
    }));
    const configFile = join(directory, "adapter.json");
    await writeFile(configFile, JSON.stringify({
      serviceId, interfaceUrl: `https://localhost${servicePath}`,
      tls: {
        keyFile: adapterCert.key, certFile: adapterCert.cert, clientCaFile: adapterCa,
        providerFingerprintSha256: new X509Certificate(await readFile(serverCert.cert)).fingerprint256,
      },
      signing: { keyId: "buyer-key", privateKeyFile: buyerPrivate },
      clients: signers.map(({ keyId, clientId, agentId, organisation, publicFile }) => ({
        keyId, clientId, agentId, organisation, publicKeyFile: publicFile,
      })),
      syntheticConfirmation: !geo,
    }));

    let datastore;
    if (geo) {
      const seedPath = join(directory, "seed.sqlite");
      const seed = new DatabaseSync(seedPath);
      initializeWorkspace(seed);
      seed.close();
      datastore = regionalDatastore(await readFile(seedPath));
      store = await openCheckpointWorkspace(datastore.repository, initializeWorkspace);
    } else {
      store = await openLocalWorkspace(":memory:", initializeWorkspace);
    }
    const officer = createOfficerServer(store);
    servers.push(officer);
    const officerPort = await listen(officer);
    const adapter = createXRoadAdapterServer(store, loadXRoadAdapterConfig(configFile, true));
    servers.push(adapter);
    const adapterPort = await listen(adapter);
    const standin = https.createServer({
      key: await readFile(serverCert.key), cert: await readFile(serverCert.cert),
      ca: await readFile(supplierCert.cert), requestCert: true, rejectUnauthorized: true,
    }, (req, res) => {
      if (req.url !== servicePath) { res.writeHead(404); res.end(); return; }
      const upstream = https.request({
        host: "127.0.0.1", port: adapterPort, path: "/rpc", method: req.method,
        key: serverCertBytes.key, cert: serverCertBytes.cert, ca: adapterCertBytes,
        headers: {
          "x-road-client": req.headers["x-road-client"], "x-road-service": serviceId,
          "content-type": req.headers["content-type"], "a2a-version": req.headers["a2a-version"],
        },
      }, (answer) => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); });
      upstream.on("error", (error) => res.destroy(error));
      req.pipe(upstream);
    });
    const serverCertBytes = { key: await readFile(serverCert.key), cert: await readFile(serverCert.cert) };
    const adapterCertBytes = await readFile(adapterCert.cert);
    servers.push(standin);
    const standinPort = await listen(standin);
    let storeClosed = false;
    const info = {
      directory, configFile, store, datastore, signers, buyer, buyerPublic, supplierCert, serverCert, adapterCert,
      officerPort, adapterPort, standinPort, adapter,
      async shutdown() {
        await closeWorkspaceServers(store, servers);
        storeClosed = true;
      },
      async cleanup() {
        datastore?.resumeReplication();
        for (const server of servers.reverse()) if (server.listening) await close(server);
        if (!storeClosed) await store.close();
        await rm(directory, { recursive: true, force: true });
      },
    };
    return info;
  } catch (error) {
    for (const server of servers.reverse()) if (server.listening) await close(server);
    if (store) await store.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function officer(f, path, identity, data) {
  const base = `http://127.0.0.1:${f.officerPort}`;
  const login = await fetch(`${base}/login?identity=${encodeURIComponent(identity)}`, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: { cookie, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: data ? new URLSearchParams(data) : undefined, redirect: "manual",
  });
}

async function prepareCase(f, id, policy) {
  assert.equal((await officer(f, `/limits/${id}/publish`, "officer-case-001", {
    policy_version: policy, maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
  })).status, 201);
  for (const action of ["view-case", "submit-offer"]) {
    assert.equal((await officer(f, "/access/grants", "admin-amber-pine", {
      subject: clients[0].agentId, organisation: clients[0].organisation, case: id, action,
    })).status, 303);
  }
}

async function tlsRequest(f, body, { direct = false, clientId = clients[0].clientId, cert = f.supplierCert } = {}) {
  const [key, certificate, ca] = await Promise.all([
    readFile(cert.key), readFile(cert.cert), readFile(direct ? f.adapterCert.cert : f.serverCert.cert),
  ]);
  return new Promise((resolveRequest, reject) => {
    const request = https.request({
      host: "127.0.0.1", port: direct ? f.adapterPort : f.standinPort, path: direct ? "/rpc" : servicePath,
      method: "POST", key, cert: certificate, ca,
      headers: { "content-type": "application/jose", "a2a-version": "1.0", "x-road-client": clientId,
        ...(direct ? { "x-road-service": serviceId } : {}) },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolveRequest({ status: response.statusCode, body: Buffer.concat(chunks).toString() }));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end(body);
  });
}

function signedRequest(signer, rpc, override = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signEnvelope({
    iss: signer.clientId, sub: signer.agentId, aud: serviceId, jti: rpc.id,
    iat: now, exp: now + 300, a2aVersion: "1.0", rpc, ...override,
  }, signer.keyId, signer.privateKey);
}

function rpc(method, params, id = randomUUID()) {
  return { jsonrpc: "2.0", id, method, params };
}

function operation(name, arguments_, id = randomUUID(), tender = caseId) {
  return rpc("SendMessage", { message: {
    messageId: id, role: "ROLE_USER", parts: [{ mediaType: "application/json",
      data: { operation: name, caseId: tender, arguments: arguments_ } }],
  } }, id);
}

async function exchange(f, request, signer = f.signers[0], override = {}) {
  const compact = typeof request === "string" ? request : signedRequest(signer, request, override);
  const response = await tlsRequest(f, compact, { clientId: signer.clientId });
  const claims = verifyEnvelope(response.body, f.buyer.publicKey);
  checkFreshness(claims);
  assert.equal(claims.requestSha256, sha256(compact));
  assert.equal(claims.httpStatus, response.status);
  assert.equal(claims.aud, signer.clientId);
  return { ...response, compact, claims, rpc: claims.rpc };
}

function artifact(response) {
  return response.rpc.result.task.artifacts[0].parts[0].data;
}

test("signed A2A over an mTLS Security Server stand-in", async (t) => {
  const f = await fixture();
  try {
    await prepareCase(f, caseId, "policy-limits-v3");
    await prepareCase(f, secondCase, "policy-limits-v7");
    await t.test("agent card, clarification, offer and approved negotiation exchange", async () => {
      assert.throws(() => loadXRoadAdapterConfig(f.configFile, false), /local synthetic testing/);
      const card = await exchange(f, rpc("GetExtendedAgentCard", {}));
      assert.equal(card.status, 200);
      assert.match(card.rpc.result.supportedInterfaces[0].protocolBinding, /a2a-xroad-profile/);

      const question = await exchange(f, operation("clarification.ask", { text: "What is the delivery window? PRIVATE" }));
      assert.equal(question.status, 201);
      assert.equal(question.rpc.result.task.status.state, "TASK_STATE_COMPLETED");
      const questionId = artifact(question).question_id;
      assert.equal((await officer(f, `/cases/${caseId}/clarification-clearances`, "officer-case-001", {
        question_id: questionId, clarification: "Question: What is the delivery window? Answer: Ten working days.",
        case_limits_version: "case-limits-v1", confirm_review: "yes",
      })).status, 201);
      assert.equal((await officer(f, `/cases/${caseId}/clarifications`, "officer-case-001", {
        question_id: questionId, clarification: "Question: What is the delivery window? Answer: Ten working days.",
        case_limits_version: "case-limits-v1",
      })).status, 201);
      const clarifications = await exchange(f, operation("clarification.list", {}));
      assert.match(JSON.stringify(artifact(clarifications)), /Ten working days/);
      assert.doesNotMatch(JSON.stringify(artifact(clarifications)), /PRIVATE/);

      assert.equal((await officer(f, `/negotiation/${caseId}/procedure`, "officer-case-001", {
        procedure_type: "simple-procedure", documents_published: "yes", documents_reference: "SYN-DOCS",
        negotiation_conditions: "Negotiation may cover the delivery adjustment only, in writing, with every eligible supplier.",
        rule_context: JSON.stringify((await import("../../src/campaign/fixtures/negotiation.ts")).deliveryRuleContext),
      })).status, 201);
      assert.equal((await officer(f, `/negotiation/${caseId}/envelope`, "officer-case-001", {
        policy_version: "RHS-2026-11-v1", case_version: "CASE-001", term, baseline: "100", minimum: "100", maximum: "110",
      })).status, 201);
      assert.equal((await officer(f, `/negotiation/${caseId}/positions`, "officer-case-001", {
        term, value: "105", case_version: "CASE-001",
      })).status, 201);
      const negotiation = await exchange(f, operation("negotiation.list", {}));
      assert.match(JSON.stringify(artifact(negotiation)), /105 units/);
      assert.doesNotMatch(JSON.stringify(artifact(negotiation)), /\b110\b|org-silver-birch/);

      const offer = await exchange(f, operation("offer.submit", {
        actionId: "xroad-offer-A", offerVersion: "offer-A-v1", amountEur: 50000,
        evidenceIds: ["evidence-A-v1-spec", "evidence-A-v1-price"],
        confidentialContent: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
      }));
      assert.equal(offer.status, 201);
      assert.equal(artifact(offer).signature_mode, "jws-ed25519");
      assert.equal(artifact(offer).secondary_confirmation, "positive-simulated");
      const task = await exchange(f, rpc("GetTask", { id: offer.rpc.result.task.id }));
      assert.deepEqual(task.rpc.result, offer.rpc.result.task);
      const other = await exchange(f, rpc("GetTask", { id: offer.rpc.result.task.id }), f.signers[1]);
      assert.equal(other.status, 404);
      f.offerTask = offer.rpc.result.task.id;
      f.questionRequest = question.compact;
    });

    await t.test("the optional Python SDK makes remote, independently verified exchanges", {
      skip: !process.env.XROAD_TEST_PYTHON && "Set XROAD_TEST_PYTHON to a Python with the xroad extra",
    }, async () => {
      const python = spawn(process.env.XROAD_TEST_PYTHON, ["tests/supplier_agent/test_xroad_sdk.py"], {
        cwd: root, env: { ...process.env, XROAD_TEST_CONFIG: JSON.stringify({
          url: `https://127.0.0.1:${f.standinPort}`, serviceId, ...clients[0],
          signingKeyFile: f.signers[0].privateFile, serverPublicKeyFile: f.buyerPublic,
          wrongPublicKeyFile: f.signers[1].publicFile, serverPrivateKeyFile: join(f.directory, "buyer-private.pem"),
          caFile: f.serverCert.cert, tlsCertFile: f.supplierCert.cert, tlsKeyFile: f.supplierCert.key,
          receiptDb: join(f.directory, "sdk-receipts.sqlite"),
        }) }, stdio: ["ignore", "pipe", "pipe"],
      });
      const output = [];
      python.stdout.on("data", (chunk) => output.push(chunk));
      python.stderr.on("data", (chunk) => output.push(chunk));
      const [code] = await once(python, "exit");
      assert.equal(code, 0, Buffer.concat(output).toString());
    });

    await t.test("rejects unsigned, tampered, replayed and misidentified messages", async () => {
      const replay = await exchange(f, f.questionRequest);
      assert.equal(replay.status, 409);
      assert.equal(replay.rpc.error.message, "replayed-message");
      const unsigned = await exchange(f, "not-a-signature");
      assert.equal(unsigned.status, 401);
      assert.equal(unsigned.rpc.error.message, "unsigned-or-malformed");
      const wrongKey = { ...f.signers[0], privateKey: f.signers[1].privateKey };
      const invalid = await exchange(f, signedRequest(wrongKey, rpc("GetExtendedAgentCard", {})));
      assert.equal(invalid.status, 401);
      assert.equal(invalid.rpc.error.message, "invalid-signature");
      const [header, payload, signature] = signedRequest(f.signers[0], rpc("GetExtendedAgentCard", {})).split(".");
      const changed = `${payload[0] === "A" ? "B" : "A"}${payload.slice(1)}`;
      const tampered = await exchange(f, `${header}.${changed}.${signature}`);
      assert.equal(tampered.status, 401);
      assert.equal(tampered.rpc.error.message, "invalid-signature");
      const mismatch = await exchange(f, rpc("GetExtendedAgentCard", {}), f.signers[0], { aud: "EE/GOV/other/service/path" });
      assert.equal(mismatch.status, 401);
      assert.equal(mismatch.rpc.error.message, "identity-or-audience-mismatch");
      const mismatchMember = await tlsRequest(f, signedRequest(f.signers[0], rpc("GetExtendedAgentCard", {})),
        { clientId: f.signers[1].clientId });
      assert.equal(mismatchMember.status, 401);
      assert.equal(verifyEnvelope(mismatchMember.body, f.buyer.publicKey).rpc.error.message, "identity-or-audience-mismatch");
      const expired = await exchange(f, rpc("GetExtendedAgentCard", {}), f.signers[0], {
        iat: Math.floor(Date.now() / 1000) - 700, exp: Math.floor(Date.now() / 1000) - 400,
      });
      assert.equal(expired.status, 401);
      assert.equal(expired.rpc.error.message, "expired-or-invalid-time");
      const direct = await tlsRequest(f, signedRequest(f.signers[0], rpc("GetExtendedAgentCard", {})), { direct: true });
      assert.equal(direct.status, 403, "a different CA-trusted client certificate is not the pinned Security Server");
      const audit = await (await officer(f, `/audit/a2a/${caseId}`, "auditor-limit-001")).json();
      assert.ok(audit.messages.some((item) => item.direction === "in" && item.verification === "verified"));
      assert.ok(audit.messages.some((item) => item.direction === "in" && item.verification === "replayed-message"));
      assert.ok(audit.messages.some((item) => item.direction === "out" && item.verification === "self-verified"));
      assert.ok(audit.messages.some((item) => item.direction === "in" &&
        JSON.parse(Buffer.from(item.signed_message.split(".")[1], "base64url")).rpc.method === "GetTask"));
      assert.equal((await officer(f, `/audit/a2a/${caseId}`, "auditor-limit-002")).status, 403);
    });

    await t.test("task IDs are isolated even when different agents choose the same UUID", async () => {
      const id = randomUUID();
      const amber = await exchange(f, operation("clarification.list", {}, id));
      const silver = await exchange(f, operation("clarification.list", {}, id, secondCase), f.signers[1]);
      assert.equal(amber.status, 200);
      assert.equal(silver.status, 200);
      assert.equal((await exchange(f, rpc("GetTask", { id }))).rpc.result.contextId, `${caseId}:org-amber-pine`);
      assert.equal((await exchange(f, rpc("GetTask", { id }), f.signers[1])).rpc.result.contextId, `${secondCase}:org-silver-birch`);
    });

    await t.test("revocation is checked again for messages and stored tasks", async () => {
      assert.equal((await officer(f, "/access/revoke", "admin-amber-pine", {
        subject: clients[0].agentId, organisation: clients[0].organisation, case: caseId, action: "submit-offer",
      })).status, 303);
      const denied = await exchange(f, rpc("GetTask", { id: f.offerTask }));
      assert.equal(denied.status, 404);
      const blocked = await exchange(f, operation("offer.submit", {
        actionId: "xroad-revoked", offerVersion: "offer-A-v2", amountEur: 51000,
        evidenceIds: ["evidence-A-v2-spec"], confidentialContent: "SYNTHETIC-OFFER-A-V2",
      }));
      assert.equal(blocked.status, 403);
      assert.equal((await officer(f, "/access/grants", "admin-amber-pine", {
        subject: clients[0].agentId, organisation: clients[0].organisation, case: caseId, action: "submit-offer",
      })).status, 303);
      await f.store.run((db) => db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
        .run(caseId, clients[0].organisation));
      const removedMember = await exchange(f, rpc("GetTask", { id: f.offerTask }));
      assert.equal(removedMember.status, 404);
    });
  } finally {
    await f.cleanup();
  }
});

test("shutdown waits for in-flight adapter requests before closing their store", async () => {
  const f = await fixture();
  try {
    const requestBody = signedRequest(f.signers[0], rpc("GetExtendedAgentCard", {}));
    const arrived = once(f.adapter, "request");
    const key = await readFile(f.serverCert.key);
    const cert = await readFile(f.serverCert.cert);
    const ca = await readFile(f.adapterCert.cert);
    let request;
    const response = new Promise((resolveResponse, reject) => {
      request = https.request({
        host: "127.0.0.1", port: f.adapterPort, path: "/rpc", method: "POST", key, cert, ca,
        headers: { "content-type": "application/jose", "a2a-version": "1.0",
          "x-road-client": clients[0].clientId, "x-road-service": serviceId },
      }, (answer) => {
        const chunks = [];
        answer.on("data", (chunk) => chunks.push(chunk));
        answer.on("end", () => resolveResponse({ status: answer.statusCode, body: Buffer.concat(chunks).toString() }));
        answer.on("error", reject);
      });
      request.on("error", reject);
      request.write(requestBody.slice(0, 20));
    });
    await arrived;
    let stopped = false;
    const stopping = f.shutdown().then(() => { stopped = true; });
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(stopped, false);
    request.end(requestBody.slice(20));
    const answer = await response;
    assert.equal(answer.status, 200);
    assert.equal(verifyEnvelope(answer.body, f.buyer.publicKey).requestSha256, sha256(requestBody));
    await stopping;
    assert.equal(stopped, true);
  } finally {
    await f.cleanup();
  }
});

test("a withheld geo-confirmation is signed as withheld, never as an acceptance", async () => {
  process.env.WORKSPACE_STORAGE = "azure-sql-checkpoint";
  process.env.OFFER_CONFIRMATION_MODE = "geo-secondary";
  process.env.OFFER_CONFIRMATION_TIMEOUT_MS = "200";
  const f = await fixture({ geo: true });
  try {
    await prepareCase(f, secondCase, "policy-limits-v7");
    f.datastore.holdReplicationAfter(1);
    const result = await exchange(f, operation("offer.submit", {
      actionId: "xroad-geo-withheld", offerVersion: "offer-C-v2", amountEur: 53000,
      evidenceIds: ["evidence-C-v2-spec", "evidence-C-v2-price"],
      confidentialContent: "SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73",
    }, randomUUID(), secondCase));
    assert.equal(result.status, 503);
    assert.equal(result.rpc.result.task.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(artifact(result).status, "acknowledgement-withheld");
    assert.equal(artifact(result).acknowledged, false);
    f.datastore.resumeReplication();
    const stored = await exchange(f, rpc("GetTask", { id: result.rpc.result.task.id }));
    assert.equal(stored.rpc.result.status.state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(stored.rpc.result.artifacts[0].parts[0].data.acknowledged, false);
  } finally {
    await f.cleanup();
    delete process.env.WORKSPACE_STORAGE;
    delete process.env.OFFER_CONFIRMATION_MODE;
    delete process.env.OFFER_CONFIRMATION_TIMEOUT_MS;
  }
});
