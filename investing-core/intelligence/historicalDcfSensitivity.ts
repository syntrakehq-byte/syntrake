import {createHash} from "node:crypto";
import {validateEnvelope} from "../../market-data-core/contracts";
import {statementSchema,type AnnualStatement} from "../../market-data-core/annualStatement";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {analyzeProjectionHistory} from "./projectionHistory";
import {evaluateEnterpriseDcf} from "./discountedCashFlow";

const S=1000000n,B=10000n;
function atoms(v:string){const [w,f=""]=v.replace(/^-/,"").split(".");return (BigInt(w)*S+BigInt(f.padEnd(6,"0")))*(v.startsWith("-")?-1n:1n);}
function fmt(n:bigint){const v=n<0n?-n:n;return (n<0n?"-":"")+(v/S)+"."+(v%S).toString().padStart(6,"0");}
function round(n:bigint,d:bigint){const a=n<0n?-n:n;return ((2n*a+d)/(2n*d))*(n<0n?-1n:1n);}
const rate=(n:bigint,b:number)=>round(n*BigInt(b),B);
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n));
/** Explicit exploratory policy, NOT measured WACC, independently reviewed
 * assumptions or a recommendation. No use of OCF-capex as FCFF.
 * The assumptions below are intentionally disclosed sensitivity cases. */
export const HISTORICAL_SENSITIVITY_POLICY=Object.freeze({
 id:"historical-fcff-sensitivity-v1",horizon:5,
 cases:Object.freeze([
  Object.freeze({name:"CONSERVATIVE" as const,discountRateBps:1200,terminalGrowthBps:100,incrementalWorkingCapitalBps:1500}),
  Object.freeze({name:"CENTRAL" as const,discountRateBps:1000,terminalGrowthBps:200,incrementalWorkingCapitalBps:1000}),
  Object.freeze({name:"OPTIMISTIC" as const,discountRateBps:800,terminalGrowthBps:300,incrementalWorkingCapitalBps:500})
 ])
});
/** Current annual evidence + same-filing descriptive anchors only.
 * Call on trusted SEC adapter output; never accept browser payloads.
 * If any required historical fact is unavailable, abstain. No synthetic review envelope. */
export function evaluateHistoricalDcfSensitivity(annualRaw:unknown,historyRaw:unknown,asOf:string){
 try{
  const a=validateEnvelope(annualRaw,(x):x is AnnualStatement=>statementSchema.safeParse(x).success);
  const h=analyzeProjectionHistory(historyRaw,asOf);
  if(a.status!=="AVAILABLE"||h.status!=="RESEARCH_ONLY"||h.periods.length!==3||
    h.observedAt!==a.asKnownAt||a.sourceRefs.length!==1||a.sourceRefs[0].provider!=="SEC_EDGAR"||
    a.sourceRefs[0].originalSourceId!==h.accession||a.value.periodEnd!==h.periods[0].periodEnd||
    a.value.revenue!==h.periods[0].revenue||!a.value.revenue||atoms(a.value.revenue)<=0n)
      return unavailable("HISTORICAL_ANCHORS_UNAVAILABLE");
  const p=h.periods;
  const collect=(values:(number|null)[])=>values.every(x=>x!==null&&Number.isSafeInteger(x))?values as number[]:null;
  const growth=collect([p[0].revenueGrowthBps,p[1].revenueGrowthBps]);
  const margin=collect(p.map(x=>x.operatingMarginBps)),tax=collect(p.map(x=>x.reportedEffectiveTaxBps)),capex=collect(p.map(x=>x.capexToRevenueBps));
  const da=collect(p.map(x=>x.reportedDaToRevenueBps??(x.noteDepreciationToRevenueBps!==null&&x.noteIntangibleAmortizationToRevenueBps!==null?x.noteDepreciationToRevenueBps+x.noteIntangibleAmortizationToRevenueBps:null)));
  if(!growth||!margin||!tax||!capex||!da||tax.some(x=>x<0||x>10000)||da.some(x=>x<0||x>10000)||capex.some(x=>x<0||x>10000)||margin.some(x=>x<=0||x>10000))
    return unavailable("INCOMPLETE_OR_UNSUITABLE_OPERATING_ANCHORS");
  // Historic reported tax and D&A are exploratory proxies, not reviewed
  // operating adjustments. Keep capex and D&A independent; no hidden netting.
  const mean=(v:number[])=>Math.round(v.reduce((x,y)=>x+y,0)/v.length);
  const anchors={growthBps:growth,marginBps:margin,taxBps:tax,capexBps:capex,daBps:da};
  const projections=HISTORICAL_SENSITIVITY_POLICY.cases.map((s,i)=>{
    const startGrowth=clamp(i===0?Math.min(...growth):i===1?mean(growth):Math.max(...growth),-1000,2000);
    const operatingMarginBps=i===0?Math.min(...margin):i===1?mean(margin):Math.max(...margin);
    const taxBps=i===0?Math.max(...tax):i===1?mean(tax):Math.min(...tax);
    const capexBps=i===0?Math.max(...capex):i===1?mean(capex):Math.min(...capex);
    // Fixed latest D&A proxy avoids optimistic scenario inflation.
    const daBps=da[0];let revenue=atoms(a.value.revenue!);
    const drivers=Array.from({length:5},(_,j)=>{
      const revenueGrowthBps=Math.round((startGrowth*(4-j)+s.terminalGrowthBps*j)/4);
      const old=revenue;revenue+=rate(revenue,revenueGrowthBps);
      const ebit=rate(revenue,operatingMarginBps);
      const fcff=rate(ebit,10000-taxBps)+rate(revenue,daBps)-rate(revenue,capexBps)-rate(revenue-old,s.incrementalWorkingCapitalBps);
      return {revenueGrowthBps,revenue:fmt(revenue),fcff:fmt(fcff)};
    });
    const assumptions={...s,startGrowth,operatingMarginBps,taxBps,capexBps,daBps,drivers};
    const assumptionId="sha256:"+createHash("sha256").update(JSON.stringify([HISTORICAL_SENSITIVITY_POLICY.id,h.sourceRevisionId,a.revisionId,assumptions])).digest("hex");
    return {assumptions,scenario:{name:s.name,annualFcff:drivers.map(y=>y.fcff),waccBps:s.discountRateBps,terminalGrowthBps:s.terminalGrowthBps,assumptionId,
      rationale:"Exploratory historical sensitivity: hypothetical discount rate and working capital, reported tax/D&A proxies; not reviewed WACC or forecast."}};
  });
  const result=evaluateEnterpriseDcf(a,{issuerId:a.value.issuerId,asOf,observedAt:asOf,approvedRightsPolicyId:SEC_ANNUAL_POLICY,baseRevisionId:a.revisionId,scenarios:projections.map(x=>x.scenario)});
  if(result.status!=="AVAILABLE")return unavailable(result.reason);
  return {status:"CONDITIONAL_RESEARCH_ONLY" as const,authority:"NONE" as const,policy:HISTORICAL_SENSITIVITY_POLICY.id,
    sourceRevisionId:h.sourceRevisionId,annualRevisionId:a.revisionId,currency:result.currency,anchors,
    cases:projections.map(x=>x.assumptions),enterpriseValueRange:result.range,scenarios:result.scenarios,
    valuePerShare:null,marginOfSafety:null,valuationReady:false,blockers:["INDEPENDENT_FCFF_REVIEW","MEASURED_WACC","COMPLETE_EQUITY_BRIDGE","APPROVED_CANONICAL_QUOTE"]};
 }catch{return unavailable("SENSITIVITY_INPUT_INVALID");}
}
