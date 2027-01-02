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
const settingsSchema=z.object({method:z.literal("CLASS_PRESERVING_REGULARIZED_MEAN_VARIANCE"),
 diagonalShrinkageBps:z.number().int().min(100).max(10000),maxSweeps:z.number().int().min(1).max(100),
 riskAversionMilli:z.number().int().min(100).max(100000),forecastPolicyId:id}).strict();
const forecastSchema=z.object({accountId:z.uuid(),mandateRevisionId:id,universeRevisionId:id,currency:currencyCode,
 method:z.literal("REVIEWED_CONDITIONAL_EXPECTED_RETURNS"),horizon:z.literal("ONE_YEAR"),
 returnBasis:z.literal("NOMINAL_NET_RECURRING_COST_BEFORE_PERSONAL_TAX_AND_TRADES"),
 reviewEvidenceId:id,forecasts:z.array(z.object({instrumentId:z.uuid(),listingId:z.uuid(),
 annualExpectedReturnBps:z.number().int().min(-9000).max(10000),sourceRevisionId:id,asKnownAt:time}).strict()).min(2).max(50)}).strict();
type Forecast=z.infer<typeof forecastSchema>;
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,weights:null,executionEligibility:"UNAVAILABLE" as const});
const round=(v:number)=>Number(v.toFixed(12));
/** Conditional Markowitz utility: mu'w - lambda/2 * w'Sigma w.
 * Reuses bounded integer-bps solver, exact class/cash targets and existing
 * risk reassessment. Estimates must be independently reviewed, not inferred
 * from trailing prices or supplied as user-authorized forecasts.
 * A reviewed envelope is a conditional input, not evidence of calibration. */
