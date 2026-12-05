import {constructConditionalPortfolio,portfolioResearchPolicySchema} from "./portfolioConstruction";
import type {z} from "zod";
import {regularizeResearchCovariance} from "./researchCovariance";
type Portfolio=Extract<ReturnType<typeof constructConditionalPortfolio>,{status:"CONDITIONAL_RESEARCH"}>;
type Policy=z.infer<typeof portfolioResearchPolicySchema>;
const objective=(matrix:number[][],w:number[],linearReturns:number[])=>w.reduce((s,x,i)=>s+x*matrix[i].reduce((v,a,j)=>v+a*w[j],0),0)/1e8-w.reduce((s,x,i)=>s+x*linearReturns[i],0)/10000;
/** Shared bounded pairwise quadratic search. Caller provides a positive definite
 * regularized matrix and independently revalidates the resulting weights.
 * Objective = w' covariance w - linearReturns' w (weights as fractions). */
export function solveClassPreservingQuadratic(rows:Portfolio["weights"],policy:Policy,matrix:number[][],linearReturns:number[],maxSweeps:number){
 const n=rows.length;
 if(n<2||n>50||!Number.isInteger(maxSweeps)||maxSweeps<1||maxSweeps>100||
 !portfolioResearchPolicySchema.safeParse(policy).success||
 linearReturns.length!==n||linearReturns.some(v=>!Number.isFinite(v))||
 !regularizeResearchCovariance(matrix,n,0)||
 new Set(rows.map(r=>r.instrumentId)).size!==n||
 rows.some(r=>!Number.isInteger(r.weightBps)||r.weightBps<1||r.weightBps>policy.maxSingleInstrumentBps||
 (r.kind==="ETF"&&r.weightBps>policy.maxSingleFundBps)||
 !["EQUITY","FIXED_INCOME"].includes(r.assetClass)||!["EQUITY","ETF"].includes(r.kind)||(r.kind==="EQUITY"&&r.assetClass!=="EQUITY"))||
 rows.reduce((s,r)=>s+r.weightBps,0)+policy.cashTargetBps!==10000)return null;
 const totals=new Map<string,number>([["CASH",policy.cashTargetBps]]);
 for(const r of rows)totals.set(r.assetClass,(totals.get(r.assetClass)??0)+r.weightBps);
 if(new Set(policy.classLimits.map(l=>l.assetClass)).size!==3||policy.classLimits.some(l=>l.minBps>l.maxBps||
 (totals.get(l.assetClass)??0)<l.minBps||(totals.get(l.assetClass)??0)>l.maxBps))return null;
 const w=rows.map(r=>r.weightBps),initial=objective(matrix,w,linearReturns);
 const cap=rows.map(r=>Math.min(policy.maxSingleInstrumentBps,r.kind==="ETF"?policy.maxSingleFundBps:10000));
 const direct=new Map<string,number>();
 for(let i=0;i<n;i++)if(rows[i].kind==="EQUITY")direct.set(rows[i].issuerId,(direct.get(rows[i].issuerId)??0)+w[i]);
 if([...direct.values()].some(x=>x>policy.maxDirectIssuerBps)||!Number.isFinite(initial))return null;
 let converged=false,sweeps=0,moves=0;
 const EPS=1e-14;
 for(;sweeps<maxSweeps;sweeps++){
  let changed=false;
  // Canonical row order is deterministic. Update the gradient after each move.
  const g=matrix.map(r=>r.reduce((sum,v,k)=>sum+v*w[k],0));
  for(let i=0;i<n;i++)for(let j=0;j<n;j++){
   if(i===j||rows[i].assetClass!==rows[j].assetClass)continue;
   let max=Math.min(w[i]-1,cap[j]-w[j]);
   const sameDirect=rows[i].kind==="EQUITY"&&rows[j].kind==="EQUITY"&&rows[i].issuerId===rows[j].issuerId;
   if(rows[j].kind==="EQUITY"&&!sameDirect)max=Math.min(max,policy.maxDirectIssuerBps-(direct.get(rows[j].issuerId)??0));
   if(max<1)continue;
   const curvature=matrix[i][i]+matrix[j][j]-2*matrix[i][j],linear=g[j]-g[i]-(linearReturns[j]-linearReturns[i])*5000;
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
 if(!converged)return null;
 const weights=rows.map((r,i)=>({instrumentId:r.instrumentId,weightBps:w[i]}));
 const final=objective(matrix,w,linearReturns);
 if(!Number.isFinite(final)||final>initial+EPS)return null;

 // Independent convex first-order lower-bound diagnostic:
 // f(y) >= f(x) + grad f(x)'(y-x) on the continuous feasible region.
 // With fixed class sums, individual caps and nested direct-issuer caps,
 // minimizing the linear term is a greedy allocation within each class.
 // Start every instrument at its mandatory 1bp, then fill the cheapest
 // gradient capacities. All capacities are integral, so the linear minimum
 // is also attained on the integer-bps grid. No relaxation of risk limits.
 const grad=matrix.map((r,i)=>2*r.reduce((s,v,j)=>s+v*w[j]/10000,0)-linearReturns[i]);
 if(grad.some(v=>!Number.isFinite(v)))return null;
 const vertex=Array<number>(n).fill(1),group=new Map<string,number>();
 for(const r of rows)if(r.kind==="EQUITY")group.set(r.issuerId,(group.get(r.issuerId)??0)+1);
 if([...group.values()].some(v=>v>policy.maxDirectIssuerBps))return null;
 for(const cls of ["EQUITY","FIXED_INCOME"]){
  const indices=rows.map((r,i)=>r.assetClass===cls?i:-1).filter(i=>i>=0);
  let remaining=(totals.get(cls)??0)-indices.length;
  for(const i of indices.sort((a,b)=>grad[a]-grad[b]||rows[a].instrumentId.localeCompare(rows[b].instrumentId))){
   let capacity=cap[i]-vertex[i];
   if(rows[i].kind==="EQUITY")capacity=Math.min(capacity,policy.maxDirectIssuerBps-(group.get(rows[i].issuerId)??0));
   const added=Math.min(remaining,capacity);
   if(added<0)return null;
   vertex[i]+=added;remaining-=added;
   if(rows[i].kind==="EQUITY")group.set(rows[i].issuerId,(group.get(rows[i].issuerId)??0)+added);
  }
  if(remaining!==0)return null;
 }
 const signedGap=grad.reduce((sum,g,i)=>sum+g*(w[i]-vertex[i])/10000,0);
 const numericTolerance=1e-12*Math.max(1,Math.abs(final),...grad.map(Math.abs));
 if(!Number.isFinite(signedGap)||signedGap< -numericTolerance)return null;
 const gap=Math.max(0,signedGap)+numericTolerance;
 const lower=final-gap;
 if(!Number.isFinite(lower))return null;
 return {weights,initial,final,sweeps,moves,
  optimalityDiagnostic:{method:"CONVEX_FIRST_ORDER_LINEAR_MINIMUM" as const,
   scope:"CONDITIONAL_REGULARIZED_QUADRATIC_OBJECTIVE_ONLY" as const,
   candidateObjective:final,continuousRelaxationLowerBound:lower,
   numericalGapUpperEstimate:gap,numericTolerance,
   linearMinimizer:rows.map((r,i)=>({instrumentId:r.instrumentId,weightBps:vertex[i]})),
   exactGlobalOptimality:null,limitations:["FLOATING_POINT_DIAGNOSTIC_NOT_FORMAL_CERTIFICATE","NO_EMPIRICAL_MODEL_VALIDATION","FIXED_CLASS_AND_CASH_TARGETS"]}};
}
