export type AssumedRecordSchedule = {
  type: string; occurredAt?: string; awardAt?: string; held?: boolean;
};

/** Conditional synthetic minimums, not an approved authority records schedule. */
export function assumedRetentionExpiry(record: AssumedRecordSchedule): string | null {
  if (record.held) return null;
  const months = record.type === "ai-log" ? 6 : record.type === "procurement-document" ? 36 : null;
  const start = record.type === "ai-log" ? record.occurredAt : record.awardAt;
  if (months === null || !start) return null;
  const date = new Date(start);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== start) {
    throw new Error("Retention trigger must be an explicit UTC timestamp");
  }
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString();
}
