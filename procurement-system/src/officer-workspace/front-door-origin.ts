import type { IncomingMessage, ServerResponse } from "node:http";

// Origin-side restriction for the Azure Front Door private origin (decision: front-door-origin-handoff).
// Front Door stamps every forwarded request and health probe with X-Azure-FDID, its profile's ID. A request that
// names any other profile, or several values, is refused. A request without the header did not pass through Front
// Door: it can only arrive over a private path (the environment's public network access stays disabled), so it falls
// through to the existing guard, which still requires the synthetic access key for everything except /healthz.
export type FrontDoorOriginPolicy = { kind: "disabled" } | { kind: "enabled"; frontDoorId: string };

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function resolveFrontDoorOrigin(env: NodeJS.ProcessEnv): FrontDoorOriginPolicy {
  const mode = env.FRONT_DOOR_ORIGIN_MODE;
  if (mode === undefined || mode === "" || mode === "disabled") return { kind: "disabled" };
  if (mode !== "enabled") throw new Error("Refusing Front Door origin mode: FRONT_DOOR_ORIGIN_MODE must be disabled or enabled");
  const frontDoorId = (env.FRONT_DOOR_ID ?? "").trim().toLowerCase();
  if (!GUID.test(frontDoorId)) throw new Error("Refusing Front Door origin mode: FRONT_DOOR_ID must be the profile's Front Door ID");
  return { kind: "enabled", frontDoorId };
}

// Returns true when the request was fully handled (refused).
export function guardFrontDoorOrigin(policy: FrontDoorOriginPolicy, req: IncomingMessage, res: ServerResponse) {
  if (policy.kind === "disabled") return false;
  const supplied = req.headersDistinct["x-azure-fdid"];
  if (supplied === undefined) return false;
  if (supplied.length === 1 && supplied[0].trim().toLowerCase() === policy.frontDoorId) return false;
  res.writeHead(403, { "content-type": "text/plain" });
  res.end("Forbidden.");
  return true;
}
