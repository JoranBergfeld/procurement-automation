// Generates the eForms notice XML that the pinned SDK validates. Only notice subtype 16 (contract notice,
// Directive 2014/24/EU, standard regime) is supported. The element structure follows the SDK's own
// cn_24_minimal example (eForms SDK, Publications Office of the European Union, CC BY 4.0); every value is synthetic.
import { createHash } from "node:crypto";

export type Organisation = {
  name: string; city: string; postalZone: string; nuts: string; country: string;
  companyId: string; phone: string; email: string;
};

export type NoticeContext = {
  version: string;
  label: string;
  // Null when the applicable eForms notice subtype has not been established for this kind of procedure.
  noticeSubtype: string | null;
  noticeSubtypeGap?: string;
  language: string;
  buyer: Organisation & { legalType: string; activity: string };
  reviewBody: Organisation;
  procedure: string;
  contractNature: "supplies" | "services" | "works";
  cpv: string;
  performanceNuts: string;
  performanceCountry: string;
  documentsUrl: string;
  submissionUrl: string;
  // RHS § 45(6): whether the value reaches the international threshold or voluntary transmission is requested.
  thresholdOrVoluntaryTedFlag: boolean;
  reducedDeadlineBasis: boolean;
  tenderPeriodDays: number;
  contractMonths: number;
};

export type NoticeContent = {
  caseReference: string;
  version: number;
  title: string;
  description: string;
  sdkVersion: string;
  dispatch: Date;
};

