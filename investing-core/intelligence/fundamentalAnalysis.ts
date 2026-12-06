import { z } from "zod";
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
