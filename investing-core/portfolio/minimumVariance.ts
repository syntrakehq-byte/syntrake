import {createHash} from "node:crypto";
import {z} from "zod";
import {constructConditionalPortfolio,portfolioResearchPolicySchema} from "./portfolioConstruction";
import {assessConditionalPortfolioRisk} from "./portfolioRisk";
type Input=Omit<Parameters<typeof assessConditionalPortfolioRisk>[0],"candidateWeights">;
const settingsSchema=z.object({method:z.literal("CLASS_PRESERVING_REGULARIZED_MIN_VARIANCE"),
 diagonalShrinkageBps:z.number().int().min(100).max(10000),maxSweeps:z.number().int().min(1).max(100)}).strict();
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,weights:null,executionEligibility:"UNAVAILABLE" as const});
const objective=(matrix:number[][],w:number[])=>w.reduce((s,x,i)=>s+x*matrix[i].reduce((v,a,j)=>v+a*w[j],0),0)/1e8;
const round=(v:number)=>Number(v.toFixed(12));
/** Conditional integer-bps coordinate descent on a diagonal-shrunk historical
 * covariance. Fixed cash and class weights; retain every security at >=1bp.
 * Each move transfers within a class and preserves instrument/fund/issuer caps.
 * This is a bounded pairwise local search, not a proof of global optimality.
 * Recompute original sample risk independently for the proposed weights.
 * No assumed future expected returns, trades or mandate/optimizer approval. */
