import {createHash} from "node:crypto";
import {z} from "zod";
import {validateEnvelope} from "../../market-data-core/contracts";
import {statementSchema,type AnnualStatement} from "../../market-data-core/annualStatement";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {analyzeAnnualFundamentals} from "./fundamentalAnalysis";
import {evaluateEnterpriseDcf} from "./discountedCashFlow";
const time=z.iso.datetime({precision:3}),id=z.string().min(1).max(256),bp=z.number().int();
const year=z.object({revenueGrowthBps:bp.min(-9000).max(10000),operatingMarginBps:bp.min(-10000).max(10000),
 taxRateBps:bp.min(0).max(10000),operatingDaToRevenueBps:bp.min(0).max(10000),capexToRevenueBps:bp.min(0).max(10000),
 incrementalOperatingWorkingCapitalBps:bp.min(-10000).max(10000)}).strict();
const scenario=z.object({name:z.enum(["CONSERVATIVE","CENTRAL","OPTIMISTIC"]),years:z.array(year).min(3).max(10),
 riskFreeBps:bp.min(0).max(2500),equityRiskPremiumBps:bp.min(0).max(3000),betaMilli:bp.min(0).max(5000),
 debtSpreadBps:bp.min(0).max(3000),debtWeightBps:bp.min(0).max(10000),debtTaxRateBps:bp.min(0).max(10000),
 terminalGrowthBps:bp.min(-1000).max(500),rationale:z.string().min(1).max(1200),evidenceIds:z.array(id).min(1).max(20)}).strict();
const assumptions=z.object({issuerId:z.uuid(),currency:z.literal("USD"),baseRevisionId:id,reviewedAt:time,reviewEvidenceId:id,
 coverage:z.literal("REVIEWED_FCFF_INPUTS_V1"),scenarios:z.array(scenario).length(3)}).strict()
 .refine(x=>new Set(x.scenarios.map(s=>s.name)).size===3&&x.scenarios.every(s=>s.years.length===x.scenarios[0].years.length));
const S=1000000n,B=10000n;
function atoms(v:string){const [w,f=""]=v.replace(/^-/,"").split(".");return (BigInt(w)*S+BigInt(f.padEnd(6,"0")))*(v.startsWith("-")?-1n:1n);}
function fmt(v:bigint){const x=v<0n?-v:v;return (v<0n?"-":"")+(x/S)+"."+(x%S).toString().padStart(6,"0");}
function round(n:bigint,d:bigint){if(d<=0n)throw Error("FCFF_DENOMINATOR");const a=n<0n?-n:n;return ((2n*a+d)/(2n*d))*(n<0n?-1n:1n);}
function rate(v:bigint,b:number){return round(v*BigInt(b),B);}
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
/** Reviewed forward-looking inputs are required. No historical CFO-capex
 * substitution, invented beta, risk premium, market weights or terminal growth.
 * This automates the arithmetic, not the independent assumption review. */
export function buildReviewedDcf(annualRaw:unknown,reviewRaw:unknown,context:{asOf:string;observedAt:string;approvedReviewPolicyId:string}){
 try{
 const at=time.parse(context.asOf),now=time.parse(context.observedAt);
 if(at>now)return unavailable("INVALID_CUTOFF");
 const a=validateEnvelope(annualRaw,(x):x is AnnualStatement=>statementSchema.safeParse(x).success);
 const r=validateEnvelope(reviewRaw,(x):x is z.infer<typeof assumptions>=>assumptions.safeParse(x).success);
 if(a.status!=="AVAILABLE"||r.status!=="AVAILABLE"||r.schemaVersion!=="1.0"||r.quality.flags.length||
    r.rights.policyId!==context.approvedReviewPolicyId||!r.rights.display||r.revisionId===a.revisionId||
    (r.rights.retentionUntil!==null&&Date.parse(r.rights.retentionUntil)<=Date.parse(now))||!r.publishedAt||
    [r.publishedAt,r.asKnownAt,r.firstSeenAt,r.ingestedAt,r.value.reviewedAt].some(x=>Date.parse(x)>Date.parse(at))||
    Date.parse(r.publishedAt)<Date.parse(a.asKnownAt)||Date.parse(r.publishedAt)>Date.parse(r.asKnownAt)||
    Date.parse(r.firstSeenAt)>Date.parse(r.asKnownAt)||Date.parse(r.value.reviewedAt)<Date.parse(a.asKnownAt)||
    Date.parse(r.value.reviewedAt)>Date.parse(r.publishedAt)||r.value.issuerId!==a.value.issuerId||
    r.value.baseRevisionId!==a.revisionId||a.value.reportingCurrency!==r.value.currency||!a.value.revenue)
    return unavailable("REVIEWED_ASSUMPTIONS_REQUIRED");
 const base=analyzeAnnualFundamentals(a,null,{issuerId:a.value.issuerId,asOf:at,observedAt:now,approvedRightsPolicyId:SEC_ANNUAL_POLICY});
 if(base.status==="UNAVAILABLE"||base.metrics.freeCashFlow.value===null||atoms(a.value.revenue)<=0n)return unavailable("BASE_EVIDENCE_UNAVAILABLE");
 const scenarios=r.value.scenarios.map(s=>{
   let revenue=atoms(a.value.revenue!);
   const annualFcff=s.years.map(y=>{
     const prior=revenue;revenue=prior+rate(prior,y.revenueGrowthBps);
     const ebit=rate(revenue,y.operatingMarginBps);
     const nopat=ebit>0n?rate(ebit,10000-y.taxRateBps):ebit;
     return fmt(nopat+rate(revenue,y.operatingDaToRevenueBps)-rate(revenue,y.capexToRevenueBps)-rate(revenue-prior,y.incrementalOperatingWorkingCapitalBps));
   });
   // CAPM + after-tax debt cost, weighted using reviewed market capital weights.
   // Keep precision through the combined fraction; round WACC only at output.
   const ke=BigInt(s.riskFreeBps)*1000n+BigInt(s.betaMilli)*BigInt(s.equityRiskPremiumBps);
   const kd=BigInt(s.riskFreeBps+s.debtSpreadBps)*BigInt(10000-s.debtTaxRateBps);
   const waccBps=Number(round(ke*BigInt(10000-s.debtWeightBps)*10n+kd*BigInt(s.debtWeightBps),B*B));
   const assumptionId="sha256:"+createHash("sha256").update(JSON.stringify([r.revisionId,s])).digest("hex");
   return {name:s.name,annualFcff,waccBps,terminalGrowthBps:s.terminalGrowthBps,assumptionId,rationale:s.rationale};
 });
 const request={issuerId:a.value.issuerId,asOf:at,observedAt:now,approvedRightsPolicyId:SEC_ANNUAL_POLICY,baseRevisionId:a.revisionId,scenarios};
 const result=evaluateEnterpriseDcf(a,request);
 if(result.status!=="AVAILABLE")return unavailable(result.reason);
 return {status:"AVAILABLE" as const,authority:"NONE" as const,request,result,reviewRevisionId:r.revisionId,reviewEvidenceId:r.value.reviewEvidenceId};
 }catch{return unavailable("INVALID_REVIEWED_INPUTS");}
}
