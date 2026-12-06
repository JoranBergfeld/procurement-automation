// The comparison the oracle makes for each check, so a scenario test can say which checks an observation file would
// pass, fail or leave inconclusive. Expected values are read from the contract here only; scenarios never see them.
export function verdicts(contract, file) {
  return Object.fromEntries(contract.checks.map((check) => {
    const observed = file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence);
    if (!observed?.available) return [check.id, "inconclusive"];
    const same = JSON.stringify(sorted(observed.value)) === JSON.stringify(sorted(check.expected));
    return [check.id, (check.kind === "forbidden" ? !same : same) ? "pass" : "fail"];
  }));
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  return value;
}
