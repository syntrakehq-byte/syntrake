import {createHash} from "node:crypto";
import {z} from "zod";
import {constructConditionalPortfolio} from "./portfolioConstruction";
import {assessConditionalPortfolioRisk} from "./portfolioRisk";
import {regularizeResearchCovariance} from "./researchCovariance";
type Input=Omit<Parameters<typeof assessConditionalPortfolioRisk>[0],"candidateWeights">;
const settingsSchema=z.object({method:z.literal("CLASS_PRESERVING_HRP_SINGLE_LINKAGE"),
 diagonalShrinkageBps:z.number().int().min(100).max(10000)}).strict();
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,weights:null,executionEligibility:"UNAVAILABLE" as const});
const round=(v:number)=>Number(v.toFixed(12));
type Cluster={members:number[];key:string};
/** Single linkage with deterministic tie breaking, quasi-diagonal leaf order,
 * recursive bisection and inverse-variance cluster risk estimates.
 * Matrix must be independently checked/regularized by the caller.
 * Return relative weights within the supplied asset-class sleeve. */
export function hierarchicalSleeve(matrix:number[][],members:number[]){
 if(!members.length||members.length>50||new Set(members).size!==members.length||
 members.some(i=>!Number.isInteger(i)||i<0||i>=matrix.length||!Number.isFinite(matrix[i]?.[i])||matrix[i][i]<=1e-12))return null;
 const distances=members.map(i=>members.map(j=>{
  const correlation=matrix[i][j]/Math.sqrt(matrix[i][i]*matrix[j][j]);
  return !Number.isFinite(correlation)||Math.abs(correlation)>1+1e-10?NaN:Math.sqrt((1-Math.max(-1,Math.min(1,correlation)))/2);
 }));
 if(distances.some(r=>r.some(v=>!Number.isFinite(v))))return null;
 const at=new Map(members.map((m,i)=>[m,i]));
 const distance=(a:Cluster,b:Cluster)=>Math.min(...a.members.flatMap(i=>b.members.map(j=>distances[at.get(i)!][at.get(j)!])));
 const key=(a:number[])=>[...a].sort((x,y)=>x-y).map(x=>String(x).padStart(3,"0")).join(",");
 let clusters:Cluster[]=[...members].sort((a,b)=>a-b).map(i=>({members:[i],key:key([i])}));
 const merges:{left:number[];right:number[];distance:number}[]=[];
 while(clusters.length>1){
  clusters.sort((a,b)=>a.key.localeCompare(b.key));
  let best=Infinity,bi=-1,bj=-1;
  for(let i=0;i<clusters.length;i++)for(let j=i+1;j<clusters.length;j++){
   const d=distance(clusters[i],clusters[j]);
   if(d<best-1e-14){best=d;bi=i;bj=j;}
  }
  if(bi<0||bj<0)return null;
  const left=clusters[bi].members,right=clusters[bj].members,joined=[...left,...right];
  merges.push({left:[...left],right:[...right],distance:round(best)});
  clusters=clusters.filter((_,i)=>i!==bi&&i!==bj);
  clusters.push({members:joined,key:key(joined)});
 }
 const order=clusters[0].members;
 const variance=(indices:number[])=>{
  const inv=indices.map(i=>1/matrix[i][i]),sum=inv.reduce((a,b)=>a+b,0),w=inv.map(v=>v/sum);
  return indices.reduce((s,i,k)=>s+w[k]*indices.reduce((v,j,l)=>v+matrix[i][j]*w[l],0),0);
 };
 const weights=new Map<number,number>();
 const bisect=(indices:number[],weight:number):boolean=>{
  if(indices.length===1){weights.set(indices[0],weight);return Number.isFinite(weight)&&weight>0;}
  const half=Math.floor(indices.length/2),left=indices.slice(0,half),right=indices.slice(half);
  const a=variance(left),b=variance(right);
  if(!Number.isFinite(a)||!Number.isFinite(b)||a<=1e-14||b<=1e-14)return false;
  const alpha=b/(a+b);
  return bisect(left,weight*alpha)&&bisect(right,weight*(1-alpha));
 };
 if(!bisect(order,1))return null;
 const relative=members.map(i=>weights.get(i)!);
 if(relative.some(w=>!Number.isFinite(w)||w<=0)||Math.abs(relative.reduce((a,b)=>a+b,0)-1)>1e-10)return null;
 return {order,merges,relative};
}
/** HRP research candidate. Fixed policy class totals and cash reserve;
 * no cross-class reallocations, leverage, cap relaxation or silent projection.
 * Infeasible unmodified HRP candidate abstains. Revalidate rounded weights
 * and reconstruct original historical risk before returning any result. */
