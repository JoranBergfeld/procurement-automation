import type { DatabaseSync } from "node:sqlite";
import type { NoticeContext, Organisation } from "../../eforms/notice-xml.ts";

const buyer: NoticeContext["buyer"] = {
  name: "Synthetic Municipality of Näidisvald (fictional)", city: "Näidislinn", postalZone: "00000", nuts: "EE001", country: "EST",
  companyId: "SYNTHETIC-BUYER-0001", phone: "+372 0000000", email: "procurement@naidisvald.example", legalType: "la", activity: "gen-pub",
};
const reviewBody: Organisation = {
  name: "Synthetic Review Body (fictional)", city: "Näidislinn", postalZone: "00000", nuts: "EE001", country: "EST",
  companyId: "SYNTHETIC-REVIEW-0001", phone: "+372 0000001", email: "review@naidisvald.example",
};
const openSupplies: NoticeContext = {
  version: "synthetic-ee-open-supplies@1",
  label: "Synthetic Estonian open procedure, supplies (complete fixture)",
  noticeSubtype: "16", language: "ENG", buyer, reviewBody, procedure: "open", contractNature: "supplies", cpv: "30213100",
  performanceNuts: "EE001", performanceCountry: "EST",
  documentsUrl: "https://procurement.example/synthetic/documents", submissionUrl: "https://procurement.example/synthetic/tenders",
  thresholdOrVoluntaryTedFlag: true, reducedDeadlineBasis: false, tenderPeriodDays: 45, contractMonths: 12,
};

export const noticeContexts: Record<string, NoticeContext> = {
  fixture: openSupplies,
  "simple-unresolved": {
    ...openSupplies,
    version: "synthetic-ee-simple-supplies@1",
    label: "Synthetic Estonian simple procurement (applicable notice subtype unresolved)",
    noticeSubtype: null,
    noticeSubtypeGap: "Which eForms notice subtype the register uses for a below-threshold simple procurement is unresolved " +
      "(docs/research/eforms-publication.md §7.5), so no eForms SDK rules can be selected.",
    procedure: "simple-procurement", thresholdOrVoluntaryTedFlag: false, tenderPeriodDays: 15,
  },
};

export function seedNoticeContexts(db: DatabaseSync): void {
  const insert = db.prepare("INSERT OR IGNORE INTO notice_validation_contexts VALUES (?, ?, 'active')");
  for (const [id, context] of Object.entries(noticeContexts)) insert.run(id, JSON.stringify(context));
}
