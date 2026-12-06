import { createHash } from "node:crypto";

// HTTP access to the product surfaces of one tender workspace: the officer and supplier portal routes and the
// supplier-agent gateway behind the project-owned X-Road stub. Every identity is fictional.
export type CallRecord = {
  at: string; identity: string; surface: "portal" | "gateway"; method: string; path: string;
  status: number; duration_ms: number; response_sha256: string;
};

export type PortalResponse = { status: number; text: string; json: any; location: string | null };

export class InfrastructureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InfrastructureError";
  }
}

export type TargetOptions = {
  target: string;
  accessKey?: string;
  workspace?: string;
  attemptTimeoutMs?: number;
  warmupSeconds?: number;
  /** Local simulation only: the product ignores it wherever a real secondary confirmation is required. */
  simulatedSecondaryConfirmation?: string;
  /** Local simulation only: offer actions, by action identifier, whose simulated confirmation is late or missing. */
  simulatedConfirmationFaults?: Record<string, "late" | "missing">;
  /** How long to keep replaying an offer action whose acknowledgement the product withheld. */
  withheldReplaySeconds?: number;
};

const RETRYABLE = [502, 503, 504];

export class ProductClient {
  readonly calls: CallRecord[] = [];
  readonly #options: TargetOptions;
  readonly #sessions = new Map<string, string>();
  readonly #members = new Map<string, string>();
  #warm = false;

  constructor(options: TargetOptions) {
    this.#options = options;
  }

  /** Mock sessions live in the application's memory; signing in again per stage survives a replica restart. */
  forgetSessions(): void {
    this.#sessions.clear();
    this.#members.clear();
  }

  async #fetch(path: string, init: RequestInit, headers: Record<string, string>): Promise<Response> {
    const deadline = Date.now() + (this.#warm ? 0 : (this.#options.warmupSeconds ?? 180) * 1000);
    for (;;) {
      try {
        const response = await fetch(new URL(path, this.#options.target), {
          ...init, redirect: "manual",
          headers: {
            ...(this.#options.accessKey ? { "x-synthetic-access-key": this.#options.accessKey } : {}),
            ...(this.#options.workspace ? { "x-synthetic-tender-workspace": this.#options.workspace } : {}),
            ...headers,
          },
          signal: AbortSignal.timeout(this.#options.attemptTimeoutMs ?? 120_000),
        });
        if (!RETRYABLE.includes(response.status) || Date.now() >= deadline) {
          this.#warm = true;
          return response;
        }
      } catch (error) {
        if (Date.now() >= deadline) throw new InfrastructureError(`Target unreachable: ${(error as Error).name}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  async #session(identity: string): Promise<string> {
    const known = this.#sessions.get(identity);
    if (known) return known;
    const response = await this.#fetch(`/login?identity=${encodeURIComponent(identity)}`, {}, {});
    const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
    if (response.status !== 303 || !cookie.startsWith("mock_session=")) {
      throw new InfrastructureError(`Mock sign-in for ${identity} returned ${response.status}`);
    }
    this.#sessions.set(identity, cookie);
    return cookie;
  }

  async #member(identity: string, organisation: string): Promise<string> {
    const key = `${identity}|${organisation}`;
    const known = this.#members.get(key);
    if (known) return known;
    const response = await this.#fetch(`/mock/xroad-token?member=${encodeURIComponent(organisation)}`, {},
      { cookie: await this.#session(identity) });
    if (response.status !== 200) throw new InfrastructureError(`X-Road stub member token returned ${response.status}`);
    const token = String((await response.json() as { token: string }).token);
    this.#members.set(key, token);
    return token;
  }

  /** What an external supplier-agent client (the Python SDK actor) needs to reach the gateway as this agent. */
  async credentials(identity: string, organisation: string): Promise<{ base_url: string; agent_token: string; member_token: string; workspace: string | null }> {
    const cookie = await this.#session(identity);
    return { base_url: new URL(this.#options.target).origin, agent_token: cookie.slice("mock_session=".length),
      member_token: await this.#member(identity, organisation), workspace: this.#options.workspace ?? null };
  }

  /** `member` routes the call through the supplier-agent gateway with an X-Road stub member token. */
  async call(identity: string, method: "GET" | "POST", path: string, options: {
    form?: Record<string, string>; member?: string;
  } = {}): Promise<PortalResponse> {
    const started = Date.now();
    const headers: Record<string, string> = { cookie: await this.#session(identity) };
    if (options.member) headers["x-mock-xroad-token"] = await this.#member(identity, options.member);
    if (options.form) headers["content-type"] = "application/x-www-form-urlencoded";
    const offerAction = method === "POST" && /\/offers$/.test(path);
    if (this.#options.simulatedSecondaryConfirmation && offerAction) {
      // The actor never chooses the simulated result; a scenario may declare a fault for one action identifier.
      headers["x-synthetic-secondary-confirmation"] = this.#options.simulatedConfirmationFaults?.[options.form?.action_id ?? ""]
        ?? this.#options.simulatedSecondaryConfirmation;
    }
    const replayUntil = started + (this.#options.withheldReplaySeconds ?? 180) * 1000;
    for (;;) {
      const sent = Date.now();
      const response = await this.#fetch(path, {
        method, ...(options.form ? { body: new URLSearchParams(options.form).toString() } : {}),
      }, headers);
      const bytes = Buffer.from(await response.arrayBuffer());
      const text = bytes.toString("utf8");
      let json: any = null;
      try { json = JSON.parse(text); } catch { json = null; }
      this.calls.push({
        at: new Date(sent).toISOString(), identity, surface: options.member ? "gateway" : "portal", method, path,
        status: response.status, duration_ms: Date.now() - sent,
        response_sha256: createHash("sha256").update(bytes).digest("hex"),
      });
      // The product withholds an offer acknowledgement until the geo-secondary holds the outcome, and asks for a
      // replay of the same action identifier. A replay is the same action, never a new attempt.
      if (offerAction && response.status === 503 && json?.status === "acknowledgement-withheld" && Date.now() < replayUntil) {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        continue;
      }
      return { status: response.status, text, json, location: response.headers.get("location") };
    }
  }

  /** Raw bytes for the workspace image export; the image is evidence, not page content. */
  async download(identity: string, path: string): Promise<{ status: number; bytes: Buffer; sha256: string | null }> {
    const response = await this.#fetch(path, {}, { cookie: await this.#session(identity) });
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), sha256: response.headers.get("x-content-sha256") };
  }
}