export function optimizeConditionalMinimumVariance(input:Input,settings:unknown){
 const s=settingsSchema.safeParse(settings),p=portfolioResearchPolicySchema.safeParse(input.construction.policy);
 if(!s.success||!p.success)return fail("OPTIMIZATION_CONTEXT_INVALID");
 const baseline=constructConditionalPortfolio(input.construction);
 if(baseline.status!=="CONDITIONAL_RESEARCH"||baseline.weights.length<2||baseline.weights.length>50)return fail("BASELINE_UNAVAILABLE");
 const original=assessConditionalPortfolioRisk(input);
 if(original.status!=="CONDITIONAL_RESEARCH")return fail("RISK_EVIDENCE_UNAVAILABLE");
 const rows=baseline.weights,n=rows.length,cov=original.metrics.annualizedSampleCovariance;
 if(cov.length!==n||cov.some((r,i)=>r.length!==n||r[i]<=1e-12||r.some((v,j)=>!Number.isFinite(v)||Math.abs(v-cov[j][i])>1e-12)))return fail("COVARIANCE_INVALID");
 const shrink=s.data.diagonalShrinkageBps/10000;
 const matrix=cov.map((r,i)=>r.map((v,j)=>i===j?v:v*(1-shrink)));
 // Cholesky on the actual rounded/shrunk matrix: do not optimize a numerically
 // indefinite matrix even when the underlying sample should be PSD.
 const lower=Array.from({length:n},()=>Array<number>(n).fill(0));
 for(let i=0;i<n;i++)for(let j=0;j<=i;j++){
  const d=matrix[i][j]-lower[i].slice(0,j).reduce((sum,v,k)=>sum+v*lower[j][k],0);
  if(i===j){if(!Number.isFinite(d)||d<=1e-14)return fail("REGULARIZED_COVARIANCE_NOT_POSITIVE_DEFINITE");lower[i][j]=Math.sqrt(d);}
  else lower[i][j]=d/lower[j][j];
 }
 const w=rows.map(r=>r.weightBps),initial=objective(matrix,w);
 const cap=rows.map(r=>Math.min(p.data.maxSingleInstrumentBps,r.kind==="ETF"?p.data.maxSingleFundBps:10000));
 const direct=new Map<string,number>();
 for(let i=0;i<n;i++)if(rows[i].kind==="EQUITY")direct.set(rows[i].issuerId,(direct.get(rows[i].issuerId)??0)+w[i]);
 let converged=false,sweeps=0,moves=0;
 const EPS=1e-14;
 for(;sweeps<s.data.maxSweeps;sweeps++){
  let changed=false;
  // Canonical row order is deterministic. Update the gradient after each move.
  const g=matrix.map(r=>r.reduce((sum,v,k)=>sum+v*w[k],0));
  for(let i=0;i<n;i++)for(let j=0;j<n;j++){
   if(i===j||rows[i].assetClass!==rows[j].assetClass)continue;
   let max=Math.min(w[i]-1,cap[j]-w[j]);
   const sameDirect=rows[i].kind==="EQUITY"&&rows[j].kind==="EQUITY"&&rows[i].issuerId===rows[j].issuerId;
   if(rows[j].kind==="EQUITY"&&!sameDirect)max=Math.min(max,p.data.maxDirectIssuerBps-(direct.get(rows[j].issuerId)??0));
   if(max<1)continue;
   const curvature=matrix[i][i]+matrix[j][j]-2*matrix[i][j],linear=g[j]-g[i];
   if(curvature<=0||linear>=0)continue;
   const ideal=-linear/curvature;
   const candidates=[Math.max(1,Math.min(max,Math.floor(ideal))),Math.max(1,Math.min(max,Math.ceil(ideal)))];
   let best=0,bestDelta=0;
   for(const amount of candidates){const delta=(2*amount*linear+amount*amount*curvature)/1e8;if(delta<bestDelta-EPS){best=amount;bestDelta=delta;}}
   if(best===0)continue;
   w[i]-=best;w[j]+=best;
   if(rows[i].kind==="EQUITY")direct.set(rows[i].issuerId,(direct.get(rows[i].issuerId)??0)-best);
   if(rows[j].kind==="EQUITY")direct.set(rows[j].issuerId,(direct.get(rows[j].issuerId)??0)+best);
   for(let k=0;k<n;k++)g[k]+=best*(matrix[k][j]-matrix[k][i]);
   moves++;changed=true;
  }
  if(!changed){converged=true;sweeps++;break;}
 }
 if(!converged)return fail("PAIRWISE_SEARCH_NOT_CONVERGED");
 const weights=rows.map((r,i)=>({instrumentId:r.instrumentId,weightBps:w[i]}));
 const final=objective(matrix,w);
 if(!Number.isFinite(final)||final>initial+EPS)return fail("OBJECTIVE_INVARIANT_BREACH");
 const candidate=assessConditionalPortfolioRisk({...input,candidateWeights:weights});
 if(candidate.status!=="CONDITIONAL_RESEARCH")return fail("CANDIDATE_RISK_UNAVAILABLE");
 const comparison={baselineVolatility:original.metrics.annualizedHistoricalVolatility,
 candidateVolatility:candidate.metrics.annualizedHistoricalVolatility,
 baselineDrawdown:original.metrics.maximumHistoricalDrawdown,candidateDrawdown:candidate.metrics.maximumHistoricalDrawdown,
 baselineRegularizedVariance:round(initial),candidateRegularizedVariance:round(final)};
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,method:s.data.method,
 asOf:baseline.asOf,accountId:baseline.accountId,mandateRevisionId:baseline.mandateRevisionId,
 baselinePortfolioRevisionId:baseline.revisionId,baselineRiskRevisionId:original.revisionId,candidateRiskRevisionId:candidate.revisionId,
 weights,cashWeightBps:baseline.cashWeightBps,settings:s.data,sweeps,moves,comparison,
 candidateHistoricalBreaches:candidate.breaches,rawSampleRiskImproved:comparison.candidateVolatility<comparison.baselineVolatility,
 convergence:"NO_IMPROVING_FEASIBLE_PAIRWISE_MOVE_AT_TOLERANCE" as const,globalOptimality:null,
 selectedPortfolio:null,orders:null,executionEligibility:"UNAVAILABLE" as const,
 limitations:["FIXED_CLASS_AND_CASH_WEIGHTS","INTEGER_BPS_LOCAL_SEARCH","SHRINKAGE_NOT_EMPIRICALLY_CALIBRATED",
 "SAME_SAMPLE_IN_SAMPLE_COMPARISON","NO_FORWARD_RISK_CERTIFICATION","NO_ETF_LOOKTHROUGH","NO_OPTIMIZATION_OR_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(result)).digest("hex")};
}
