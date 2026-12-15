import { z } from "zod";
import {cashFlowReviewTags} from "../../market-data-core/secAnnualStatements";
import { validateEnvelope, type DataEnvelope } from "../../market-data-core/contracts";
import { statementSchema, annualSupplementSchema, annualCapitalEfficiencySchema, type AnnualStatement, type AnnualFacts } from "../../market-data-core/annualStatement";
export type { AnnualStatement } from "../../market-data-core/annualStatement";

const timestamp = z.iso.datetime({precision:3});
type Reason = "MISSING_INPUT" | "NONPOSITIVE_DENOMINATOR" | "NO_COMPARABLE_PERIOD" | "EVIDENCE_UNAVAILABLE";
type Metric = Readonly<{value:string; reason:null} | {value:null; reason:Reason}>;
const names = ["operatingMargin","netMargin","freeCashFlow","freeCashFlowMargin","currentRatio","netDebt","revenueGrowth"] as const;
type MetricName = typeof names[number];
const SCALE = 1000000n;

/** Existing IC5 research freshness bound, shared with canonical current annual evidence.
 * Evaluate at the decision cutoff (not today when replaying a historical decision).
 * Prior comparable annual statements are intentionally exempt. */
export const MAX_CURRENT_ANNUAL_AGE_DAYS = 450;
export function isCurrentAnnualPeriod(periodEnd:string,asOf:string):boolean {
  const age=(Date.parse(asOf.slice(0,10))-Date.parse(periodEnd))/86400000;
  return Number.isFinite(age)&&age>=0&&age<=MAX_CURRENT_ANNUAL_AGE_DAYS;
}
function amount(s: string | null): bigint | null {
  if (s === null) return null;
  const [whole,fraction=""] = s.replace(/^-/,"").split(".");
  return (BigInt(whole)*SCALE+BigInt(fraction.padEnd(6,"0")))*(s.startsWith("-")?-1n:1n);
}
function format(n:bigint):string {
  const magnitude=n<0n?-n:n;
  return (n<0n?"-":"")+(magnitude/SCALE).toString()+"."+(magnitude%SCALE).toString().padStart(6,"0");
}
const missing = (reason:Reason):Metric => ({value:null,reason});
const present = (value:bigint):Metric => ({value:format(value),reason:null});
function subtract(a:bigint|null,b:bigint|null):bigint|null { return a===null||b===null?null:a-b; }
function ratio(a:bigint|null,b:bigint|null):Metric {
  if(a===null||b===null) return missing("MISSING_INPUT");
  if(b<=0n) return missing("NONPOSITIVE_DENOMINATOR");
  const scaled=(a<0n?-a:a)*SCALE;
  return present(((scaled*2n+b)/(2n*b))*(a<0n?-1n:1n));
}
function numeric(a:bigint|null):Metric {return a===null?missing("MISSING_INPUT"):present(a);}
type Context=Readonly<{issuerId:string; asOf:string; observedAt:string; approvedRightsPolicyId:string}>;
type Accepted=DataEnvelope<AnnualStatement>&{status:"AVAILABLE";value:AnnualStatement};
function accept(raw:unknown,ctx:Context):Accepted|null {
  try {
    const envelope=validateEnvelope(raw,(x):x is AnnualStatement=>statementSchema.safeParse(x).success);
    if(envelope.status!=="AVAILABLE"||envelope.schemaVersion!=="1.0"||envelope.quality.flags.length!==0||
       envelope.value.issuerId!==ctx.issuerId||envelope.value.periodEnd>ctx.asOf.slice(0,10)||
       !envelope.publishedAt||Date.parse(envelope.publishedAt)<Date.parse(envelope.value.periodEnd)||
       Date.parse(envelope.publishedAt)>Date.parse(envelope.asKnownAt)||
       Date.parse(envelope.firstSeenAt)>Date.parse(envelope.asKnownAt)||
       [envelope.firstSeenAt,envelope.ingestedAt,envelope.asKnownAt,envelope.publishedAt].some(x=>Date.parse(x)>Date.parse(ctx.asOf))||
       envelope.rights.policyId!==ctx.approvedRightsPolicyId||!envelope.rights.display||
       (envelope.rights.retentionUntil!==null&&Date.parse(envelope.rights.retentionUntil)<=Date.parse(ctx.observedAt))) return null;
    return envelope;
  }catch{return null;}
}
function comparable(current:AnnualStatement,prior:AnnualStatement):boolean {
  return current.issuerId===prior.issuerId&&current.reportingCurrency===prior.reportingCurrency&&
    current.accountingBasis===prior.accountingBasis&&
    Date.parse(current.periodStart)-Date.parse(prior.periodEnd)===86400000;
}
/** Pure evidence-derived analytics. No ranking, forecast, recommendation, order,
 * data collection, persistence or authority. The caller supplies server-verified
 * issuer identity and approved license policy; never a browser-defined policy. */
