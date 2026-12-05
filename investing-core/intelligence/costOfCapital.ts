import {createHash} from "node:crypto";
import {z} from "zod";
import {validateEnvelope} from "../../market-data-core/contracts";
import {describeUsMacro} from "./usMacroIntelligence";

const time=z.iso.datetime({precision:3}),id=z.string().min(1).max(128),day=z.iso.date();
const bps=z.number().int();
const monetary=z.string().regex(/^(?:0|[1-9][0-9]{0,29})(?:[.][0-9]{1,6})?$/);
const evidenceRef=z.object({revisionId:id,asKnownAt:time,period:day}).strict();
const inputsSchema=z.object({
 issuerId:z.uuid(),instrumentId:id,currency:z.literal("USD"),baseRevisionId:id,
 modelScope:z.literal("REVIEWED_NONFINANCIAL_USD_ENTERPRISE"),
 modelSuitabilityEvidenceId:id,
 equityRiskPremium:z.object({basisPoints:bps.min(0).max(3000),method:z.enum(["IMPLIED_ERP","HISTORICAL_ERP_REVIEWED"]),evidence:evidenceRef}).strict(),
 beta:z.object({millionths:bps.min(-5000000).max(10000000),method:z.literal("REVIEWED_LEVERED_TOTAL_RETURN_BETA"),evidence:evidenceRef}).strict(),
 debtCost:z.object({basisPoints:bps.min(0).max(5000),method:z.enum(["OBSERVED_MARGINAL_BORROWING_YIELD","REVIEWED_CREDIT_SPREAD_ESTIMATE"]),evidence:evidenceRef}).strict().nullable(),
 tax:z.object({basisPoints:bps.min(0).max(10000),method:z.literal("REVIEWED_MARGINAL_INTEREST_TAX_SHIELD"),evidence:evidenceRef}).strict().nullable(),
 capital:z.object({equityMarketValue:monetary,debtMarketValue:monetary,method:z.literal("REVIEWED_MARKET_VALUE_CAPITAL_WEIGHTS"),evidence:evidenceRef}).strict()
}).strict();
type Inputs=z.infer<typeof inputsSchema>;
const context=z.object({issuerId:z.uuid(),instrumentId:id,baseRevisionId:id,asOf:time,observedAt:time,
 approvedRightsPolicyIds:z.array(id).min(1),componentPolicyId:id}).strict();
function atoms(s:string){const [w,f=""]=s.split(".");return BigInt(w)*1000000n+BigInt(f.padEnd(6,"0"));}
function rounded(n:bigint,d:bigint){const m=n<0n?-n:n;return ((2n*m+d)/(2n*d))*(n<0n?-1n:1n);}
const unavailable=(reason:"RISK_FREE_UNAVAILABLE"|"COMPONENT_EVIDENCE_UNAVAILABLE"|"CAPITAL_WEIGHTS_INVALID"|"COST_OUTSIDE_MODEL_DOMAIN")=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,waccBps:null});
/** Conditional CAPM/WACC arithmetic for USD nonfinancial enterprises.
 * Treasury par yield is explicitly a proxy, not a pure zero-coupon risk-free
 * curve. Inputs require independently reviewed evidence; the schema cannot
 * authenticate producers or empirically calibrate ERP/beta/credit spreads.
 * Never use accounting equity or an incomplete reported-debt subtotal as weights.
 * No DCF authorization, persistence, ranking or execution. */