export function optimizeConditionalMeanVariance(input:Input,settings:unknown,forecastEvidence:unknown){
 const s=settingsSchema.safeParse(settings),p=portfolioResearchPolicySchema.safeParse(input.construction.policy);
 if(!s.success||!p.success)return fail("OPTIMIZATION_CONTEXT_INVALID");
 const baseline=constructConditionalPortfolio(input.construction);
 if(baseline.status!=="CONDITIONAL_RESEARCH"||baseline.weights.length<2||baseline.weights.length>50)return fail("BASELINE_UNAVAILABLE");
 const original=assessConditionalPortfolioRisk(input);
 if(original.status!=="CONDITIONAL_RESEARCH")return fail("RISK_EVIDENCE_UNAVAILABLE");
 const ctx=z.object({asOf:time,observedAt:time,approvedRightsPolicyIds:z.array(id).min(1)}).passthrough().safeParse(input.context);
 if(!ctx.success||!ctx.data.approvedRightsPolicyIds.includes(s.data.forecastPolicyId))return fail("FORECAST_RIGHTS_UNAPPROVED");
 let e:ReturnType<typeof validateEnvelope<Forecast>>;
 try{e=validateEnvelope(forecastEvidence,(v):v is Forecast=>forecastSchema.safeParse(v).success);}catch{return fail("FORECAST_EVIDENCE_UNAVAILABLE");}
 if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length!==0||e.quality.coverage!=="FULL"||
 !e.rights.display||e.rights.policyId!==s.data.forecastPolicyId||
 (e.rights.retentionUntil!==null&&e.rights.retentionUntil<=ctx.data.observedAt)||
 !e.publishedAt||e.publishedAt>e.asKnownAt||e.firstSeenAt>e.asKnownAt||
 [e.publishedAt,e.firstSeenAt,e.ingestedAt,e.asKnownAt].some(t=>t>baseline.asOf)||
 Date.parse(baseline.asOf)-Date.parse(e.asKnownAt)>90*86400000)return fail("FORECAST_EVIDENCE_INVALID_OR_STALE");
 const v=e.value,rows=baseline.weights,n=rows.length,refs=new Set(e.sourceRefs.map(x=>x.originalSourceId));
 if(v.accountId!==baseline.accountId||v.mandateRevisionId!==baseline.mandateRevisionId||v.universeRevisionId!==baseline.universeRevisionId||
 v.currency!==baseline.baseCurrency||v.forecasts.length!==n||new Set(v.forecasts.map(f=>f.instrumentId)).size!==n||
 !refs.has(v.reviewEvidenceId)||v.forecasts.some(f=>!refs.has(f.sourceRevisionId)||f.asKnownAt>e.asKnownAt||
 Date.parse(baseline.asOf)-Date.parse(f.asKnownAt)>90*86400000))return fail("FORECAST_LINEAGE_MISMATCH");
 const aligned=rows.map(r=>v.forecasts.find(f=>f.instrumentId===r.instrumentId&&f.listingId===r.listingId));
 if(aligned.some(f=>!f))return fail("FORECAST_IDENTITY_MISMATCH");
 const mu=aligned.map(f=>f!.annualExpectedReturnBps/10000),lambda=s.data.riskAversionMilli/1000;
 const matrix=regularizeResearchCovariance(original.metrics.annualizedSampleCovariance,n,s.data.diagonalShrinkageBps);
 if(!matrix)return fail("REGULARIZED_COVARIANCE_INVALID");
 const solved=solveClassPreservingQuadratic(rows,p.data,matrix,mu.map(m=>2*m/lambda),s.data.maxSweeps);
 if(!solved)return fail("QUADRATIC_SEARCH_UNAVAILABLE");
 const candidate=assessConditionalPortfolioRisk({...input,candidateWeights:solved.weights});
 if(candidate.status!=="CONDITIONAL_RESEARCH")return fail("CANDIDATE_RISK_UNAVAILABLE");
 const expected=(weights:number[])=>round(weights.reduce((sum,w,i)=>sum+w/10000*mu[i],0));
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,method:s.data.method,
 accountId:baseline.accountId,asOf:baseline.asOf,mandateRevisionId:baseline.mandateRevisionId,
 baselinePortfolioRevisionId:baseline.revisionId,baselineRiskRevisionId:original.revisionId,candidateRiskRevisionId:candidate.revisionId,
 forecastRevisionId:e.revisionId,forecastSourceRevisions:aligned.map(f=>f!.sourceRevisionId),weights:solved.weights,cashWeightBps:baseline.cashWeightBps,
 settings:s.data,sweeps:solved.sweeps,moves:solved.moves,
 comparison:{baselineConditionalAnnualReturn:expected(rows.map(r=>r.weightBps)),candidateConditionalAnnualReturn:expected(solved.weights.map(r=>r.weightBps)),
 baselineRegularizedUtility:round(-lambda/2*solved.initial),candidateRegularizedUtility:round(-lambda/2*solved.final),
 baselineHistoricalVolatility:original.metrics.annualizedHistoricalVolatility,candidateHistoricalVolatility:candidate.metrics.annualizedHistoricalVolatility,
 baselineHistoricalDrawdown:original.metrics.maximumHistoricalDrawdown,candidateHistoricalDrawdown:candidate.metrics.maximumHistoricalDrawdown},
 candidateHistoricalBreaches:candidate.breaches,
 optimalityDiagnostic:solved.optimalityDiagnostic,globalOptimality:null,validatedExpectedReturn:null,selectedPortfolio:null,orders:null,executionEligibility:"UNAVAILABLE" as const,
 limitations:["FIXED_CLASS_AND_CASH_WEIGHTS","ZERO_RETURN_CASH_ASSUMPTION","INTEGER_BPS_LOCAL_SEARCH","REVIEWED_FORECASTS_NOT_EMPIRICALLY_VALIDATED",
 "SHRINKAGE_NOT_EMPIRICALLY_CALIBRATED","RISK_AVERSION_NOT_VERIFIED_SUITABILITY","HISTORICAL_GROSS_RISK_PROXY",
 "NO_TRANSACTION_COST_OR_TAX_OPTIMIZATION","NO_FORWARD_RISK_CERTIFICATION","NO_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(result)).digest("hex")};
}