export function analyzeAnnualFundamentals(currentRaw:unknown,priorRaw:unknown,context:Context){
  const valid=z.object({issuerId:z.uuid(),asOf:timestamp,observedAt:timestamp,
    approvedRightsPolicyId:z.string().min(1).max(256)}).strict().safeParse(context);
  if(!valid.success||Date.parse(context.asOf)>Date.parse(context.observedAt)) throw new Error("FUNDAMENTAL_CONTEXT_INVALID");
  const current=accept(currentRaw,context);
  if(!current||!isCurrentAnnualPeriod(current.value.periodEnd,context.asOf)) return {status:"UNAVAILABLE" as const,issuerId:context.issuerId,asOf:context.asOf,
    reportingCurrency:null,periodEnd:null,revisionIds:[] as string[],
    metrics:Object.fromEntries(names.map(name=>[name,missing("EVIDENCE_UNAVAILABLE")])) as Record<MetricName,Metric>};
  const s=current.value, prior=accept(priorRaw,context);
  const p=prior&&prior.revisionId!==current.revisionId&&comparable(s,prior.value)?prior:null;
  const metrics=calculateAnnualMetrics(s,p?.value??null);
  const n=Object.values(metrics).filter(x=>x.value!==null).length;
  return {status:n===0?"UNAVAILABLE" as const:n===names.length?"AVAILABLE" as const:"PARTIAL" as const,
    issuerId:context.issuerId,asOf:context.asOf,reportingCurrency:s.reportingCurrency,
    periodEnd:s.periodEnd,revisionIds:p?[current.revisionId,p.revisionId]:[current.revisionId],metrics};
}

/** Shared arithmetic. Caller is responsible for validated identity and evidence. */
export function calculateAnnualMetrics(s:AnnualFacts,prior:AnnualFacts|null){
  const p=prior&&s.reportingCurrency===prior.reportingCurrency&&s.accountingBasis===prior.accountingBasis&&Date.parse(s.periodStart)-Date.parse(prior.periodEnd)===86400000?prior:null;
  const revenue=amount(s.revenue),fcf=subtract(amount(s.operatingCashFlow),amount(s.capexOutflow));
  const metrics:Record<MetricName,Metric>={
    operatingMargin:ratio(amount(s.operatingIncome),revenue),
    netMargin:ratio(amount(s.netIncome),revenue),
    freeCashFlow:numeric(fcf),
    freeCashFlowMargin:ratio(fcf,revenue),
    currentRatio:ratio(amount(s.currentAssets),amount(s.currentLiabilities)),
    netDebt:numeric(subtract(amount(s.totalDebt),amount(s.cashAndEquivalents))),
    revenueGrowth:p?ratio(subtract(revenue,amount(p.revenue)),amount(p.revenue)):missing("NO_COMPARABLE_PERIOD"),
  };
  return metrics;
}

/** Research-only supplementary ratios from the same validated annual filing.
 * No EBIT/EBITDA/ROIC approximations or inferred missing balance items.
 * Opening and closing balances must both be positive for average-denominator ratios.
 * Parent net income and parent equity are matched; ROA uses consolidated ProfitLoss.
 * Caller must authenticate source, rights, revision and issuer before invoking.
 */
