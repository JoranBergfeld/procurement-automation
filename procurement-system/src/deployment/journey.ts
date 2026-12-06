// Private journey: runs as a Container Apps job inside the environment's VNet against the internal app.
// It exercises the scoped core workflow (create and read back a synthetic case) on the expected release, then lists
// the recovery marker offers it can still read and submits a new one through the offer confirmation boundary.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type JourneyOptions = {
  target: string;
  accessKey: string;
  expectedImage: string;
  identity: string;
  recoveryIdentity: string;
  attemptTimeoutMs?: number;
  warmupSeconds?: number;
  offerTimeoutMs?: number;
  requireOfferConfirmation?: boolean;
  // Only the internal deployment serves its release record; a loopback check has none to compare.
  checkRelease?: boolean;
};
type Details = Record<string, unknown>;
const SHOWN = 10;

export async function runJourney(options: JourneyOptions): Promise<{ status: "succeeded" | "failed"; details: Details }> {
  const { target, accessKey: key, expectedImage } = options;
  const { identity, recoveryIdentity } = options;
  if (!identity || !recoveryIdentity) throw new Error("Journey and recovery identities must be configured");
  const attemptTimeoutMs = options.attemptTimeoutMs ?? 15_000;
  // The test environment scales to zero, so the first requests can stall or get 502-504 while a replica starts.
  const warmupDeadline = Date.now() + (options.warmupSeconds ?? 180) * 1000;

  async function call(path: string, init: RequestInit = {}, as = identity, timeoutMs = attemptTimeoutMs) {
    return fetch(new URL(path, target), {
      ...init,
      redirect: "manual",
      headers: { "x-synthetic-access-key": key, authorization: `Bearer ${as}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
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

  // Every earlier marker this region can still read, then one new marker offer through the confirmation boundary.
  async function offerRecovery(): Promise<Details> {
    const before = await call("/recovery/exercise/offers", {}, recoveryIdentity);
    if (before.status !== 200) return { status: "unavailable", reason: `marker list returned ${before.status}` };
    const listed = await before.json() as { confirmation_mode: string; submissions: Details[] };
    const readable = listed.submissions.map((s) => ({
      action_id: s.action_id, status: s.status, acknowledged: s.acknowledged, secondary_confirmation: s.secondary_confirmation,
      evidence_integrity: (s.protected_evidence as Details | undefined)?.integrity ?? null,
      primary_committed_at: (s.confirmation as Details | undefined)?.primary_committed_at ?? null,
      confirmed_at: ((s.confirmation ?? s.simulated_confirmation) as Details | undefined)?.confirmed_at ?? null,
      outcome_recorded_at: s.resolved_at ?? null,
      secondary_server: (s.confirmation as Details | undefined)?.secondary_server ?? null,
    }));
    const actionId = `RECOVERY-${new Date().toISOString().replace(/[^0-9]/g, "")}-${Math.random().toString(36).slice(2, 8)}`;
    const submittedAt = new Date().toISOString();
    const response = await call("/recovery/exercise/offers", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ action_id: actionId }).toString(),
    }, recoveryIdentity, options.offerTimeoutMs ?? 90_000);
    const body = await response.json().catch(() => ({})) as Details;
    return {
      status: body.status ?? "unknown", confirmation_mode: listed.confirmation_mode,
      marker: {
        action_id: actionId, http_status: response.status, status: body.status ?? null, acknowledged: body.acknowledged ?? null,
        secondary_confirmation: body.secondary_confirmation ?? null, submitted_at: submittedAt, responded_at: new Date().toISOString(),
      },
      readable_before_marker: { total: readable.length, accepted: readable.filter((s) => s.status === "accepted").length, latest: readable.slice(-SHOWN) },
    };
  }

  let release: { image: string; synthetic_only: boolean } | null = null;
  if (options.checkRelease !== false) {
    const releaseResponse = await warmCall("/deployment/release");
    if (releaseResponse.status !== 200) throw new Error(`release endpoint returned ${releaseResponse.status}`);
    release = await releaseResponse.json() as { image: string; synthetic_only: boolean };
    if (release.image !== expectedImage || release.synthetic_only !== true) {
      return { status: "failed", details: { reason: "running release does not match the expected synthetic release", release } };
    }
  }
  // Earlier journey cases this region can read: ordinary records that are not fenced on the geo-secondary.
  const listing = await call("/cases");
  const earlier = listing.status === 200 ? [...new Set((await listing.text()).match(/JOURNEY-\d+-SYNTHETIC/g) ?? [])].sort() : null;
  const reference = `JOURNEY-${Date.now()}-SYNTHETIC`;
  const created = await call("/cases", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ reference, need: "Synthetic recovery journey", quantity: "1" }).toString(),
  });
  if (created.status !== 303) throw new Error(`case creation returned ${created.status}`);
  const createdAt = new Date().toISOString();
  const readBack = await call(`/cases/${reference}`);
  if (readBack.status !== 200) throw new Error(`case read-back returned ${readBack.status}`);
  let offer: Details;
  try { offer = await offerRecovery(); } catch (error) { offer = { status: "unavailable", reason: (error as Error).message }; }
  // Whether the decisions this region can read still have the supporting evidence they refer to.
  let consistency: Details;
  try {
    const checked = await call("/recovery/exercise/evidence-consistency", {}, recoveryIdentity);
    const body = checked.status === 200 ? await checked.json() as Details : null;
    consistency = body ? { status: body.status, decisions_checked: body.decisions_checked, checked_at: body.checked_at,
      inconsistencies: (body.inconsistencies as unknown[]).slice(0, SHOWN), inconsistency_count: (body.inconsistencies as unknown[]).length }
      : { status: "unavailable", reason: `evidence check returned ${checked.status}` };
  } catch (error) { consistency = { status: "unavailable", reason: (error as Error).message }; }
  const details = {
    case_reference: reference, case_created_at: createdAt, release,
    journey_cases_readable_before: earlier ? { total: earlier.length, latest: earlier.slice(-SHOWN) } : null,
    offer_recovery: offer, evidence_consistency: consistency,
  };
  // The offer boundary is reported on every run but decides the outcome only when the caller requires it.
  if (options.requireOfferConfirmation && offer.status !== "accepted") {
    return { status: "failed", details: { reason: "the recovery marker offer was not acknowledged", ...details } };
  }
  return { status: "succeeded", details };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.env.JOURNEY_TARGET_URL;
  const finish = (status: "succeeded" | "failed", details: Details) => {
    console.log(JSON.stringify({ status, at: new Date().toISOString(), target, synthetic_only: true, ...details }));
    process.exitCode = status === "succeeded" ? 0 : 1;
  };
  try {
    if (!target || !process.env.SYNTHETIC_ACCESS_KEY || !process.env.EXPECTED_RELEASE_IMAGE ||
        !process.env.JOURNEY_IDENTITY || !process.env.JOURNEY_RECOVERY_OPERATOR) {
      throw new Error("JOURNEY_TARGET_URL, SYNTHETIC_ACCESS_KEY, EXPECTED_RELEASE_IMAGE, JOURNEY_IDENTITY and JOURNEY_RECOVERY_OPERATOR are required");
    }
    const result = await runJourney({
      target, accessKey: process.env.SYNTHETIC_ACCESS_KEY, expectedImage: process.env.EXPECTED_RELEASE_IMAGE,
      identity: process.env.JOURNEY_IDENTITY,
      recoveryIdentity: process.env.JOURNEY_RECOVERY_OPERATOR,
      attemptTimeoutMs: Number(process.env.JOURNEY_ATTEMPT_TIMEOUT_MS ?? 15_000),
      warmupSeconds: Number(process.env.JOURNEY_WARMUP_SECONDS ?? 180),
      requireOfferConfirmation: process.env.JOURNEY_REQUIRE_OFFER_CONFIRMATION === "true",
    });
    finish(result.status, result.details);
  } catch (error) {
    finish("failed", { reason: (error as Error).message });
  }
}
