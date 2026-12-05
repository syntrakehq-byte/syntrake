import {createHash} from "node:crypto";
import {z} from "zod";
import {validateEnvelope} from "../../market-data-core/contracts";
import {currencyCode} from "../domain/money";
import {constructConditionalPortfolio,portfolioResearchPolicySchema} from "./portfolioConstruction";
import {assessConditionalPortfolioRisk} from "./portfolioRisk";
import {regularizeResearchCovariance} from "./researchCovariance";
import {solveClassPreservingQuadratic} from "./quadraticResearchSolver";
type Input=Omit<Parameters<typeof assessConditionalPortfolioRisk>[0],"candidateWeights">;
const time=z.iso.datetime({precision:3}),id=z.string().min(1).max(128);
const settingsSchema=z.object({method:z.literal("CLASS_PRESERVING_BLACK_LITTERMAN"),
 diagonalShrinkageBps:z.number().int().min(100).max(10000),maxSweeps:z.number().int().min(1).max(100),
 riskAversionMilli:z.number().int().min(100).max(100000),tauBps:z.number().int().min(1).max(10000),viewPolicyId:id}).strict();
const viewSchema=z.object({accountId:z.uuid(),mandateRevisionId:id,universeRevisionId:id,currency:currencyCode,
 method:z.literal("REVIEWED_REFERENCE_WEIGHTS_AND_INDEPENDENT_RETURN_VIEWS"),
 horizon:z.literal("ONE_YEAR"),returnBasis:z.literal("NOMINAL_GROSS_EXCESS_RETURN"),
 reviewEvidenceId:id,referenceRevisionId:id,referenceAsKnownAt:time,
 equilibriumRiskAversionMilli:z.number().int().min(100).max(100000),
 referenceWeights:z.array(z.object({instrumentId:z.uuid(),listingId:z.uuid(),weightBps:z.number().int().min(1).max(10000)}).strict()).min(2).max(50),
 views:z.array(z.object({viewId:id,sourceRevisionId:id,asKnownAt:time,
 terms:z.array(z.object({instrumentId:z.uuid(),coefficientBps:z.number().int().min(-10000).max(10000)}).strict()).min(1).max(50),
 expectedExcessReturnBps:z.number().int().min(-9000).max(10000),
 uncertaintyStdBps:z.number().int().min(1).max(10000)}).strict()).max(50)}).strict();
type Views=z.infer<typeof viewSchema>;
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,weights:null,executionEligibility:"UNAVAILABLE" as const});
const dot=(a:number[],b:number[])=>a.reduce((s,v,i)=>s+v*b[i],0);
const round=(v:number)=>Number(v.toFixed(12));
/** Solve a symmetric positive definite system with Cholesky, not matrix inversion. */
function solve(a:number[][],b:number[]){
 const n=b.length,L=Array.from({length:n},()=>Array<number>(n).fill(0));
 for(let i=0;i<n;i++)for(let j=0;j<=i;j++){
  const d=a[i][j]-dot(L[i].slice(0,j),L[j].slice(0,j));
  if(i===j){if(!Number.isFinite(d)||d<=1e-14)return null;L[i][j]=Math.sqrt(d);}
  else L[i][j]=d/L[j][j];
 }
 const y=Array<number>(n).fill(0),x=Array<number>(n).fill(0);
 for(let i=0;i<n;i++)y[i]=(b[i]-dot(L[i].slice(0,i),y.slice(0,i)))/L[i][i];
 for(let i=n-1;i>=0;i--){
  let d=y[i];for(let j=i+1;j<n;j++)d-=L[j][i]*x[j];x[i]=d/L[i][i];
 }
 return x.every(Number.isFinite)?x:null;
}
/** Conditional Black-Litterman posterior mean:
 * pi=delta*Sigma*w_ref, mu=pi+tau*Sigma*P'*(P*tau*Sigma*P'+Omega)^-1*(q-P*pi).
 * Reviewed reference portfolio is NOT assumed to represent global market cap.
 * Independent view-error variances are explicit reviewed inputs (diagonal Omega).
 * Use regularized sample covariance for allocation, not posterior predictive
 * covariance. Reference weights sum to one across risky instruments. Fixed
 * cash and class weights; no return calibration or authorization. */
