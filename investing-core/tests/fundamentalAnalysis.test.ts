import test from "node:test";
import assert from "node:assert/strict";
import { analyzeAnnualFundamentals, analyzeReviewedOperatingCapital, type AnnualStatement } from "../intelligence/fundamentalAnalysis";
const issuerId="11111111-1111-4111-8111-111111111111";
const ctx={issuerId,asOf:"2026-12-04T20:00:00.000Z",observedAt:"2026-12-04T20:00:01.000Z",approvedRightsPolicyId:"annual-analysis"};
const statement:AnnualStatement={issuerId,reportingCurrency:"USD",accountingBasis:"US_GAAP",
  periodStart:"2025-01-01",periodEnd:"2025-12-31",periodKind:"ANNUAL",scope:"CONSOLIDATED",
  revenue:"1000",operatingIncome:"200",netIncome:"-50",operatingCashFlow:"300",capexOutflow:"100",
  currentAssets:"400",currentLiabilities:"200",totalDebt:"250",cashAndEquivalents:"300"};
function envelope(value=statement,revisionId="current"){
  return {status:"AVAILABLE",value,revisionId,schemaVersion:"1.0",publishedAt:"2026-02-01T10:00:00.000Z",
    firstSeenAt:"2026-02-01T10:00:01.000Z",asKnownAt:"2026-02-01T10:00:01.000Z",ingestedAt:"2026-02-01T10:00:01.000Z",
    sourceRefs:[{provider:"TEST_FIXTURE",originalSourceId:revisionId,requestId:null,sourceDocumentUri:null}],
    quality:{coverage:"FULL",flags:[]},rights:{policyId:"annual-analysis",display:true,retentionUntil:null}};
}
const previous=envelope({...statement,periodStart:"2024-01-01",periodEnd:"2024-12-31",revenue:"800"},"prior");
test("computes signed exact financial metrics and comparable annual growth",()=>{
  const r=analyzeAnnualFundamentals(envelope(),previous,ctx);
  assert.equal(r.status,"AVAILABLE");assert.deepEqual(r.revisionIds,["current","prior"]);
  assert.deepEqual(Object.fromEntries(Object.entries(r.metrics).map(([k,v])=>[k,v.value])),{
    operatingMargin:"0.200000",netMargin:"-0.050000",freeCashFlow:"200.000000",
    freeCashFlowMargin:"0.200000",currentRatio:"2.000000",netDebt:"-50.000000",revenueGrowth:"0.250000"});
});
test("missing is not zero; nonpositive denominators and inconsistent periods abstain",()=>{
  const r=analyzeAnnualFundamentals(envelope({...statement,revenue:"0",capexOutflow:null,currentLiabilities:"0"}),
    envelope({...statement,reportingCurrency:"EUR"}),ctx);
  assert.equal(r.status,"PARTIAL");
  assert.equal(r.metrics.netMargin.reason,"NONPOSITIVE_DENOMINATOR");
  assert.equal(r.metrics.freeCashFlow.reason,"MISSING_INPUT");
  assert.equal(r.metrics.currentRatio.reason,"NONPOSITIVE_DENOMINATOR");
  assert.equal(r.metrics.revenueGrowth.reason,"NO_COMPARABLE_PERIOD");
  assert.equal(r.metrics.netDebt.value,"-50.000000");
});
test("rejects post-cutoff, unlicensed, incomplete, cross-issuer and malformed evidence",()=>{
  const e=envelope();
  const cases=[null,{...e,asKnownAt:"2026-12-05T00:00:00.000Z",ingestedAt:"2026-12-05T00:00:00.000Z"},
    {...e,publishedAt:"2026-12-01T00:00:00.000Z"},
    {...e,rights:{...e.rights,display:false}},
    {...e,rights:{...e.rights,policyId:"wrong"}},
    {...e,rights:{...e.rights,retentionUntil:ctx.asOf}},
    {...e,quality:{coverage:"FULL",flags:["UNVERIFIED"]}},
    {...e,value:{...statement,issuerId:"00000000-0000-4000-8000-000000000001"}},
    {...e,value:{...statement,capexOutflow:"-5"}},
    {...e,value:{...statement,revenue:1000}},
    {...e,value:{...statement,periodStart:"2025-10-01"}},
  ];
  for(const x of cases){
    const r=analyzeAnnualFundamentals(x,previous,ctx);
    assert.equal(r.status,"UNAVAILABLE");
    assert.ok(Object.values(r.metrics).every(m=>m.value===null));
  }
  assert.throws(()=>analyzeAnnualFundamentals(e,previous,{...ctx,asOf:"2026-12-05T00:00:00.000Z"}),/FUNDAMENTAL_CONTEXT_INVALID/);
});
test("large decimals use integer arithmetic; explicit zero capex remains valid",()=>{
  const r=analyzeAnnualFundamentals(envelope({...statement,revenue:"999999999999999999999999",operatingIncome:"333333333333333333333333",capexOutflow:"0"}),null,ctx);
  assert.equal(r.metrics.operatingMargin.value,"0.333333");
  assert.equal(r.metrics.freeCashFlow.value,"300.000000");
});