export function calculateAnnualSupplementMetrics(s:AnnualFacts,prior:AnnualFacts|null,currentRaw:unknown,priorRaw:unknown){
  const currentParsed=annualSupplementSchema.safeParse(currentRaw),priorParsed=annualSupplementSchema.safeParse(priorRaw);
  const c=currentParsed.success&&currentParsed.data.periodEnd===s.periodEnd?currentParsed.data:null;
  const p=prior&&priorParsed.success&&priorParsed.data.periodEnd===prior.periodEnd&&
    s.reportingCurrency===prior.reportingCurrency&&s.accountingBasis===prior.accountingBasis&&Date.parse(s.periodStart)-Date.parse(prior.periodEnd)===86400000?priorParsed.data:null;
  function avgRatio(n:bigint|null,closing:bigint|null,opening:bigint|null):Metric{
    if(!p)return missing("NO_COMPARABLE_PERIOD");
    if(n===null||closing===null||opening===null)return missing("MISSING_INPUT");
    if(closing<=0n||opening<=0n)return missing("NONPOSITIVE_DENOMINATOR");
    // 2*n/(opening+closing), no intermediate rounding.
    return ratio(2n*n,closing+opening);
  }
  return {
    grossMargin:ratio(amount(c?.grossProfit??null),amount(s.revenue)),
    returnOnParentEquity:avgRatio(amount(s.netIncome),amount(c?.parentEquity??null),amount(p?.parentEquity??null)),
    returnOnAssets:avgRatio(amount(c?.consolidatedNetIncome??null),amount(c?.totalAssets??null),amount(p?.totalAssets??null)),
    assetTurnover:avgRatio(amount(s.revenue),amount(c?.totalAssets??null),amount(p?.totalAssets??null)),
    parentEquityToAssets:ratio(amount(c?.parentEquity??null),amount(c?.totalAssets??null)),
  };
}

/** Explicit descriptive measures only: reported D&A is not necessarily operating D&A;
 * weighted-average diluted shares are an EPS denominator, not point-in-time dilution.
 * Neither metric is a substitute for an audited EBITDA or equity bridge. */
export function calculateCapitalEfficiencyMetrics(s:AnnualFacts,prior:AnnualFacts|null,currentRaw:unknown,priorRaw:unknown,supplementRaw:unknown){
  const parsed=annualCapitalEfficiencySchema.safeParse(currentRaw),prev=annualCapitalEfficiencySchema.safeParse(priorRaw),extra=annualSupplementSchema.safeParse(supplementRaw);
  const cur=parsed.success&&parsed.data.periodEnd===s.periodEnd?parsed.data:null;
  const p=prior&&prev.success&&prev.data.periodEnd===prior.periodEnd&&s.reportingCurrency===prior.reportingCurrency&&s.accountingBasis===prior.accountingBasis&&Date.parse(s.periodStart)-Date.parse(prior.periodEnd)===86400000?prev.data:null;
  const assets=extra.success&&extra.data.periodEnd===s.periodEnd?amount(extra.data.totalAssets):null;
  const da=amount(cur?.reportedDepreciationAndAmortization??null),oi=amount(s.operatingIncome);
  const shares=amount(cur?.weightedAverageDilutedShares??null),oldShares=amount(p?.weightedAverageDilutedShares??null);
  return {
    reportedDepreciationAndAmortization:numeric(da),
    operatingIncomePlusReportedDA:numeric(oi===null||da===null?null:oi+da),
    weightedAverageDilutedShares:numeric(shares===0n?null:shares),
    weightedAverageDilutedShareGrowth:!p?missing("NO_COMPARABLE_PERIOD"):shares===0n?missing("NONPOSITIVE_DENOMINATOR"):ratio(subtract(shares,oldShares),oldShares),
    liabilitiesToAssets:ratio(amount(cur?.totalLiabilities??null),assets),
  };
}

/** A separate, non-interchangeable research metric for filings using the
 * broader PaymentsToAcquireProductiveAssets concept. Never add overlapping
 * PP&E/intangible outflows to that total, never fill V1 FCF or DCF inputs. */
