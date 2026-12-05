import {createHash} from "node:crypto";
import {z} from "zod";
import {constructConditionalPortfolio,portfolioResearchPolicySchema} from "./portfolioConstruction";
import {assessConditionalPortfolioRisk} from "./portfolioRisk";
import {regularizeResearchCovariance} from "./researchCovariance";
type Input=Omit<Parameters<typeof assessConditionalPortfolioRisk>[0],"candidateWeights">;
const settingsSchema=z.object({method:z.literal("CLASS_PRESERVING_RISK_PARITY_RESEARCH"),
 diagonalShrinkageBps:z.number().int().min(100).max(10000),maxSweepsPerStep:z.number().int().min(1).max(100),
 targetMaxDeviationBps:z.number().int().min(1).max(1000)}).strict();
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,weights:null,executionEligibility:"UNAVAILABLE" as const});
const round=(v:number)=>Number(v.toFixed(12));
function stats(matrix:number[][],w:number[],gradient?:number[]){
 const g=gradient??matrix.map(row=>row.reduce((s,v,j)=>s+v*w[j],0));
 const components=w.map((v,i)=>v*g[i]),variance=components.reduce((s,v)=>s+v,0);
 if(!Number.isFinite(variance)||variance<=1e-8)return null;
 const shares=components.map(v=>v/variance),target=1/w.length;
 const objective=shares.reduce((s,v)=>s+(v-target)**2,0),maxDeviation=Math.max(...shares.map(v=>Math.abs(v-target)));
 if(!Number.isFinite(objective)||!Number.isFinite(maxDeviation))return null;
 return {shares,objective,maxDeviation};
}
/** Bounded integer-bps local search for equal shares of portfolio variance
 * among risky instruments, using a shrunk covariance. Cash assumed riskless.
 * Fixed asset-class totals and all original caps may make equality infeasible.
 * Report residual deviations, not an asserted exact risk-parity solution.
 * This is not a globally solved convex risk-budgeting program. */
