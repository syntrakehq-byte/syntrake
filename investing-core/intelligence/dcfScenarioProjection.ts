import {createHash} from "node:crypto";
import {z} from "zod";
import {validateEnvelope} from "../../market-data-core/contracts";
import {statementSchema,type AnnualStatement} from "../../market-data-core/annualStatement";
import {analyzeAnnualFundamentals} from "./fundamentalAnalysis";
import {evaluateEnterpriseDcf} from "./discountedCashFlow";

const time=z.iso.datetime({precision:3});
const id=z.string().min(1).max(128);
const bps=z.number().int();
const year=z.object({
 revenueGrowthBps:bps.min(-9000).max(10000),
 operatingMarginBps:bps.min(-10000).max(10000),
 effectiveOperatingTaxBps:bps.min(0).max(10000),
 netReinvestmentBpsOfRevenue:bps.min(0).max(10000)
}).strict();
const scenario=z.object({
 name:z.enum(["CONSERVATIVE","CENTRAL","OPTIMISTIC"]),
 years:z.array(year).min(3).max(10),
 waccBps:bps.min(100).max(5000),terminalGrowthBps:bps.min(-1000).max(500),
 assumptionId:id,rationale:z.string().min(1).max(2000)
}).strict().refine(s=>s.waccBps-s.terminalGrowthBps>=100);
const assumptionsSchema=z.object({
 issuerId:z.uuid(),currency:z.enum(["EUR","USD","GBP","CHF","JPY","KWD"]),baseRevisionId:id,
 modelScope:z.literal("NONFINANCIAL_OPERATING_ENTERPRISE"),
 modelSuitabilityEvidenceId:id,
 // Net reinvestment = capex - depreciation + increase in operating working capital
 // (plus other operating investment where applicable). Never substitute CFO-capex for FCFF.
 method:z.literal("REVENUE_EBIT_TAX_NET_REINVESTMENT_V1"),
 scenarios:z.array(scenario).length(3)
}).strict().refine(a=>new Set(a.scenarios.map(s=>s.name)).size===3&&
 new Set(a.scenarios.map(s=>s.assumptionId)).size===3&&
 a.scenarios.every(s=>s.years.length===a.scenarios[0].years.length));
type Assumptions=z.infer<typeof assumptionsSchema>;
const context=z.object({issuerId:z.uuid(),asOf:time,observedAt:time,annualPolicyId:id,assumptionPolicyId:id}).strict();
const SCALE=1000000n,BPS=10000n;
function amount(s:string){
 const [w,f=""]=s.replace(/^-/,"").split(".");
 return (BigInt(w)*SCALE+BigInt(f.padEnd(6,"0")))*(s.startsWith("-")?-1n:1n);
}
function format(n:bigint){
 const m=n<0n?-n:n;
 return (n<0n?"-":"")+(m/SCALE).toString()+"."+(m%SCALE).toString().padStart(6,"0");
}
function round(n:bigint,d:bigint){
 const m=n<0n?-n:n;
 return ((2n*m+d)/(2n*d))*(n<0n?-1n:1n);
}
const unavailable=(reason:"BASE_UNAVAILABLE"|"ASSUMPTIONS_UNAVAILABLE"|"SCENARIOS_INCONSISTENT"|"PROJECTION_OUT_OF_RANGE"|"DCF_UNAVAILABLE")=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
const revision=(x:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(x)).digest("hex");
/** Builds conditional cash-flow paths from actual annual revenue and explicit,
 * independently sourced scenario inputs. Assumption validity is NOT empirical
 * calibration; the trusted server must establish suitability and provenance.
 * Financial institutions, missing forecasts and implicit defaults are excluded.
 * No quotes, equity bridge, recommendation, persistence or execution here. */