export function evaluateUsdCostOfCapital(input:{usMacro:readonly unknown[];components:unknown;context:unknown}){
 const c=context.parse(input.context);
 if(c.asOf>c.observedAt)throw Error("WACC_CONTEXT_INVALID");
 const macro=describeUsMacro(input.usMacro,c.asOf,c.approvedRightsPolicyIds);
 const treasury=macro.treasury10Year;
 if(!treasury)return unavailable("RISK_FREE_UNAVAILABLE");
 let e:ReturnType<typeof validateEnvelope<Inputs>>;
 try{e=validateEnvelope(input.components,(v):v is Inputs=>inputsSchema.safeParse(v).success);}catch{return unavailable("COMPONENT_EVIDENCE_UNAVAILABLE");}
 if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length!==0||!e.rights.display||
    e.rights.policyId!==c.componentPolicyId||!c.approvedRightsPolicyIds.includes(e.rights.policyId)||
    (e.rights.retentionUntil!==null&&e.rights.retentionUntil<=c.observedAt)||
    !e.publishedAt||e.publishedAt>e.asKnownAt||e.firstSeenAt>e.asKnownAt||
    [e.publishedAt,e.firstSeenAt,e.ingestedAt,e.asKnownAt].some(x=>Date.parse(x)>Date.parse(c.asOf))||
    e.value.issuerId!==c.issuerId||e.value.instrumentId!==c.instrumentId||e.value.baseRevisionId!==c.baseRevisionId)
   return unavailable("COMPONENT_EVIDENCE_UNAVAILABLE");
 const v=e.value,eq=atoms(v.capital.equityMarketValue),debt=atoms(v.capital.debtMarketValue);
 if(eq<=0n||(debt>0n&&(!v.debtCost||!v.tax))||(debt===0n&&(v.debtCost!==null||v.tax!==null)))return unavailable("CAPITAL_WEIGHTS_INVALID");
 const refs=[{e:v.equityRiskPremium.evidence,max:45},{e:v.beta.evidence,max:45},{e:v.capital.evidence,max:7},
   ...(v.debtCost?[{e:v.debtCost.evidence,max:45}]:[]),...(v.tax?[{e:v.tax.evidence,max:450}]:[])];
 const sourceIds=new Set(e.sourceRefs.map(s=>s.originalSourceId));
 if(!sourceIds.has(v.modelSuitabilityEvidenceId)||refs.some(({e:r,max})=>
    !sourceIds.has(r.revisionId)||r.asKnownAt>e.asKnownAt||r.period>r.asKnownAt.slice(0,10)||
    (Date.parse(c.asOf.slice(0,10))-Date.parse(r.period))/86400000>max))
    return unavailable("COMPONENT_EVIDENCE_UNAVAILABLE");
 // Basis-point arithmetic with exact integer rational weights and beta.
 const rfMillionths=atoms(treasury.value)*100n;
 const equityMillionths=rfMillionths+BigInt(v.beta.millionths)*BigInt(v.equityRiskPremium.basisPoints);
 const debtMillionths=v.debtCost&&v.tax?BigInt(v.debtCost.basisPoints)*BigInt(10000-v.tax.basisPoints)*100n:0n;
 if(equityMillionths<=0n)return unavailable("COST_OUTSIDE_MODEL_DOMAIN");
 const cost=rounded(equityMillionths*eq+debtMillionths*debt,(eq+debt)*1000000n);
 if(cost<100n||cost>5000n)return unavailable("COST_OUTSIDE_MODEL_DOMAIN");
 // Preserve displayed weight identity even when both exact ratios are
 // half-way between basis points. WACC itself uses unrounded weights.
 const equityWeight=rounded(eq*10000n,eq+debt),debtWeight=10000n-equityWeight;
 return {status:"AVAILABLE" as const,authority:"NONE" as const,scope:"CONDITIONAL_COST_OF_CAPITAL_RESEARCH" as const,
   method:"USD_CAPM_MARKET_WEIGHT_WACC_V1" as const,issuerId:c.issuerId,instrumentId:c.instrumentId,asOf:c.asOf,currency:"USD" as const,
   riskFreeProxy:{method:"US_TREASURY_10Y_PAR_YIELD",basisPoints:rounded(rfMillionths,1000000n).toString(),period:treasury.period,revisionId:treasury.revisionId},
   equityCostBps:rounded(equityMillionths,1000000n).toString(),
   afterTaxDebtCostBps:debt>0n?rounded(debtMillionths,1000000n).toString():null,
   equityWeightBps:equityWeight.toString(),debtWeightBps:debtWeight.toString(),
   waccBps:Number(cost),baseRevisionId:c.baseRevisionId,componentRevisionId:e.revisionId,
   calculationRevisionId:"sha256:"+createHash("sha256").update(JSON.stringify([c.issuerId,c.instrumentId,c.asOf,e.revisionId,treasury.revisionId,v])).digest("hex"),
   inputs:v,limitations:["TREASURY_PAR_YIELD_PROXY","REVIEWED_INPUTS_NOT_EMPIRICALLY_CALIBRATED","USD_ONLY","NO_AUTOMATIC_DCF_AUTHORITY"]};
}
