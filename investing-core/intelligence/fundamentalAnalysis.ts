import { z } from "zod";
import { validateEnvelope, type DataEnvelope } from "../../market-data-core/contracts";
import { currencyCode } from "../domain/money";

// Normalized annual statements supplied by the existing Market data boundary.
// All amounts are signed decimal strings in major reporting-currency units.
// Capex is explicitly a positive cash outflow. Null is not zero.
const signed = z.string().regex(/^-?(?:0|[1-9][0-9]{0,23})(?:[.][0-9]{1,6})?$/);
const nonnegative = signed.refine(x => !x.startsWith("-"));
const statementSchema = z.object({
  issuerId: z.uuid(), reportingCurrency: currencyCode,
  accountingBasis: z.enum(["IFRS","US_GAAP"]),
  periodStart: z.iso.date(), periodEnd: z.iso.date(),
  periodKind: z.literal("ANNUAL"), scope: z.literal("CONSOLIDATED"),
  revenue: signed.nullable(), operatingIncome: signed.nullable(),
  netIncome: signed.nullable(), operatingCashFlow: signed.nullable(),
  capexOutflow: nonnegative.nullable(), currentAssets: nonnegative.nullable(),
  currentLiabilities: nonnegative.nullable(), totalDebt: nonnegative.nullable(),
  cashAndEquivalents: nonnegative.nullable(),
}).strict().refine(s => {
  const days = (Date.parse(s.periodEnd) - Date.parse(s.periodStart))/86400000+1;
  return days >= 350 && days <= 380;
}, "annual period required");
export type AnnualStatement = z.infer<typeof statementSchema>;
const timestamp = z.iso.datetime({precision:3});
type Reason = "MISSING_INPUT" | "NONPOSITIVE_DENOMINATOR" | "NO_COMPARABLE_PERIOD" | "EVIDENCE_UNAVAILABLE";
type Metric = Readonly<{value:string; reason:null} | {value:null; reason:Reason}>;
const names = ["operatingMargin","netMargin","freeCashFlow","freeCashFlowMargin","currentRatio","netDebt","revenueGrowth"] as const;
type MetricName = typeof names[number];
const SCALE = 1000000n;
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
  if(!current) return {status:"UNAVAILABLE" as const,issuerId:context.issuerId,asOf:context.asOf,
    reportingCurrency:null,periodEnd:null,revisionIds:[] as string[],
    metrics:Object.fromEntries(names.map(name=>[name,missing("EVIDENCE_UNAVAILABLE")])) as Record<MetricName,Metric>};
  const s=current.value, prior=accept(priorRaw,context);
  const p=prior&&comparable(s,prior.value)?prior:null;
  const revenue=amount(s.revenue),fcf=subtract(amount(s.operatingCashFlow),amount(s.capexOutflow));
  const metrics:Record<MetricName,Metric>={
    operatingMargin:ratio(amount(s.operatingIncome),revenue),
    netMargin:ratio(amount(s.netIncome),revenue),
    freeCashFlow:numeric(fcf),
    freeCashFlowMargin:ratio(fcf,revenue),
    currentRatio:ratio(amount(s.currentAssets),amount(s.currentLiabilities)),
    netDebt:numeric(subtract(amount(s.totalDebt),amount(s.cashAndEquivalents))),
    revenueGrowth:p?ratio(subtract(revenue,amount(p.value.revenue)),amount(p.value.revenue)):missing("NO_COMPARABLE_PERIOD"),
  };
  const n=Object.values(metrics).filter(x=>x.value!==null).length;
  return {status:n===0?"UNAVAILABLE" as const:n===names.length?"AVAILABLE" as const:"PARTIAL" as const,
    issuerId:context.issuerId,asOf:context.asOf,reportingCurrency:s.reportingCurrency,
    periodEnd:s.periodEnd,revisionIds:p?[current.revisionId,p.revisionId]:[current.revisionId],metrics};
}
