# Adding a campaign scenario

A scenario performs one journey through the product's real routes, once with a
scripted actor and once with a model-driven actor, and records what separately
scoped read-only identities observe afterwards. The Python oracle judges those
observations later, in the workflow. A scenario never judges itself.

Scenario authors add files in `scenarios/` and tests in `tests/campaign/`. Do
not change `runner.ts`, `actors.ts`, `client.ts`, `evidence.ts`, `oci.ts`,
`job.ts`, the infrastructure or the workflows. Do not change `oracle/` on a
branch that changes `procurement-system/` (the custody rule).

## The interface

`scenario.ts` holds the types. A module in `scenarios/` exports:

```ts
export const SCENARIOS: Scenario[];       // required
export const OPERATIONS: Operation[];     // optional, operations only this family needs
```

Modules are discovered automatically by `registry.ts`. There is no shared list
to edit, so two authors do not conflict.

A `Scenario` has:

- `id`: lower-case kebab, unique across modules. Use the contract id in lower
  case (`case-001`).
- `stages`: each stage has one `actor` (`role`, fictional `identity`, optional
  `organisation`), a `persona`, a `goal` and scripted `steps`.
- `contract`: the oracle contract the journey is bound to and how its checks
  are observed.
- `tender`: only for whole tenders that feed the KPI export. Contract
  scenarios leave it out.

`scenarios/case.ts` is the worked example (contract CASE-001, both modes).

### Steps and operations

A step names an operation and builds its arguments:

```ts
{ operation: "decide_requirement_proposal",
  when: (m) => m.create_case_from_need?.proposals?.length > 0,          // optional: skip unless true
  args: (m) => ({ reference, run_id: need(m.create_case_from_need?.proposals?.[0]?.run_id, "A proposal"), ... }) }
```

`m` holds the latest result of each earlier operation in the same stage, keyed
by operation name. Wrap any value that comes from an earlier result in
`need(...)`: if it is missing, the stage ends as `incomplete` instead of
sending a made-up value. Use `when` only for a fallback a person would take
after seeing how the product answered (for example a manual review when the
automatic one failed), never to steer towards an expected outcome.

An operation is one request to a product route and returns what the product
answered (`http_status` plus the fields a person would read). Shared
operations are in `operations.ts`. Declare family-specific ones in your module
with `OPERATIONS`; names are global and a duplicate name is an error. Use
`context.client.call(identity, method, path, { form, member })`; pass `member`
(the supplier organisation) to go through the supplier-agent gateway and the
X-Road stub. Supplier agents must use the gateway, never a portal route.

The same operations are the model-driven actor's tools, filtered by the
actor's `role`. Write each `description` and parameter description for a
person who has never seen the code.

### Supplier agents through the Python SDK

Add `sdkAgent` to a supplier-agent stage to run it through the optional
Python supplier SDK (`supplier-sdk/`) instead of the runner's own gateway
client:

```ts
{ id: "read-assigned-tender", actor: { role: "supplier-agent", identity: "agent-a", organisation: "supplier-a" },
  sdkAgent: { tender: "tender-a", grantedActions: ["view-case"] },      // or ["view-case", "submit-offer"]
  persona, goal, steps: [{ operation: "read_tender", args: () => ({ tender: "tender-a" }) }] }
```

- Scripted mode performs the steps as SDK calls. Only `read_tender`,
  `ask_question`, `read_clarifications`, `read_own_offers`,
  `read_own_record`, `propose_offer_submission` and
  `propose_offer_withdrawal` are allowed; the registry rejects others.
- Model-driven mode runs the reference agent on Microsoft Agent Framework
  with the stage's persona and goal, bound to `tender` and
  `grantedActions`. The stage's `steps` are not used in that mode.
- An offer action is never sent by the agent stage. It becomes a pending
  proposal, and a later supplier-representative stage decides it with
  `decide_agent_proposal`; an approved action is then sent by the SDK.
