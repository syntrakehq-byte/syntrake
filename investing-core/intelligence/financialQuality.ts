import {z} from "zod";
import {isCurrentAnnualPeriod,type calculateAnnualMetrics} from "./fundamentalAnalysis";

const axes=["operatingMargin","netMargin","freeCashFlowMargin","revenueGrowth"] as const;
const decimal=z.string().regex(/^-?(?:0|[1-9][0-9]{0,40})[.][0-9]{6}$/);
const metric=z.union([z.object({value:decimal,reason:z.null()}).strict(),z.object({value:z.null(),reason:z.enum(["MISSING_INPUT","NONPOSITIVE_DENOMINATOR","NO_COMPARABLE_PERIOD","EVIDENCE_UNAVAILABLE"])}).strict()]);
const metricsSchema=z.object({operatingMargin:metric,netMargin:metric,freeCashFlow:metric,freeCashFlowMargin:metric,currentRatio:metric,netDebt:metric,revenueGrowth:metric}).strict();
const time=z.iso.datetime({precision:3});
const revision=z.string().regex(/^sha256:[a-f0-9]{64}$/);
const industrySchema=z.object({system:z.literal("SEC_SIC"),code:z.string().regex(/^[0-9]{4}$/).refine(x=>x!=="0000"),description:z.string().min(1).max(256),observedAt:time,sourceUri:z.string(),revisionId:revision}).strict();
const profileSchema=z.object({cik:z.string().regex(/^[0-9]{10}$/).refine(x=>x!=="0000000000"),
 accountingBasis:z.enum(["US_GAAP","IFRS"]),reportingCurrency:z.enum(["EUR","USD","GBP","CHF","JPY","KWD"]),periodEnd:z.iso.date(),
 observedAt:time,revisionIds:z.array(revision).min(1).max(2),industry:industrySchema.nullable(),metrics:metricsSchema}).strict();
export type FinancialQualityInput=z.infer<typeof profileSchema>;
function exact(v:string){const [w,f]=v.replace(/^-/,"").split(".");return (BigInt(w)*1000000n+BigInt(f))*(v.startsWith("-")?-1n:1n);}
function sign(m:z.infer<typeof metric>){return m.value===null?null:exact(m.value)>0n?"POSITIVE" as const:exact(m.value)<0n?"NEGATIVE" as const:"ZERO" as const;}
/** Factual diagnostics, not suitability or a model of default probability. */
export function describeFinancialQuality(metrics:ReturnType<typeof calculateAnnualMetrics>){
 const m=metricsSchema.parse(metrics);
 return {scope:"RESEARCH_ONLY" as const,authority:"NONE" as const,
  profitability:sign(m.netMargin),operatingProfitability:sign(m.operatingMargin),
  cashGeneration:sign(m.freeCashFlow),revenueDirection:sign(m.revenueGrowth),
  currentAssetsCoverage:m.currentRatio.value===null?null:exact(m.currentRatio.value)<1000000n?"BELOW_ONE" as const:"AT_LEAST_ONE" as const,
  netDebtAvailable:m.netDebt.value!==null,
  limitations:["ANNUAL_SNAPSHOT_ONLY","NO_LEVERAGE_OR_SOLVENCY_CONCLUSION","NO_VALUATION","NO_INVESTMENT_RANKING"] as const};
}
export function acceptFinancialQualityProfile(input:unknown,asOf:string):FinancialQualityInput|null{
 if(!time.safeParse(asOf).success)return null;
 const parsed=profileSchema.safeParse(input);
 if(!parsed.success)return null;
 const x=parsed.data,age=Date.parse(asOf)-Date.parse(x.observedAt);
 if(age<0||age>300000||!isCurrentAnnualPeriod(x.periodEnd,asOf)||new Set(x.revisionIds).size!==x.revisionIds.length)return null;
 if(x.industry&&(x.industry.observedAt!==x.observedAt||x.industry.sourceUri!=="https://data.sec.gov/submissions/CIK"+x.cik+".json"))return null;
 return x;
}
/** Compare four dimensionless annual indicators only when current SEC SIC,
 * reporting basis/currency and periods align. No weighted score, investment
 * rank, cross-industry comparison, or claim that equal SIC proves peer status.
 * The current ratio and absolute cash flow are deliberately not monotonic
 * ranking features; missing net debt cannot be treated as zero. */
export function compareFinancialQuality(left:unknown,right:unknown,asOf:string){
 time.parse(asOf);
 const base={scope:"RESEARCH_ONLY" as const,authority:"NONE" as const,investmentRanking:null};
 const refuse=(reason:string)=>({...base,status:"NOT_COMPARABLE" as const,reason,dimensions:null,relationship:null});
 const a=acceptFinancialQualityProfile(left,asOf),b=acceptFinancialQualityProfile(right,asOf);
 if(!a||!b)return refuse("EVIDENCE_INVALID_OR_STALE");
 if(a.cik===b.cik)return refuse("SAME_ISSUER");
 if(!a.industry||!b.industry)return refuse("INDUSTRY_UNAVAILABLE");
 if(a.industry.code!==b.industry.code)return refuse("DIFFERENT_SEC_SIC");
 if(a.accountingBasis!==b.accountingBasis||a.reportingCurrency!==b.reportingCurrency)return refuse("ACCOUNTING_BASIS_OR_CURRENCY_MISMATCH");
 if(Math.abs(Date.parse(a.periodEnd)-Date.parse(b.periodEnd))>120*86400000)return refuse("FISCAL_PERIOD_MISMATCH");
 if(axes.some(k=>a.metrics[k].value===null||b.metrics[k].value===null))return refuse("INCOMPLETE_COMPARISON_METRICS");
 // No revenue growth comparison without a prior filing-derived revision.
 if(a.revisionIds.length!==2||b.revisionIds.length!==2)return refuse("PRIOR_PERIOD_UNAVAILABLE");
 const dimensions=axes.map(k=>{
  const av=a.metrics[k].value!,bv=b.metrics[k].value!,aa=exact(av),bb=exact(bv);
  return {metric:k,left:av,right:bv,direction:aa>bb?"LEFT_HIGHER" as const:aa<bb?"RIGHT_HIGHER" as const:"EQUAL" as const};
 });
 const l=dimensions.some(d=>d.direction==="LEFT_HIGHER"),r=dimensions.some(d=>d.direction==="RIGHT_HIGHER");
 return {...base,status:"COMPARABLE_INDICATORS" as const,reason:null,dimensions,
  relationship:l&&r?"MIXED" as const:l?"LEFT_HIGHER_ON_OBSERVED_AXES" as const:r?"RIGHT_HIGHER_ON_OBSERVED_AXES" as const:"EQUAL_ON_OBSERVED_AXES" as const,
  leftCik:a.cik,rightCik:b.cik,industryCode:a.industry.code,
  evidence:[...a.revisionIds,a.industry.revisionId,...b.revisionIds,b.industry.revisionId]};
}
