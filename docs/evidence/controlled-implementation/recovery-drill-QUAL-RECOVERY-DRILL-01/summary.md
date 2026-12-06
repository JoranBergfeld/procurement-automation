# Recovery drill QUAL-RECOVERY-DRILL-01 (qualification, 2026-12-06)

A real, planned SQL failover and failback in the synthetic `qualification`
environment (`rg-procurement-qualification-synthetic`, Sweden Central primary,
France Central standby), around the regional private journeys. The environment
ran the release built from main `eb519b5`
(`officer-workspace@sha256:307cf89f…`, promotion run 47593089509).

This is **measured evidence on a real clock**. It is not judged against contract
DEPLOY-002, which is judged on a controlled-clock exercise in the local
simulation. All data is synthetic. It shows the mechanics of a planned failover
once; it does not establish a recovery objective, an SLA or behaviour in an
unplanned outage.

**Operator and approval.** The operator was an AI agent session
(`agent-offer-geo-confirmation-failover-session`), not a person. The recorded
approval is the repository owner's delegated instruction of 2026-12-05
(recorded 21:10:20Z), not a separate approval of this failover by a named
person. The approval and the authorised-operator list were supplied by the same
agent that ran the drill, so `authorized_at_action: true` is self-declared.

## Outcome

Restored. The drill exited with `restored (failed over and back)`. Read from
Azure afterwards: `sql-procurement-qual-pri-pcx3je` is primary, the France
Central server is secondary, and `ca-procurement-qual-pri--0000005` is active
with all traffic. Nothing was left failed over.

## Measured values (UTC)

| | Value |
|---|---|
| Exercise opened / finished | 02:04:54 / 02:36:52 (32 min) |
| Outage injected (primary revision deactivated) | 02:15:48 |
| Planned failover to France Central | 02:15:48 to 02:17:30, 102 s, no data loss allowed |
| Standby journey execution (Azure job times) | 02:17:42 to 02:18:17, first attempt |
| New offer accepted in France Central, by its own action timestamp | 02:18:08, 140 s after the outage |
| Drill read the successful standby journey | 02:25:10, 562 s after the outage |
| Planned failback to Sweden Central | 02:25:10 to 02:26:13, 63 s |
| Primary revision reactivated | 02:26:20; the primary app was stopped for 632 s |
| Primary journey after failback (Azure job times) | 02:26:27 to 02:27:21, first attempt |

**Recovery time.** The drill records 562 s (reported as 9 minutes) from the
outage to the moment it had read a successful standby journey. About 413 s of
that is the wait for the journey's output to reach Log Analytics; the journey
itself had finished 149 s after the outage. The 562 s figure is the drill's own
measurement. The 140 s and 149 s figures come from the journey's action
timestamp and Azure's job times, not from the drill's clock. The `met` status in
the evidence compares 9 minutes with the provisional four-hour recovery time in
the [deployment envelope decision](../../../decisions/azure-deployment-envelope.md);
that figure is provisional, not an agreed objective or an SLA.

**Recovery point.** No loss was observed in this planned failover:

- The marker offer acknowledged 622 s before the outage, after geo-secondary
  confirmation, was present after failover with status `accepted` and its
  supporting evidence verified.
- One sampled ordinary record written 622 s before the outage was present.
- After failback the primary could read all five earlier accepted markers and
  accepted a new one with `positive-geo-secondary`.

A planned failover synchronises before switching, so this says nothing about
the recovery point in an unplanned outage, which is recorded as
`not-established`. Nothing was written in the last ten minutes before the
outage, so no record close to the outage was tested.

**Reverse direction.** While France Central was primary, a new offer was
acknowledged there after confirmation by the Sweden Central server
(`positive-geo-secondary`).

**Evidence consistency.** The check found no inconsistency in any of the three
journeys: 22 decisions before the outage, 23 after failover, 24 after failback.
Records and evidence live in one SQL checkpoint, so they move together; the
check does not cover a separate evidence store, tender workspace images or the
ledger digest (`unverified`).

## Limits

- One run. Planned failover only. No forced failover, no measured replication lag.
- The standby application tier was already running; only SQL moved.
- The operator, the approval record and the reading of the results are all the
  same agent session. No person or independent identity observed the drill.
- The recovery time is dominated by how long Log Analytics takes to show job
  output (7 to 9.5 minutes for each of the three journeys in this run).

## Files

| File | What it is |
|---|---|
| `recovery-exercise.jsonl` | Every event the drill recorded, including the three journeys' outputs. Holds identifiers, times, statuses and resource names; no offer content. SHA-256 `06852e66535d05a0b3df18e2c308751e7b41d3973e627b05421f20ae4250c5fd`. |
| `recovery-evidence.json` | The evidence built from that log, labelled `measured-real-clock-drill`, `contract: null`. |

Rebuild the evidence from the log, from `procurement-system`:

```sh
node scripts/recovery-exercise.mjs --replay <path>/recovery-exercise.jsonl --sql-failover --evidence recovery-evidence.json
```

The command and required roles are in `procurement-system/README.md`, "Regional
recovery exercise". See also
[the decision record](../../../decisions/regional-recovery-exercise.md).
