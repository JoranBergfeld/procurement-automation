// Azure SQL and its geo-secondary are unavailable locally. This models only their boundary: an atomic
// compare-and-set on the primary and a secondary that holds a committed version once replication reaches it.
export function regionalDatastore(seed, { hasSecondary = true } = {}) {
  let primary = { version: 1, bytes: seed };
  let secondary = { version: 1 };
  let held = false;
  let commitsUntilHold = Infinity;
  let commitsUntilOutage = Infinity;
  let primaryClock = () => new Date();
  const waiters = new Set();
  const replicate = () => {
    if (held) return;
    secondary = { version: primary.version };
    for (const wake of waiters) wake();
    if (--commitsUntilHold <= 0) held = true;
  };
  const repository = {
    async load() { return { ...primary }; },
    async compareExchange(expected, bytes) {
      if (primary.version !== expected) throw new Error("Checkpoint conflict");
      if (--commitsUntilOutage <= 0) { commitsUntilOutage = Infinity; throw new Error("Primary unavailable"); }
      primary = { version: expected + 1, bytes };
      replicate();
      return { committedAt: primaryClock().toISOString() };
    },
    async close() {},
  };
  if (hasSecondary) {
    repository.confirmOnSecondary = async (commit, timeoutMs) => {
      const started = Date.now();
      while (secondary.version < commit.version) {
        const remaining = timeoutMs - (Date.now() - started);
        if (remaining <= 0) break;
        await new Promise((resolve) => {
          const wake = () => { clearTimeout(timer); waiters.delete(wake); resolve(); };
          const timer = setTimeout(wake, remaining);
          waiters.add(wake);
        });
      }
      const confirmed = secondary.version >= commit.version;
      return {
        confirmed, method: "modelled-secondary-read", checkpoint_version: commit.version, checkpoint_sha256: commit.sha256,
        primary_committed_at: commit.committedAt, primary_server: "modelled-primary", secondary_server: "modelled-secondary",
        secondary_version: secondary.version, secondary_observed_at: new Date().toISOString(),
        confirmed_at: confirmed ? new Date().toISOString() : null,
        elapsed_ms: Date.now() - started, timeout_ms: timeoutMs, failure: confirmed ? null : "secondary-behind-at-timeout",
      };
    };
  }
  return {
    repository,
    holdReplication() { held = true; },
    holdReplicationAfter(commits) { commitsUntilHold = commits; },
    failCommit(nth) { commitsUntilOutage = nth; },
    setPrimaryClock(clock) { primaryClock = clock; },
    resumeReplication() { held = false; commitsUntilHold = Infinity; replicate(); },
    versions: () => ({ primary: primary.version, secondary: secondary.version }),
  };
}