export function calculateReportedProductiveAssetCashFlow(s:AnnualFacts,raw:unknown,context:{cik:string;accession:string;asOf:string}){
 const fact=z.object({tag:z.string(),status:z.enum(["AVAILABLE","MISSING","CONFLICT","INVALID"]),value:z.string().regex(/^-?(?:0|[1-9][0-9]{0,23})$/).nullable()}).strict();
 const parsed=z.object({scope:z.literal("SEC_ANNUAL_CASH_FLOW_REVIEW"),authority:z.literal("NONE"),cik:z.string().regex(/^[0-9]{10}$/),
  accession:z.string().regex(/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/),observedAt:timestamp,periodStart:z.iso.date(),periodEnd:z.iso.date(),
  revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/),facts:z.array(fact).length(cashFlowReviewTags.length)}).strict().safeParse(raw);
 const unavailable=(reason:Reason)=>({status:"UNAVAILABLE" as const,authority:"NONE" as const,revisionId:null,operatingCashFlowAfterProductiveAssetPurchases:missing(reason),marginAfterProductiveAssetPurchases:missing(reason),canonicalFcfSubstitution:false});
 if(!parsed.success||!timestamp.safeParse(context.asOf).success)return unavailable("EVIDENCE_UNAVAILABLE");
 const d=parsed.data;
 if(d.cik!==context.cik||d.accession!==context.accession||d.observedAt>context.asOf||d.periodStart!==s.periodStart||d.periodEnd!==s.periodEnd||
  s.reportingCurrency!=="USD"||s.accountingBasis!=="US_GAAP"||!isCurrentAnnualPeriod(s.periodEnd,context.asOf)||
  new Set(d.facts.map(f=>f.tag)).size!==d.facts.length||cashFlowReviewTags.some(tag=>!d.facts.some(f=>f.tag===tag))||d.facts.some(f=>(f.status==="AVAILABLE")!==(f.value!==null)))return unavailable("EVIDENCE_UNAVAILABLE");
 const cf=d.facts.find(f=>f.tag==="NetCashProvidedByUsedInOperatingActivities"),capex=d.facts.find(f=>f.tag==="PaymentsToAcquireProductiveAssets");
 if(!cf||!capex||cf.status!=="AVAILABLE"||capex.status!=="AVAILABLE"||cf.value!==s.operatingCashFlow||capex.value===null||capex.value.startsWith("-"))return unavailable("MISSING_INPUT");
 const net=subtract(amount(cf.value),amount(capex.value));
 return {status:"RESEARCH_ONLY" as const,authority:"NONE" as const,revisionId:d.revisionId,
  operatingCashFlowAfterProductiveAssetPurchases:numeric(net),marginAfterProductiveAssetPurchases:ratio(net,amount(s.revenue)),canonicalFcfSubstitution:false};
}

// Reviewed annual operating-capital adjustments must come from an independent
// server-side evidence process, never inferred from partial SEC debt subtotals.
const reviewedAmount=z.string().regex(/^(?:0|[1-9][0-9]{0,23})(?:[.][0-9]{1,6})?$/);
const reviewedCapitalSchema=z.object({
  issuerId:z.uuid(),currency:z.string().regex(/^[A-Z]{3}$/),accountingBasis:z.enum(["US_GAAP","IFRS"]),
  periodStart:z.iso.date(),periodEnd:z.iso.date(),annualRevisionId:z.string().min(1).max(256),
  priorAnnualRevisionId:z.string().min(1).max(256).nullable(),
  reviewEvidenceId:z.string().min(1).max(256),coverage:z.literal("REVIEWED_OPERATING_CAPITAL_V1"),
  operatingTaxRateBps:z.number().int().min(0).max(10000).nullable(),
  openingInvestedCapital:reviewedAmount.nullable(),closingInvestedCapital:reviewedAmount.nullable(),
  operatingDepreciationAndAmortization:reviewedAmount.nullable(),comprehensiveInterestBearingDebt:reviewedAmount.nullable(),
}).strict();
type ReviewedCapital=z.infer<typeof reviewedCapitalSchema>;
const reviewedMetricNames=["returnOnInvestedCapital","operatingEbitda","totalInterestBearingDebt","reviewedNetDebt"] as const;
/** Calculation boundary only. An independently reviewed envelope is required;
 * structural validation is not authentication of the underlying accounting review.
 * This function has no source adapter, investment authority or persistence. */
