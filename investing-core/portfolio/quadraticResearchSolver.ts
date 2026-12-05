import {constructConditionalPortfolio,portfolioResearchPolicySchema} from "./portfolioConstruction";
import type {z} from "zod";
type Portfolio=Extract<ReturnType<typeof constructConditionalPortfolio>,{status:"CONDITIONAL_RESEARCH"}>;
type Policy=z.infer<typeof portfolioResearchPolicySchema>;
const objective=(matrix:number[][],w:number[],linearReturns:number[])=>w.reduce((s,x,i)=>s+x*matrix[i].reduce((v,a,j)=>v+a*w[j],0),0)/1e8-w.reduce((s,x,i)=>s+x*linearReturns[i],0)/10000;
/** Shared bounded pairwise quadratic search. Caller provides a positive definite
 * regularized matrix and independently revalidates the resulting weights.
 * Objective = w' covariance w - linearReturns' w (weights as fractions). */
export function solveClassPreservingQuadratic(rows:Portfolio["weights"],policy:Policy,matrix:number[][],linearReturns:number[],maxSweeps:number){
 const n=rows.length;
 if(linearReturns.length!==n||linearReturns.some(v=>!Number.isFinite(v)))return null;
 const w=rows.map(r=>r.weightBps),initial=objective(matrix,w,linearReturns);
 const cap=rows.map(r=>Math.min(policy.maxSingleInstrumentBps,r.kind==="ETF"?policy.maxSingleFundBps:10000));
 const direct=new Map<string,number>();
 for(let i=0;i<n;i++)if(rows[i].kind==="EQUITY")direct.set(rows[i].issuerId,(direct.get(rows[i].issuerId)??0)+w[i]);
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

 return {weights,initial,final,sweeps,moves};
}
