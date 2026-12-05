import test from "node:test";
import assert from "node:assert/strict";
import {analyzeConditionalTotalReturnBeta} from "../intelligence/totalReturnBeta";
import type {HistoricalMarketDataResult} from "../../market-data-core/contracts";
const uuid=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const at="2026-12-05T12:00:00.000Z";
const dates=Array.from({length:200},(_,i)=>new Date(Date.UTC(2026,4,19+i)).toISOString().slice(0,10)).filter(d=>![0,6].includes(new Date(d+"T00:00:00Z").getUTCDay()));
const startDate=dates[0],endDate=dates.at(-1)!;
const identity=(i:number)=>({instrumentId:uuid(10+i),listingId:uuid(20+i),currency:"USD" as const,validFrom:"2025-01-01",validTo:null});
const rightsId=uuid(50),coveragePolicyId="fixture-actions";
function series(i:number,unstable=false){
 const l=identity(i);let close=100;
 const points=dates.map((marketDate,t)=>{
  if(t>0){const market=[.01,-.008,.004,-.003][t%4];const r=i===1?market:market*(unstable?(t<dates.length/2?0.5:2.5):1.5)+.0001;close*=1+r;}
  // Explicit split at session 20; the total return engine removes the false price jump.
  if(i===0&&t===20)close/=2;
  return {marketDate,close:close.toFixed(12),revisionId:uuid(100+i*1000+t),asKnownAt:at,sourceRevision:"a".repeat(64),qualityFlags:[]};
 });
 const history:HistoricalMarketDataResult={request:{listingId:l.listingId,startDate,endDate,asOf:at,interval:"1day",adjustment:"none"},
 status:"AVAILABLE",listingId:l.listingId,instrumentId:l.instrumentId,providerId:uuid(51),rightsPolicyId:rightsId,currency:"USD",interval:"1day",adjustment:"none",points};
 const actions=i===0?[{kind:"SPLIT",eventId:"split",exDate:dates[20],newShares:"2",oldShares:"1",sourceRevisionId:"split-source"}]:[];
 const coverageEvidence={status:"AVAILABLE",revisionId:"fixture-"+i,schemaVersion:"1.0",firstSeenAt:at,ingestedAt:at,asKnownAt:at,
 sourceRefs:["review","calendar",...(i===0?["split-source"]:[])].map(originalSourceId=>({provider:"TEST_FIXTURE",originalSourceId,requestId:null,sourceDocumentUri:null})),
 quality:{coverage:"FULL",flags:[]},rights:{policyId:coveragePolicyId,display:true,retentionUntil:null},
 value:{instrumentId:l.instrumentId,listingId:l.listingId,currency:"USD",startDate,endDate,coverage:"REVIEWED_COMPLETE_SESSIONS_AND_CORPORATE_ACTIONS",
 reviewEvidenceId:"review",sessionCalendarRevisionId:"calendar",sessions:dates,priceBasis:"UNADJUSTED_CLOSES_VERIFIED",
 distributionBasis:"GROSS_CASH_PER_PRE_ACTION_SHARE",unsupportedActions:false,actions}};
 return {history,coverageEvidence,context:{coveragePolicyId,historyRights:{policyId:rightsId,display:true,retentionUntil:null}}};
}
const input={asset:series(0),benchmark:series(1),context:{asOf:at,observedAt:at,startDate,endDate,asset:identity(0),benchmark:identity(1),
 benchmarkSuitabilityReviewId:"fixture-benchmark",approvedRightsPolicyIds:[rightsId,coveragePolicyId],minimumPairedReturns:120,annualizationSessions:252,
 maximumHalfSampleBetaDifferenceMillionths:100000,minimumBenchmarkAnnualizedVolatilityBps:100}};
test("OLS reconstructs split-adjusted gross returns; known beta and stability are conditional only",()=>{
 const r=analyzeConditionalTotalReturnBeta(input);assert.equal(r.status,"CONDITIONAL_RESEARCH");
 if(r.status!=="CONDITIONAL_RESEARCH")return;
 assert.ok(Math.abs(r.metrics.grossTotalReturnBeta-1.5)<1e-6);assert.ok(r.metrics.rSquared>.999999);
 assert.equal(r.stability.status,"WITHIN_RESEARCH_LIMIT");assert.equal(r.capmBeta,null);assert.equal(r.reviewedBeta,null);
 assert.equal(r.pairedReturns,dates.length-1);
 const unstable=analyzeConditionalTotalReturnBeta({...input,asset:series(0,true)});
 assert.equal(unstable.status,"CONDITIONAL_RESEARCH");if(unstable.status==="CONDITIONAL_RESEARCH")assert.equal(unstable.stability.status,"OUTSIDE_RESEARCH_LIMIT");
});
test("rejects incomplete coverage, rights, changed identities, stale windows, too few sessions and weak benchmark variation",()=>{
 for(const bad of [{...input,asset:{...input.asset,coverageEvidence:null}},
 {...input,benchmark:{...input.benchmark,history:{...input.benchmark.history,points:input.benchmark.history.points.filter((_,i)=>i!==10)}}},
 {...input,context:{...input.context,approvedRightsPolicyIds:[rightsId]}},
 {...input,context:{...input.context,asset:identity(9)}},
 {...input,context:{...input.context,minimumPairedReturns:999}},
 {...input,context:{...input.context,minimumBenchmarkAnnualizedVolatilityBps:10000}},
 {...input,context:{...input.context,asOf:"2026-12-20T12:00:00.000Z",observedAt:"2026-12-20T12:00:00.000Z"}}]){
  const r=analyzeConditionalTotalReturnBeta(bad);assert.equal(r.status,"UNAVAILABLE");assert.equal(r.capmBeta,null);
 }
});