export function optimizeConditionalRiskParity(input:Input,settings:unknown){
 const s=settingsSchema.safeParse(settings),p=portfolioResearchPolicySchema.safeParse(input.construction.policy);
 if(!s.success||!p.success)return fail("RISK_PARITY_CONTEXT_INVALID");
 const baseline=constructConditionalPortfolio(input.construction);
 if(baseline.status!=="CONDITIONAL_RESEARCH"||baseline.weights.length<2||baseline.weights.length>50)return fail("BASELINE_UNAVAILABLE");
 const original=assessConditionalPortfolioRisk(input);
 if(original.status!=="CONDITIONAL_RESEARCH")return fail("RISK_EVIDENCE_UNAVAILABLE");
 const rows=baseline.weights,n=rows.length;
 const matrix=regularizeResearchCovariance(original.metrics.annualizedSampleCovariance,n,s.data.diagonalShrinkageBps);
 if(!matrix)return fail("REGULARIZED_COVARIANCE_INVALID");
 const w=rows.map(r=>r.weightBps),initial=stats(matrix,w);
 if(!initial)return fail("RISK_CONTRIBUTION_INVALID");
 let current=initial,moves=0,sweeps=0;
 const cap=rows.map(r=>Math.min(p.data.maxSingleInstrumentBps,r.kind==="ETF"?p.data.maxSingleFundBps:10000));
 const direct=new Map<string,number>();
 for(let i=0;i<n;i++)if(rows[i].kind==="EQUITY")direct.set(rows[i].issuerId,(direct.get(rows[i].issuerId)??0)+w[i]);
 const EPS=1e-12;
 for(const step of [100,10,1]){
  let converged=false;
  for(let sweep=0;sweep<s.data.maxSweepsPerStep;sweep++){
   sweeps++;let changed=false;
   const g=matrix.map(row=>row.reduce((sum,v,k)=>sum+v*w[k],0));
   for(let i=0;i<n;i++)for(let j=0;j<n;j++){
    if(i===j||rows[i].assetClass!==rows[j].assetClass)continue;
    let max=Math.min(w[i]-1,cap[j]-w[j]);
    const sameDirect=rows[i].kind==="EQUITY"&&rows[j].kind==="EQUITY"&&rows[i].issuerId===rows[j].issuerId;
    if(rows[j].kind==="EQUITY"&&!sameDirect)max=Math.min(max,p.data.maxDirectIssuerBps-(direct.get(rows[j].issuerId)??0));
    if(max<1)continue;
    const amount=Math.min(step,max),next=[...w];
    next[i]-=amount;next[j]+=amount;
    const gradient=g.map((v,k)=>v+amount*(matrix[k][j]-matrix[k][i]));
    const proposal=stats(matrix,next,gradient);
    if(!proposal||proposal.objective>=current.objective-EPS)continue;
    w[i]-=amount;w[j]+=amount;
    if(rows[i].kind==="EQUITY")direct.set(rows[i].issuerId,(direct.get(rows[i].issuerId)??0)-amount);
    if(rows[j].kind==="EQUITY")direct.set(rows[j].issuerId,(direct.get(rows[j].issuerId)??0)+amount);
    for(let k=0;k<n;k++)g[k]=gradient[k];
    current=proposal;moves++;changed=true;
   }
   if(!changed){converged=true;break;}
  }
  if(!converged)return fail("PAIRWISE_SEARCH_NOT_CONVERGED");
 }
 const final=stats(matrix,w);
 if(!final||final.objective>initial.objective+EPS)return fail("OBJECTIVE_INVARIANT_BREACH");
 const weights=rows.map((r,i)=>({instrumentId:r.instrumentId,weightBps:w[i]}));
 const candidate=assessConditionalPortfolioRisk({...input,candidateWeights:weights});
 if(candidate.status!=="CONDITIONAL_RESEARCH")return fail("CANDIDATE_RISK_UNAVAILABLE");
 const target=1/n;
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,method:s.data.method,
 accountId:baseline.accountId,asOf:baseline.asOf,mandateRevisionId:baseline.mandateRevisionId,
 baselinePortfolioRevisionId:baseline.revisionId,baselineRiskRevisionId:original.revisionId,candidateRiskRevisionId:candidate.revisionId,
 weights,cashWeightBps:baseline.cashWeightBps,settings:s.data,sweeps,moves,
 targetRiskShare:round(target),baselineRegularizedImbalance:round(initial.objective),candidateRegularizedImbalance:round(final.objective),
 maximumRegularizedDeviation:round(final.maxDeviation),
 targetToleranceMet:final.maxDeviation*10000<=s.data.targetMaxDeviationBps,
 riskShares:rows.map((r,i)=>({instrumentId:r.instrumentId,regularizedRiskShare:round(final.shares[i]),
 originalSampleRiskShare:candidate.metrics.contributions[i].shareOfPortfolioVariance})),
 comparison:{baselineVolatility:original.metrics.annualizedHistoricalVolatility,candidateVolatility:candidate.metrics.annualizedHistoricalVolatility,
 baselineDrawdown:original.metrics.maximumHistoricalDrawdown,candidateDrawdown:candidate.metrics.maximumHistoricalDrawdown},
 candidateHistoricalBreaches:candidate.breaches,
 convergence:"NO_IMPROVING_FEASIBLE_ONE_BP_PAIRWISE_MOVE_AT_TOLERANCE" as const,globalOptimality:null,
 selectedPortfolio:null,orders:null,executionEligibility:"UNAVAILABLE" as const,
 limitations:["FIXED_CLASS_AND_CASH_WEIGHTS","RISK_EQUALITY_MAY_BE_INFEASIBLE","INTEGER_BPS_LOCAL_SEARCH","SHRINKAGE_NOT_EMPIRICALLY_CALIBRATED",
 "SAME_SAMPLE_IN_SAMPLE_COMPARISON","NO_FORWARD_RISK_CERTIFICATION","NO_ETF_LOOKTHROUGH","NO_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(result)).digest("hex")};
}