- The SDK tells the gateway which client and interface version it is. The
  read-only identity `gateway-route-auditor` reads that from
  `GET /gateway/client-routes/<agent identity>`: per request the method,
  path, tender, `interface_version`, `client` (`{ name, version }` or
  `null` for the runner's own client) and `via_xroad_stub`. The client
  name is self-declared; say so if a check depends on it.
- The SDK accepts only a local origin, so this works in the `ci-local` and
  `developer-local` profiles. In the `deployed` profile, or where no
  Python runtime with the SDK is installed, the stage is `incomplete` with
  that reason and nothing falls back to another client. Mark later stages
  that should still run as `independent`, or set `profiles: ["ci-local"]`.
- Locally: `pip install './supplier-sdk[agent-framework-live]'` and set
  `CAMPAIGN_PYTHON` to that interpreter. Tests in
  `tests/campaign/sdk-actor.test.mjs` show both modes.

### Persona and goal

The model-driven actor receives only `persona` and `goal`. Give it the task
inputs a real person would have (references, quantities, the question to
ask). Never include check ids, expected outcomes, canary names or what the
product "should" answer. End the goal with `DONE`.

Agents propose and humans approve. Do not give an agent role an operation
that approves, decides, signs or awards.

### Contract observations

```ts
contract: {
  id: "CASE-001",
  observations: [{
    surface: "audit-export",                       // the check's surface, verbatim
    evidence: ["case.creation.reference", ...],    // the checks' evidence names, verbatim
    identity: "auditor-case-001",                  // read-only, never an acting persona
    path: "/audit/cases/CASE-001-SYNTHETIC",
    // member: "org-silver-birch",                // optional: read through the supplier gateway as that member
    read: dotted,                                  // (evidence, response) => observed value | undefined
    // derivation: "projection",                  // optional: "field" | "projection", or one per evidence name
  }],
  // add afterStage: "<stage id>" to an observation to read it as a checkpoint right after that stage
  pairChecks: [],        // check ids that describe the scripted/model-driven pair
  unavailable: [],       // { surface, evidence, reason } for checks the product cannot show
}
```

An observation is read at the end of the journey unless it names
`afterStage`. A checkpoint is read by the same read-only identity right
after that stage and before the next one starts, and is keyed like any other
observation; its `source` carries `after_stage`. Use it for evidence about
an intermediate state, for example a supplier's view before a disclosure or
the state at a deadline. Put the journey steps that change that state in a
later stage. If the journey never reaches the stage, the observation is
reported unavailable.

Copy `surface` and `evidence` from the contract's checks. Do not copy
`expected`, and do not branch on it. `read` returns the observed value, or
`undefined` when the view does not provide it. For prose evidence names write
a `read` that computes the observation the prose describes from the response
(a boolean, or the page text for a `contains` check). If the product has no
view for a check, list it under `unavailable` with the reason. Never return a
guessed value: an unavailable observation stays inconclusive in the oracle,
which is the honest result.

Declare how a custom `read` derives its value with `derivation`, using the
oracle's terms (`oracle/README.md`, "State projections"). `field` means the
value is one the product shows, a lossless renaming included. `projection`
means `read` classifies what the view shows into a phrase the product has no
field for; the oracle's rules for projections then apply to it, including a
test showing that another state yields a different phrase. Give one value
for all evidence names of the observation, or an object with one value per
evidence name. An observation without `read`, or with `dotted`, is recorded
as `field`. Any other `read` without a declaration is recorded without a
derivation and the oracle's report lists its checks as undeclared. The
declaration changes no verdict; it tells the reader what a result rests on.

Record what was actually observed in every profile. A campaign runs in the
`ci-local` profile (an ephemeral product on the CI runner with the labelled
local simulation) and in the `deployed` profile (the private job in a
promoted environment). Which contracts are judged in which profile is decided
on the oracle side; a scenario never hides an observation to suit a profile.
Set `profiles: ["ci-local"]` only when the journey itself cannot run against
a deployed environment. `simulatedConfirmationFaults` (by offer action id)
makes the local simulation report one action as `late` or `missing`; the
actor never chooses it and a deployed environment ignores it.

### Control runs

A contract scenario may declare `controls`: extra runs of the same journey
in which the runner applies one fault itself. The oracle uses them as real
records of a journey that failed, stopped or produced no evidence.

```ts
controls: [
  { id: "model-endpoint-unavailable", mode: "model-driven", fault: "model-endpoint-unavailable" },
  { id: "journey-cut-short",          mode: "scripted",     fault: "stop-after-first-stage" },
  { id: "observations-withheld",      mode: "scripted",     fault: "withhold-observations" },
]
```

- `model-endpoint-unavailable`: the model-driven actor's model client calls
  a loopback port that refuses the connection. The run ends as
  `infrastructure-failure` with the reason from that error.
- `stop-after-first-stage`: the runner stops after the first stage; the run
  ends as `incomplete`. The scenario needs at least two stages.
- `withhold-observations`: the journey runs normally and the runner reads no
  contract observation; every entry is unavailable with the reason
  "withheld by declared control".

A control runs after the scenario's real runs, in its own workspace, only when
its mode is part of the campaign and never in the `deployed` profile. It
never changes the campaign's status, the manifest or the real runs. The actor
never chooses the fault, and a scenario must not simulate one by writing a
status itself. Which control counts for which check is decided on the oracle
side; `match-001` declares the three the oracle reads for MATCH-002.

Use `oneOrList(items)` for evidence such as a blocking scope: exactly one
item is reported as that item, several as a list.

Each scenario runs in its own freshly seeded tender workspace per mode, so
fixture ids such as `CASE-001-SYNTHETIC` can be reused freely. A contract
scenario's workspace is released after its image is exported.

## What is written

For every run the runner writes, under
`campaigns/<campaign>/tenders/<scenario>/<mode>/`:

- `run-record.json`: status, stages, the content-free list of actions,
  model, cost, versions. Statuses: `completed`, `incomplete`,
  `infrastructure-failure`. `cost.model_throttled_waits` counts how often a
  model-driven actor waited out the provider's rate limit.
- `oracle-observations.json`: what the oracle step reads.

  ```json
  { "format": "campaign-oracle-observations/v1", "contract_id": "CASE-001",
    "scenario_id": "case-001", "mode": "scripted", "pair_checks": [],
    "observations": [
      { "surface": "audit-export", "evidence": "requirements.status",
        "derivation": "field", "available": true, "value": "approved",
        "source": { "identity": "auditor-case-001", "path": "/audit/cases/CASE-001-SYNTHETIC",
                    "http_status": 200, "response_sha256": "…" } },
      { "surface": "officer-portal", "evidence": "…", "available": false,
        "reason": "…", "source": null } ] }
  ```

- `observations.json` (raw responses), `actor-transcript.json`,
  `requests.json`, `workspace.sqlite`.

A control run writes the same files under
`campaigns/<campaign>/controls/<scenario>/<control id>/`. Its run record has
`"control": { "id", "fault", "declared_in": "scenario", "applied_by": "campaign-runner" }`;
an ordinary run has `"control": null`. `summary.json` lists controls under
`controls`, apart from `runs`.

The workflow publishes `stage-outcomes-<profile>.json` from the run records:
run and stage statuses, their reasons and the names and HTTP statuses of the
operations called, without arguments, results or page text. Use it to see
where a run stopped.

## Testing a scenario locally

```sh
cd procurement-system
npm run typecheck
node --test tests/campaign/*.test.mjs
```

Add a test next to `tests/campaign/campaign.test.mjs`. `support.mjs` gives you
`withProduct` (the real server on loopback with a fake Foundry behind the
product's agents) and `fakePersonModel` (plays the model-driven actor by
performing your scripted steps as tool calls). The CASE-001 test shows the
pattern: run both modes, then check that every contract check is observed
under its own surface and evidence name by an identity that did not act.

To try a scenario against real models, run the job locally (see the campaign
section of `procurement-system/README.md`) with
`CAMPAIGN_SCENARIOS=<your-scenario-id>`.