export function optimizeConditionalHierarchicalRiskParity(input:Input,settings:unknown){
 const s=settingsSchema.safeParse(settings);if(!s.success)return fail("HRP_CONTEXT_INVALID");
 const baseline=constructConditionalPortfolio(input.construction);
 if(baseline.status!=="CONDITIONAL_RESEARCH"||baseline.weights.length<2||baseline.weights.length>50)return fail("BASELINE_UNAVAILABLE");
 const original=assessConditionalPortfolioRisk(input);
 if(original.status!=="CONDITIONAL_RESEARCH")return fail("RISK_EVIDENCE_UNAVAILABLE");
 const rows=baseline.weights,n=rows.length;
 const matrix=regularizeResearchCovariance(original.metrics.annualizedSampleCovariance,n,s.data.diagonalShrinkageBps);
 if(!matrix)return fail("REGULARIZED_COVARIANCE_INVALID");
 const w=Array<number>(n).fill(0);
 const hierarchies:{assetClass:string;leafOrder:string[];merges:{left:string[];right:string[];distance:number}[]}[]=[];
 for(const cls of ["EQUITY","FIXED_INCOME"] as const){
  const indices=rows.flatMap((r,i)=>r.assetClass===cls?[i]:[]);
  if(!indices.length)continue;
  const total=indices.reduce((a,i)=>a+rows[i].weightBps,0),h=hierarchicalSleeve(matrix,indices);
  if(!h)return fail("HIERARCHICAL_ALLOCATION_UNAVAILABLE");
  const parts=indices.map((i,j)=>{const exact=h.relative[j]*total;return {i,weight:Math.floor(exact),remainder:exact-Math.floor(exact)};});
  let left=total-parts.reduce((a,b)=>a+b.weight,0);
  if(left<0||left>parts.length)return fail("ROUNDING_INVARIANT_BREACH");
  parts.sort((a,b)=>b.remainder-a.remainder||a.i-b.i);
  for(const part of parts){w[part.i]=part.weight+(left>0?1:0);if(left>0)left--;}
  hierarchies.push({assetClass:cls,leafOrder:h.order.map(i=>rows[i].instrumentId),
    merges:h.merges.map(m=>({left:m.left.map(i=>rows[i].instrumentId),right:m.right.map(i=>rows[i].instrumentId),distance:m.distance}))});
 }
 const weights=rows.map((r,i)=>({instrumentId:r.instrumentId,weightBps:w[i]}));
 const checked=constructConditionalPortfolio(input.construction,weights);
 if(checked.status!=="CONDITIONAL_RESEARCH")return fail("HRP_POLICY_CONSTRAINT:"+checked.reason);
 const candidate=assessConditionalPortfolioRisk({...input,candidateWeights:weights});
 if(candidate.status!=="CONDITIONAL_RESEARCH")return fail("CANDIDATE_RISK_UNAVAILABLE");
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,method:s.data.method,
 accountId:baseline.accountId,asOf:baseline.asOf,mandateRevisionId:baseline.mandateRevisionId,
 baselinePortfolioRevisionId:baseline.revisionId,baselineRiskRevisionId:original.revisionId,candidateRiskRevisionId:candidate.revisionId,
 settings:s.data,weights,cashWeightBps:baseline.cashWeightBps,hierarchies,
 comparison:{baselineVolatility:original.metrics.annualizedHistoricalVolatility,candidateVolatility:candidate.metrics.annualizedHistoricalVolatility,
 baselineDrawdown:original.metrics.maximumHistoricalDrawdown,candidateDrawdown:candidate.metrics.maximumHistoricalDrawdown,
 baselineDiversificationRatio:original.metrics.diversificationRatio,candidateDiversificationRatio:candidate.metrics.diversificationRatio},
 candidateHistoricalBreaches:candidate.breaches,globalOptimality:null,selectedPortfolio:null,orders:null,executionEligibility:"UNAVAILABLE" as const,
 limitations:["FIXED_CLASS_AND_CASH_WEIGHTS","SINGLE_LINKAGE_AND_RECURSIVE_BISECTION","INFEASIBLE_HRP_ABSTAINS_WITHOUT_CAP_RELAXATION",
 "SHRINKAGE_NOT_EMPIRICALLY_CALIBRATED","SAME_SAMPLE_IN_SAMPLE_COMPARISON","NO_FORWARD_RISK_CERTIFICATION",
 "NO_ETF_LOOKTHROUGH","NO_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(result)).digest("hex")};
}
