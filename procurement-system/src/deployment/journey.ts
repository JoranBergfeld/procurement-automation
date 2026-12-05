// Private journey: runs as a Container Apps job inside the environment's VNet against the internal app.
// It exercises the scoped core workflow (create and read back a synthetic case) on the expected release.
const target = process.env.JOURNEY_TARGET_URL;
const key = process.env.SYNTHETIC_ACCESS_KEY;
const expectedImage = process.env.EXPECTED_RELEASE_IMAGE;
const identity = process.env.JOURNEY_IDENTITY ?? "officer-case-001";
const attemptTimeoutMs = Number(process.env.JOURNEY_ATTEMPT_TIMEOUT_MS ?? 15_000);
// The test environment scales to zero, so the first requests can stall or get 502-504 while a replica starts.
const warmupDeadline = Date.now() + Number(process.env.JOURNEY_WARMUP_SECONDS ?? 180) * 1000;

function finish(status: "succeeded" | "failed", details: Record<string, unknown>) {
  console.log(JSON.stringify({ status, at: new Date().toISOString(), target, synthetic_only: true, ...details }));
  process.exitCode = status === "succeeded" ? 0 : 1;
}

async function call(path: string, init: RequestInit = {}) {
  const response = await fetch(new URL(path, target), {
    ...init,
    redirect: "manual",
    headers: { "x-synthetic-access-key": key ?? "", authorization: `Bearer ${identity}`, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(attemptTimeoutMs),
  });
  return response;
}

async function warmCall(path: string) {
  for (;;) {
    try {
      const response = await call(path);
      if (![502, 503, 504].includes(response.status) || Date.now() >= warmupDeadline) return response;
    } catch (error) {
      if (Date.now() >= warmupDeadline) throw error;
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

async function main() {
  if (!target || !key || !expectedImage) throw new Error("JOURNEY_TARGET_URL, SYNTHETIC_ACCESS_KEY and EXPECTED_RELEASE_IMAGE are required");
  const releaseResponse = await warmCall("/deployment/release");
  if (releaseResponse.status !== 200) throw new Error(`release endpoint returned ${releaseResponse.status}`);
  const release = await releaseResponse.json() as { image: string; synthetic_only: boolean };
  if (release.image !== expectedImage || release.synthetic_only !== true) {
    return finish("failed", { reason: "running release does not match the expected synthetic release", release });
  }
  const reference = `JOURNEY-${Date.now()}-SYNTHETIC`;
  const created = await call("/cases", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ reference, need: "Synthetic recovery journey", quantity: "1" }).toString(),
  });
  if (created.status !== 303) throw new Error(`case creation returned ${created.status}`);
  const readBack = await call(`/cases/${reference}`);
  if (readBack.status !== 200) throw new Error(`case read-back returned ${readBack.status}`);
  finish("succeeded", { case_reference: reference, release });
}

main().catch((error: Error) => finish("failed", { reason: error.message }));