const escape = (value: string) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function uuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${"89ab"[Number.parseInt(hex[16], 16) % 4]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const isoDate = (date: Date) => date.toISOString().slice(0, 10);

export function tenderDeadline(context: NoticeContext, dispatch: Date): Date {
  return new Date(Date.UTC(dispatch.getUTCFullYear(), dispatch.getUTCMonth(), dispatch.getUTCDate() + context.tenderPeriodDays, 10));
}

function organisation(id: string, language: string, party: Organisation): string {
  return `<efac:Organization><efac:Company>
    <cac:PartyIdentification><cbc:ID schemeName="organization">${id}</cbc:ID></cac:PartyIdentification>
    <cac:PartyName><cbc:Name languageID="${language}">${escape(party.name)}</cbc:Name></cac:PartyName>
    <cac:PostalAddress><cbc:CityName>${escape(party.city)}</cbc:CityName><cbc:PostalZone>${escape(party.postalZone)}</cbc:PostalZone>
      <cbc:CountrySubentityCode listName="nuts">${escape(party.nuts)}</cbc:CountrySubentityCode>
      <cac:Country><cbc:IdentificationCode listName="country">${escape(party.country)}</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
    <cac:PartyLegalEntity><cbc:CompanyID>${escape(party.companyId)}</cbc:CompanyID></cac:PartyLegalEntity>
    <cac:Contact><cbc:Telephone>${escape(party.phone)}</cbc:Telephone><cbc:ElectronicMail>${escape(party.email)}</cbc:ElectronicMail></cac:Contact>
  </efac:Company></efac:Organization>`;
}

export function buildContractNotice(content: NoticeContent, context: NoticeContext): string {
  if (context.noticeSubtype !== "16") throw new Error("Only eForms notice subtype 16 can be generated");
  const language = escape(context.language);
  const deadline = tenderDeadline(context, content.dispatch);
  // A field without a value is left out rather than emitted empty, so the SDK's own mandatory rules report it.
  const text = (element: string, value: string) => value.trim() ? `<cbc:${element} languageID="${language}">${escape(value.trim())}</cbc:${element}>` : "";
  const project = `${text("Name", content.title)}${text("Description", content.description)}
    <cbc:ProcurementTypeCode listName="contract-nature">${escape(context.contractNature)}</cbc:ProcurementTypeCode>
    <cac:MainCommodityClassification><cbc:ItemClassificationCode listName="cpv">${escape(context.cpv)}</cbc:ItemClassificationCode></cac:MainCommodityClassification>
    <cac:RealizedLocation><cac:Address><cbc:CountrySubentityCode listName="nuts">${escape(context.performanceNuts)}</cbc:CountrySubentityCode>
      <cac:Country><cbc:IdentificationCode listName="country">${escape(context.performanceCountry)}</cbc:IdentificationCode></cac:Country></cac:Address></cac:RealizedLocation>`;
  const party = (id: string) => `<cac:PartyIdentification><cbc:ID schemeName="organization">${id}</cbc:ID></cac:PartyIdentification>`;
  const requirement = (list: string, code: string) => `<cac:TendererQualificationRequest><cac:SpecificTendererRequirement>
    <cbc:TendererRequirementTypeCode listName="${list}">${code}</cbc:TendererRequirementTypeCode></cac:SpecificTendererRequirement></cac:TendererQualificationRequest>`;
  const execution = (list: string, code: string) => `<cac:ContractExecutionRequirement>
    <cbc:ExecutionRequirementCode listName="${list}">${code}</cbc:ExecutionRequirementCode></cac:ContractExecutionRequirement>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ContractNotice xmlns="urn:oasis:names:specification:ubl:schema:xsd:ContractNotice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2" xmlns:efac="http://data.europa.eu/p27/eforms-ubl-extension-aggregate-components/1" xmlns:efext="http://data.europa.eu/p27/eforms-ubl-extensions/1" xmlns:efbc="http://data.europa.eu/p27/eforms-ubl-extension-basic-components/1">
  <ext:UBLExtensions><ext:UBLExtension><ext:ExtensionContent><efext:EformsExtension>
    <efac:NoticeSubType><cbc:SubTypeCode listName="notice-subtype">16</cbc:SubTypeCode></efac:NoticeSubType>
    <efac:Organizations>${organisation("ORG-0001", language, context.buyer)}${organisation("ORG-0002", language, context.reviewBody)}</efac:Organizations>
  </efext:EformsExtension></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>
  <cbc:UBLVersionID>2.3</cbc:UBLVersionID>
  <cbc:CustomizationID>eforms-sdk-${escape(content.sdkVersion.split(".").slice(0, 2).join("."))}</cbc:CustomizationID>
  <cbc:ID schemeName="notice-id">${uuid(`notice|${content.caseReference}|${content.version}`)}</cbc:ID>
  <cbc:ContractFolderID>${uuid(`procedure|${content.caseReference}`)}</cbc:ContractFolderID>
  <cbc:IssueDate>${isoDate(content.dispatch)}+00:00</cbc:IssueDate>
  <cbc:IssueTime>${content.dispatch.toISOString().slice(11, 19)}+00:00</cbc:IssueTime>
  <cbc:VersionID>01</cbc:VersionID>
  <cbc:RegulatoryDomain>32014L0024</cbc:RegulatoryDomain>
  <cbc:NoticeTypeCode listName="competition">cn-standard</cbc:NoticeTypeCode>
  <cbc:NoticeLanguageCode>${language}</cbc:NoticeLanguageCode>
  <cac:ContractingParty>
    <cac:ContractingPartyType><cbc:PartyTypeCode listName="buyer-legal-type">${escape(context.buyer.legalType)}</cbc:PartyTypeCode></cac:ContractingPartyType>
    <cac:ContractingActivity><cbc:ActivityTypeCode listName="authority-activity">${escape(context.buyer.activity)}</cbc:ActivityTypeCode></cac:ContractingActivity>
    <cac:Party>${party("ORG-0001")}</cac:Party>
  </cac:ContractingParty>
  <cac:TenderingTerms>${requirement("exclusion-grounds-source", "epo-procurement-document")}</cac:TenderingTerms>
  <cac:TenderingProcess>
    <cbc:ProcedureCode listName="procurement-procedure-type">${escape(context.procedure)}</cbc:ProcedureCode>
    <cac:ProcessJustification><cbc:ProcessReasonCode listName="accelerated-procedure">false</cbc:ProcessReasonCode></cac:ProcessJustification>
  </cac:TenderingProcess>
  <cac:ProcurementProject>${project}</cac:ProcurementProject>
  <cac:ProcurementProjectLot>
    <cbc:ID schemeName="Lot">LOT-0001</cbc:ID>
    <cac:TenderingTerms>
      <cbc:VariantConstraintCode listName="permission">not-allowed</cbc:VariantConstraintCode>
      <cbc:FundingProgramCode listName="eu-funded">no-eu-funds</cbc:FundingProgramCode>
      <cac:CallForTendersDocumentReference><cbc:ID>DOC-${escape(content.caseReference)}</cbc:ID><cbc:DocumentType>non-restricted-document</cbc:DocumentType>
        <cac:Attachment><cac:ExternalReference><cbc:URI>${escape(context.documentsUrl)}</cbc:URI></cac:ExternalReference></cac:Attachment></cac:CallForTendersDocumentReference>
      ${requirement("reserved-procurement", "none")}${requirement("selection-criteria-source", "epo-procurement-document")}
      ${execution("reserved-execution", "no")}${execution("einvoicing", "required")}${execution("ecatalog-submission", "allowed")}
      <cac:TenderRecipientParty><cbc:EndpointID>${escape(context.submissionUrl)}</cbc:EndpointID>${party("ORG-0001")}</cac:TenderRecipientParty>
      <cac:TenderValidityPeriod><cbc:DurationMeasure unitCode="MONTH">3</cbc:DurationMeasure></cac:TenderValidityPeriod>
      <cac:AppealTerms>
        <cac:PresentationPeriod><cbc:Description languageID="${language}">Synthetic review period for demonstration only.</cbc:Description></cac:PresentationPeriod>
        <cac:AppealInformationParty>${party("ORG-0001")}</cac:AppealInformationParty>
        <cac:AppealReceiverParty>${party("ORG-0002")}</cac:AppealReceiverParty>
      </cac:AppealTerms>
      <cac:Language><cbc:ID>${language}</cbc:ID></cac:Language>
      <cac:PostAwardProcess><cbc:ElectronicOrderUsageIndicator>true</cbc:ElectronicOrderUsageIndicator><cbc:ElectronicPaymentUsageIndicator>true</cbc:ElectronicPaymentUsageIndicator></cac:PostAwardProcess>
    </cac:TenderingTerms>
    <cac:TenderingProcess>
      <cbc:SubmissionMethodCode listName="esubmission">required</cbc:SubmissionMethodCode>
      <cbc:GovernmentAgreementConstraintIndicator>true</cbc:GovernmentAgreementConstraintIndicator>
      <cac:TenderSubmissionDeadlinePeriod><cbc:EndDate>${isoDate(deadline)}+00:00</cbc:EndDate><cbc:EndTime>10:00:00+00:00</cbc:EndTime></cac:TenderSubmissionDeadlinePeriod>
      <cac:OpenTenderEvent><cbc:OccurrenceDate>${isoDate(deadline)}+00:00</cbc:OccurrenceDate><cbc:OccurrenceTime>10:00:00+00:00</cbc:OccurrenceTime>
        <cac:OccurenceLocation><cbc:Description languageID="${language}">Electronic opening on the synthetic platform.</cbc:Description></cac:OccurenceLocation></cac:OpenTenderEvent>
      <cac:AuctionTerms><cbc:AuctionConstraintIndicator>false</cbc:AuctionConstraintIndicator></cac:AuctionTerms>
      <cac:ContractingSystem><cbc:ContractingSystemTypeCode listName="framework-agreement">none</cbc:ContractingSystemTypeCode></cac:ContractingSystem>
      <cac:ContractingSystem><cbc:ContractingSystemTypeCode listName="dps-usage">none</cbc:ContractingSystemTypeCode></cac:ContractingSystem>
    </cac:TenderingProcess>
    <cac:ProcurementProject><cbc:ID schemeName="InternalID">${escape(content.caseReference)}</cbc:ID>${project}
      <cac:PlannedPeriod><cbc:DurationMeasure unitCode="MONTH">${context.contractMonths}</cbc:DurationMeasure></cac:PlannedPeriod>
    </cac:ProcurementProject>
  </cac:ProcurementProjectLot>
</ContractNotice>
`;
}