export function projectEnterpriseDcf(input:{annualEvidence:unknown;assumptionEvidence:unknown;context:unknown}){
 const c=context.parse(input.context);
 if(c.asOf>c.observedAt)throw Error("DCF_PROJECTION_CONTEXT_INVALID");
 let annual:ReturnType<typeof validateEnvelope<AnnualStatement>>;
 try{annual=validateEnvelope(input.annualEvidence,(x):x is AnnualStatement=>statementSchema.safeParse(x).success);}catch{return unavailable("BASE_UNAVAILABLE");}
 const base=analyzeAnnualFundamentals(annual,null,{issuerId:c.issuerId,asOf:c.asOf,observedAt:c.observedAt,approvedRightsPolicyId:c.annualPolicyId});
 if(annual.status!=="AVAILABLE"||base.status==="UNAVAILABLE"||base.metrics.operatingMargin.value===null||
   base.metrics.freeCashFlow.value===null||annual.value.revenue===null||amount(annual.value.revenue)<=0n||
   (Date.parse(c.asOf.slice(0,10))-Date.parse(annual.value.periodEnd))/86400000>450)return unavailable("BASE_UNAVAILABLE");
 let e:ReturnType<typeof validateEnvelope<Assumptions>>;
 try{e=validateEnvelope(input.assumptionEvidence,(x):x is Assumptions=>assumptionsSchema.safeParse(x).success);}catch{return unavailable("ASSUMPTIONS_UNAVAILABLE");}
 if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length!==0||!e.rights.display||
    e.rights.policyId!==c.assumptionPolicyId||(e.rights.retentionUntil!==null&&e.rights.retentionUntil<=c.observedAt)||
    !e.publishedAt||Date.parse(e.publishedAt)>Date.parse(e.asKnownAt)||Date.parse(e.firstSeenAt)>Date.parse(e.asKnownAt)||
    [e.publishedAt,e.firstSeenAt,e.ingestedAt,e.asKnownAt].some(x=>Date.parse(x)>Date.parse(c.asOf))||
    Date.parse(e.asKnownAt)<Date.parse(annual.asKnownAt)||e.value.issuerId!==c.issuerId||
    e.value.currency!==annual.value.reportingCurrency||e.value.baseRevisionId!==annual.revisionId)return unavailable("ASSUMPTIONS_UNAVAILABLE");
 const ordered=["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map(name=>e.value.scenarios.find(s=>s.name===name)!);
 if(ordered[0].waccBps<ordered[1].waccBps||ordered[1].waccBps<ordered[2].waccBps||
    ordered[0].terminalGrowthBps>ordered[1].terminalGrowthBps||ordered[1].terminalGrowthBps>ordered[2].terminalGrowthBps)
    return unavailable("SCENARIOS_INCONSISTENT");
 const projected=ordered.map(s=>{
   let revenue=amount(annual.value.revenue!);
   const years=s.years.map((y,i)=>{
     revenue=round(revenue*(BPS+BigInt(y.revenueGrowthBps)),BPS);
     const ebit=round(revenue*BigInt(y.operatingMarginBps),BPS);
     // No assumed immediate tax credit on operating losses.
     const tax=ebit>0n?round(ebit*BigInt(y.effectiveOperatingTaxBps),BPS):0n;
     const netReinvestment=round(revenue*BigInt(y.netReinvestmentBpsOfRevenue),BPS);
     return {year:i+1,revenue:format(revenue),ebit:format(ebit),operatingTax:format(tax),
       netReinvestment:format(netReinvestment),fcff:format(ebit-tax-netReinvestment)};
   });
   return {name:s.name,years,waccBps:s.waccBps,terminalGrowthBps:s.terminalGrowthBps,assumptionId:s.assumptionId,rationale:s.rationale};
 });
 const bounded=/^-?(?:0|[1-9][0-9]{0,23})(?:[.][0-9]{1,6})?$/;
 if(projected.some(s=>s.years.some(y=>![y.revenue,y.ebit,y.operatingTax,y.netReinvestment,y.fcff].every(x=>bounded.test(x)))||
    amount(s.years[s.years.length-1].fcff)<=0n))return unavailable("PROJECTION_OUT_OF_RANGE");
 if(projected[0].years.some((y,i)=>amount(y.fcff)>amount(projected[1].years[i].fcff)||
    amount(projected[1].years[i].fcff)>amount(projected[2].years[i].fcff)))return unavailable("SCENARIOS_INCONSISTENT");
 const request={issuerId:c.issuerId,asOf:c.asOf,observedAt:c.observedAt,approvedRightsPolicyId:c.annualPolicyId,
   baseRevisionId:annual.revisionId,scenarios:projected.map(s=>({name:s.name,annualFcff:s.years.map(y=>y.fcff),
     waccBps:s.waccBps,terminalGrowthBps:s.terminalGrowthBps,assumptionId:s.assumptionId,rationale:s.rationale}))};
 const dcf=evaluateEnterpriseDcf(annual,request);
 if(dcf.status!=="AVAILABLE")return unavailable("DCF_UNAVAILABLE");
 return {status:"AVAILABLE" as const,authority:"NONE" as const,scope:"CONDITIONAL_SCENARIO_RESEARCH" as const,
    method:e.value.method,asOf:c.asOf,annualRevisionId:annual.revisionId,assumptionRevisionId:e.revisionId,
    modelSuitabilityEvidenceId:e.value.modelSuitabilityEvidenceId,projectionRevisionId:revision([annual.revisionId,e.revisionId,request]),
    projections:projected,request,dcf,limitations:["ASSUMPTIONS_NOT_EMPIRICALLY_VALIDATED","SCENARIOS_NOT_PROBABILITIES","TERMINAL_FCFF_GORDON_ASSUMPTION","NO_EQUITY_BRIDGE"]};
}