export function optimizeConditionalBlackLitterman(input:Input,settings:unknown,viewEvidence:unknown){
 const s=settingsSchema.safeParse(settings),p=portfolioResearchPolicySchema.safeParse(input.construction.policy);
 if(!s.success||!p.success)return fail("OPTIMIZATION_CONTEXT_INVALID");
 const baseline=constructConditionalPortfolio(input.construction);
 if(baseline.status!=="CONDITIONAL_RESEARCH"||baseline.weights.length<2||baseline.weights.length>50)return fail("BASELINE_UNAVAILABLE");
 const original=assessConditionalPortfolioRisk(input);
 if(original.status!=="CONDITIONAL_RESEARCH")return fail("RISK_EVIDENCE_UNAVAILABLE");
 const ctx=z.object({asOf:time,observedAt:time,approvedRightsPolicyIds:z.array(id).min(1)}).passthrough().safeParse(input.context);
 if(!ctx.success||!ctx.data.approvedRightsPolicyIds.includes(s.data.viewPolicyId))return fail("VIEW_RIGHTS_UNAPPROVED");
 let e:ReturnType<typeof validateEnvelope<Views>>;
 try{e=validateEnvelope(viewEvidence,(v):v is Views=>viewSchema.safeParse(v).success);}catch{return fail("VIEW_EVIDENCE_UNAVAILABLE");}
 if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length!==0||e.quality.coverage!=="FULL"||
 !e.rights.display||e.rights.policyId!==s.data.viewPolicyId||
 (e.rights.retentionUntil!==null&&e.rights.retentionUntil<=ctx.data.observedAt)||
 !e.publishedAt||e.publishedAt>e.asKnownAt||e.firstSeenAt>e.asKnownAt||
 [e.publishedAt,e.firstSeenAt,e.ingestedAt,e.asKnownAt].some(t=>t>baseline.asOf)||
 Date.parse(baseline.asOf)-Date.parse(e.asKnownAt)>90*86400000)return fail("VIEW_EVIDENCE_INVALID_OR_STALE");
 const v=e.value,rows=baseline.weights,n=rows.length,refs=new Set(e.sourceRefs.map(x=>x.originalSourceId));
 const fresh=(t:string)=>t<=e.asKnownAt&&Date.parse(baseline.asOf)-Date.parse(t)<=90*86400000;
 if(v.accountId!==baseline.accountId||v.mandateRevisionId!==baseline.mandateRevisionId||v.universeRevisionId!==baseline.universeRevisionId||
 v.currency!==baseline.baseCurrency||v.referenceWeights.length!==n||new Set(v.referenceWeights.map(f=>f.instrumentId)).size!==n||
 v.referenceWeights.reduce((a,f)=>a+f.weightBps,0)!==10000||!refs.has(v.reviewEvidenceId)||
 !refs.has(v.referenceRevisionId)||!fresh(v.referenceAsKnownAt)||new Set(v.views.map(f=>f.viewId)).size!==v.views.length||
 new Set(v.views.map(f=>f.sourceRevisionId)).size!==v.views.length||
 v.views.some(f=>!refs.has(f.sourceRevisionId)||!fresh(f.asKnownAt)))return fail("VIEW_LINEAGE_MISMATCH");
 const aligned=rows.map(r=>v.referenceWeights.find(f=>f.instrumentId===r.instrumentId&&f.listingId===r.listingId));
 if(aligned.some(f=>!f))return fail("REFERENCE_IDENTITY_MISMATCH");
 const matrix=regularizeResearchCovariance(original.metrics.annualizedSampleCovariance,n,s.data.diagonalShrinkageBps);
 if(!matrix)return fail("REGULARIZED_COVARIANCE_INVALID");
 const ref=aligned.map(f=>f!.weightBps/10000),delta=v.equilibriumRiskAversionMilli/1000,tau=s.data.tauBps/10000;
 const pi=matrix.map(r=>delta*dot(r,ref));
 const ordered=[...v.views].sort((a,b)=>a.viewId.localeCompare(b.viewId));
 const P:number[][]=[],q:number[]=[],omega:number[]=[];
 for(const view of ordered){
  if(new Set(view.terms.map(t=>t.instrumentId)).size!==view.terms.length||
    view.terms.some(t=>t.coefficientBps===0||!rows.some(r=>r.instrumentId===t.instrumentId)))return fail("VIEW_TERMS_INVALID");
  const positive=view.terms.filter(t=>t.coefficientBps>0).reduce((a,t)=>a+t.coefficientBps,0);
  const negative=view.terms.filter(t=>t.coefficientBps<0).reduce((a,t)=>a+t.coefficientBps,0);
  if(positive!==10000||(negative!==0&&negative!==-10000))return fail("VIEW_COEFFICIENTS_INVALID");
  const row=rows.map(r=>(view.terms.find(t=>t.instrumentId===r.instrumentId)?.coefficientBps??0)/10000);
  if(P.some(x=>x.every((a,j)=>a===row[j])||x.every((a,j)=>a===-row[j])))return fail("DUPLICATE_OR_REVERSED_VIEW");
  P.push(row);q.push(view.expectedExcessReturnBps/10000);omega.push((view.uncertaintyStdBps/10000)**2);
 }
 let mu=[...pi];
 if(P.length){
  const B=matrix.map(r=>P.map(view=>tau*dot(r,view)));
  const A=P.map((r,i)=>P.map((_,j)=>r.reduce((a,x,k)=>a+x*B[k][j],0)+(i===j?omega[i]:0)));
  const b=q.map((v,i)=>v-dot(P[i],pi));
  const adjustment=solve(A,b);if(!adjustment)return fail("POSTERIOR_SYSTEM_INVALID");
  mu=pi.map((v,i)=>v+dot(B[i],adjustment));
 }
 if([...pi,...mu].some(x=>!Number.isFinite(x)||x<-.9||x>1))return fail("POSTERIOR_OUTSIDE_MODEL_DOMAIN");
 const lambda=s.data.riskAversionMilli/1000;
 const solved=solveClassPreservingQuadratic(rows,p.data,matrix,mu.map(m=>2*m/lambda),s.data.maxSweeps);
 if(!solved)return fail("QUADRATIC_SEARCH_UNAVAILABLE");
 const candidate=assessConditionalPortfolioRisk({...input,candidateWeights:solved.weights});
 if(candidate.status!=="CONDITIONAL_RESEARCH")return fail("CANDIDATE_RISK_UNAVAILABLE");
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,method:s.data.method,
 accountId:baseline.accountId,asOf:baseline.asOf,mandateRevisionId:baseline.mandateRevisionId,
 baselinePortfolioRevisionId:baseline.revisionId,baselineRiskRevisionId:original.revisionId,candidateRiskRevisionId:candidate.revisionId,
 viewEvidenceRevisionId:e.revisionId,referenceRevisionId:v.referenceRevisionId,viewSourceRevisions:ordered.map(x=>x.sourceRevisionId),
 settings:s.data,equilibriumRiskAversionMilli:v.equilibriumRiskAversionMilli,weights:solved.weights,cashWeightBps:baseline.cashWeightBps,
 conditionalExcessReturns:rows.map((r,i)=>({instrumentId:r.instrumentId,listingId:r.listingId,referenceWeightBps:aligned[i]!.weightBps,
 prior:round(pi[i]),posterior:round(mu[i])})),
 viewDiagnostics:ordered.map((v,i)=>({viewId:v.viewId,prior:round(dot(P[i],pi)),posterior:round(dot(P[i],mu)),target:q[i],uncertaintyStdBps:v.uncertaintyStdBps})),
 comparison:{baselineRegularizedUtility:round(-lambda/2*solved.initial),candidateRegularizedUtility:round(-lambda/2*solved.final),
 baselineHistoricalVolatility:original.metrics.annualizedHistoricalVolatility,candidateHistoricalVolatility:candidate.metrics.annualizedHistoricalVolatility},
 candidateHistoricalBreaches:candidate.breaches,sweeps:solved.sweeps,moves:solved.moves,
 optimalityDiagnostic:solved.optimalityDiagnostic,globalOptimality:null,validatedExpectedReturn:null,selectedPortfolio:null,orders:null,executionEligibility:"UNAVAILABLE" as const,
 limitations:["REVIEWED_REFERENCE_NOT_GLOBAL_MARKET_PORTFOLIO","DIAGONAL_VIEW_ERROR_COVARIANCE_ASSUMPTION","GROSS_EXCESS_RETURN_NOT_NET_TOTAL_RETURN",
 "REGULARIZED_SAMPLE_COVARIANCE_NOT_POSTERIOR_PREDICTIVE_COVARIANCE","FIXED_CLASS_AND_CASH_WEIGHTS","UNVALIDATED_VIEW_AND_RISK_PARAMETERS",
 "INTEGER_BPS_LOCAL_SEARCH","NO_FORWARD_RISK_CERTIFICATION","NO_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(result)).digest("hex")};
}