export function analyzeReviewedOperatingCapital(currentRaw:unknown,priorRaw:unknown,reviewRaw:unknown,context:Context,approvedReviewPolicyId:string){
  // Reuse the canonical temporal, issuer and rights checks, including current freshness.
  const base=analyzeAnnualFundamentals(currentRaw,priorRaw,context);
  const unavailable=()=>({status:"UNAVAILABLE" as const,authority:"NONE" as const,revisionIds:[] as string[],
    metrics:Object.fromEntries(reviewedMetricNames.map(n=>[n,missing("EVIDENCE_UNAVAILABLE")])) as Record<typeof reviewedMetricNames[number],Metric>});
  if(base.status==="UNAVAILABLE"||!z.string().min(1).max(256).safeParse(approvedReviewPolicyId).success)return unavailable();
  const current=accept(currentRaw,context);if(!current)return unavailable();
  let review:DataEnvelope<ReviewedCapital>;
  try{review=validateEnvelope(reviewRaw,(x):x is ReviewedCapital=>reviewedCapitalSchema.safeParse(x).success);}catch{return unavailable();}
  if(review.status!=="AVAILABLE"||review.schemaVersion!=="1.0"||review.quality.flags.length!==0||
    review.rights.policyId!==approvedReviewPolicyId||!review.rights.display||
    (review.rights.retentionUntil!==null&&Date.parse(review.rights.retentionUntil)<=Date.parse(context.observedAt))||
    !review.publishedAt||Date.parse(review.publishedAt)<Date.parse(current.asKnownAt)||
    Date.parse(review.publishedAt)>Date.parse(review.asKnownAt)||Date.parse(review.firstSeenAt)>Date.parse(review.asKnownAt)||
    [review.publishedAt,review.firstSeenAt,review.ingestedAt,review.asKnownAt].some(x=>Date.parse(x)>Date.parse(context.asOf))||
    base.revisionIds.includes(review.revisionId))return unavailable();
  const r=review.value,s=current.value;
  if(r.issuerId!==s.issuerId||r.currency!==s.reportingCurrency||r.accountingBasis!==s.accountingBasis||
    r.periodStart!==s.periodStart||r.periodEnd!==s.periodEnd||r.annualRevisionId!==current.revisionId)return unavailable();
  const prior=accept(priorRaw,context);
  const matchedPrior=prior&&base.revisionIds[1]===prior.revisionId&&r.priorAnnualRevisionId===prior.revisionId&&
    Date.parse(review.publishedAt)>=Date.parse(prior.asKnownAt);
  const oi=amount(s.operatingIncome),opening=amount(r.openingInvestedCapital),closing=amount(r.closingInvestedCapital),da=amount(r.operatingDepreciationAndAmortization),debt=amount(r.comprehensiveInterestBearingDebt),baseDebt=amount(s.totalDebt);
  const consistentDebt=debt!==null&&(baseDebt===null||baseDebt===debt)?debt:null;
  // ROIC = after-tax operating income / average reviewed operating invested capital.
  // Apply the reviewed operating tax rate and average denominator without intermediate rounding.
  const roic=!matchedPrior?missing("NO_COMPARABLE_PERIOD"):
    oi===null||opening===null||closing===null||r.operatingTaxRateBps===null?missing("MISSING_INPUT"):
    opening<=0n||closing<=0n?missing("NONPOSITIVE_DENOMINATOR"):
    ratio(2n*oi*BigInt(10000-r.operatingTaxRateBps),(opening+closing)*10000n);
  const metrics={returnOnInvestedCapital:roic,
    operatingEbitda:numeric(oi===null||da===null?null:oi+da),
    totalInterestBearingDebt:numeric(consistentDebt),reviewedNetDebt:numeric(subtract(consistentDebt,amount(s.cashAndEquivalents)))};
  const count=Object.values(metrics).filter(m=>m.value!==null).length;
  return {status:count===0?"UNAVAILABLE" as const:count===reviewedMetricNames.length?"AVAILABLE" as const:"PARTIAL" as const,
    authority:"NONE" as const,revisionIds:[...base.revisionIds,review.revisionId],metrics};
}


/** Descriptive annual ratios only. Inputs come from one normalized SEC filing.
 * Cash use is historical and excludes investing and financing flows. */
export function calculateSectorRatios(annual:ReturnType<typeof import("../../market-data-core/secAnnualStatements").normalizeSecIssuerAnnualResearch>){
 const s=annual.current,f=annual.sectorInputs;
 const revenue=amount(s.revenue),operatingCash=amount(s.operatingCashFlow);
 const research=amount(f.ResearchAndDevelopmentExpense);
 const assets=amount(annual.supplement.current.totalAssets);
 const cash=amount(s.cashAndEquivalents);
 return {
   operatingCashFlowMargin:ratio(operatingCash,revenue),
   operatingCashFlowToClosingAssets:ratio(operatingCash,assets),
   cashToClosingAssets:ratio(cash,assets),
   researchExpenseToRevenue:ratio(research,revenue),
   researchExpenseToClosingAssets:ratio(research,assets),
   operatingLeaseCostToRevenue:ratio(amount(f.OperatingLeaseCost),revenue),
   operatingIncomeToInterestExpense:ratio(amount(s.operatingIncome),amount(f.InterestExpense)),
   netOperatingCashUse:numeric(operatingCash===null?null:operatingCash<0n?-operatingCash:0n),
 };
}