test("current annual evidence expires after 450 calendar days; prior comparison remains usable",()=>{
  const at=(days:number)=>new Date(Date.parse(statement.periodEnd)+days*86400000).toISOString();
  const at450=at(450),at451=at(451);
  const good=analyzeAnnualFundamentals(envelope(),previous,{...ctx,asOf:at450,observedAt:at450});
  assert.equal(good.status,"AVAILABLE");assert.equal(good.metrics.revenueGrowth.value,"0.250000");
  const stale=analyzeAnnualFundamentals(envelope(),previous,{...ctx,asOf:at451,observedAt:at451});
  assert.equal(stale.status,"UNAVAILABLE");assert.ok(Object.values(stale.metrics).every(m=>m.value===null));
});
test("does not compute comparative growth from a reused revision identifier",()=>{
  const r=analyzeAnnualFundamentals(envelope(),{...previous,revisionId:"current"},ctx);
  assert.equal(r.metrics.revenueGrowth.reason,"NO_COMPARABLE_PERIOD");assert.deepEqual(r.revisionIds,["current"]);
});

const capitalReview={...envelope(),publishedAt:"2026-02-02T10:00:00.000Z",firstSeenAt:"2026-02-02T10:00:01.000Z",asKnownAt:"2026-02-02T10:00:01.000Z",ingestedAt:"2026-02-02T10:00:01.000Z",revisionId:"reviewed-capital",rights:{policyId:"review-policy",display:true,retentionUntil:null},
 value:{issuerId,currency:"USD",accountingBasis:"US_GAAP",periodStart:statement.periodStart,periodEnd:statement.periodEnd,
  annualRevisionId:"current",priorAnnualRevisionId:"prior",reviewEvidenceId:"fixture-independent-review",coverage:"REVIEWED_OPERATING_CAPITAL_V1",
  operatingTaxRateBps:2500,openingInvestedCapital:"800",closingInvestedCapital:"1200",operatingDepreciationAndAmortization:"30",comprehensiveInterestBearingDebt:"250"}};
test("reviewed operating capital calculates exact ROIC, operating EBITDA and comprehensive debt",()=>{
 const r=analyzeReviewedOperatingCapital(envelope(),previous,capitalReview,ctx,"review-policy");
 assert.equal(r.status,"AVAILABLE");assert.equal(r.authority,"NONE");assert.deepEqual(r.revisionIds,["current","prior","reviewed-capital"]);
 assert.deepEqual(Object.fromEntries(Object.entries(r.metrics).map(([k,v])=>[k,v.value])),{
  returnOnInvestedCapital:"0.150000",operatingEbitda:"230.000000",totalInterestBearingDebt:"250.000000",reviewedNetDebt:"-50.000000"});
});
test("reviewed capital rejects stale, unauthorized, cross-issuer and mismatched annual revisions",()=>{
 for(const review of [null,{...capitalReview,publishedAt:"2026-02-01T10:00:00.000Z"}, {...capitalReview,rights:{...capitalReview.rights,retentionUntil:ctx.asOf}},
  {...capitalReview,value:{...capitalReview.value,issuerId:"22222222-2222-4222-8222-222222222222"}},
  {...capitalReview,value:{...capitalReview.value,annualRevisionId:"wrong"}},
  {...capitalReview,revisionId:"current"},
  {...capitalReview,value:{...capitalReview.value,currency:"EUR"}},
  {...capitalReview,value:{...capitalReview.value,periodEnd:"2024-12-31"}}]){
  const r=analyzeReviewedOperatingCapital(envelope(),previous,review,ctx,"review-policy");assert.equal(r.status,"UNAVAILABLE");assert.ok(Object.values(r.metrics).every(m=>m.value===null));
 }
 assert.equal(analyzeReviewedOperatingCapital(envelope(),previous,capitalReview,ctx,"wrong").status,"UNAVAILABLE");
});
test("reviewed metrics abstain individually on missing, inconsistent, or nonpositive inputs",()=>{
 const review={...capitalReview,value:{...capitalReview.value,openingInvestedCapital:"0",operatingDepreciationAndAmortization:null,comprehensiveInterestBearingDebt:"251"}};
 const r=analyzeReviewedOperatingCapital(envelope(),previous,review,ctx,"review-policy");
 assert.equal(r.metrics.returnOnInvestedCapital.reason,"NONPOSITIVE_DENOMINATOR");assert.equal(r.metrics.operatingEbitda.value,null);assert.equal(r.metrics.reviewedNetDebt.value,null);
 assert.equal(analyzeReviewedOperatingCapital(envelope(),null,capitalReview,ctx,"review-policy").metrics.returnOnInvestedCapital.reason,"NO_COMPARABLE_PERIOD");
 const explicitZero={...capitalReview,value:{...capitalReview.value,operatingTaxRateBps:0,operatingDepreciationAndAmortization:"0"}};
 const z=analyzeReviewedOperatingCapital(envelope(),previous,explicitZero,ctx,"review-policy");assert.equal(z.metrics.returnOnInvestedCapital.value,"0.200000");assert.equal(z.metrics.operatingEbitda.value,"200.000000");
});
