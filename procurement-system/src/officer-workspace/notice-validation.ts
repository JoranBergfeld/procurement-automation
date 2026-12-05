// This is the existing synthetic fixture check, not an executed eForms SDK validator.
export function validateNoticeFixture(title: string, context: string) {
  const result = context !== "fixture" ? "inconclusive" : !title.trim() ? "failed" : "pass";
  const message = result === "inconclusive" ? "Required rules or context are missing."
    : result === "failed" ? "Synthetic fixture requires a title."
    : "Synthetic fixture checks pass; no actual eForms SDK validation was performed.";
  return { result, message, context, fixture_version: "notice-fixture-1", sdk_target: "1.16.0", sdk_executed: false };
}
