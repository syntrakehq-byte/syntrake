import test from "node:test";
import assert from "node:assert/strict";
import { evaluateEnterpriseDcf } from "../intelligence/discountedCashFlow";
const issuerId="11111111-1111-4111-8111-111111111111";
const asOf="2026-12-04T20:00:00.000Z";
const evidence={status:"AVAILABLE",schemaVersion:"1.0",revisionId:"annual-test",
  firstSeenAt:asOf,ingestedAt:asOf,asKnownAt:asOf,publishedAt:asOf,
  sourceRefs:[{provider:"TEST_FIXTURE",originalSourceId:"synthetic",requestId:null,sourceDocumentUri:null}],
  quality:{coverage:"FULL",flags:[]},rights:{policyId:"test-policy",display:true,retentionUntil:null},
  value:{issuerId,reportingCurrency:"USD",accountingBasis:"US_GAAP",periodStart:"2025-01-01",periodEnd:"2025-12-31",
    periodKind:"ANNUAL",scope:"CONSOLIDATED",revenue:"1000",operatingIncome:"200",netIncome:"100",
    operatingCashFlow:"200",capexOutflow:"100",currentAssets:null,currentLiabilities:null,totalDebt:null,cashAndEquivalents:null}};
const scenarios=["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({
  name,annualFcff:Array(3).fill(String(50+i*50)),waccBps:1000,terminalGrowthBps:0,
  assumptionId:"synthetic-"+name,rationale:"Constant synthetic cash flow for formula test only"}));
const req={issuerId,asOf,observedAt:asOf,approvedRightsPolicyId:"test-policy",baseRevisionId:"annual-test",scenarios};
test("constant FCFF perpetuity at ten percent produces exact scenario values",()=>{
  const r=evaluateEnterpriseDcf(evidence,req);
  assert.equal(r.status,"AVAILABLE");if(r.status!=="AVAILABLE")return;
  assert.deepEqual(r.range,{low:"500.000000",central:"1000.000000",high:"1500.000000"});
  assert.equal(r.currency,"USD");assert.equal(r.valuePerShare,null);assert.equal(r.marginOfSafety,null);
  assert.equal(r.authority,"NONE");assert.equal(r.scenarios[1].terminalValueFraction,"0.751315");
});
test("rejects post-cutoff or mismatched revision, absent cash flow and wrong rights",()=>{
  for(const [e,x] of [[evidence,{...req,baseRevisionId:"wrong"}],
    [{...evidence,asKnownAt:"2026-12-05T00:00:00.000Z",ingestedAt:"2026-12-05T00:00:00.000Z"},req],
    [{...evidence,value:{...evidence.value,capexOutflow:null}},req],
    [{...evidence,rights:{...evidence.rights,display:false}},req]]){
    assert.deepEqual(evaluateEnterpriseDcf(e,x),{status:"UNAVAILABLE",reason:"BASE_EVIDENCE_UNAVAILABLE",authority:"NONE"});
  }
});
test("requires explicit scenarios and positive terminal spread, refuses reordered or negative valuations",()=>{
  assert.throws(()=>evaluateEnterpriseDcf(evidence,{...req,scenarios:scenarios.slice(0,2)}));
  assert.throws(()=>evaluateEnterpriseDcf(evidence,{...req,scenarios:scenarios.map(x=>({...x,waccBps:400,terminalGrowthBps:400}))}));
  assert.throws(()=>evaluateEnterpriseDcf(evidence,{...req,scenarios:scenarios.map(x=>({...x,annualFcff:["1","1","0"]}))}));
  const reversed=scenarios.map((x,i)=>({...x,annualFcff:scenarios[2-i].annualFcff}));
  assert.equal(evaluateEnterpriseDcf(evidence,{...req,scenarios:reversed}).status,"UNAVAILABLE");
  const negative=scenarios.map(x=>({...x,annualFcff:["-100000","-100000","1"]}));
  assert.deepEqual(evaluateEnterpriseDcf(evidence,{...req,scenarios:negative}),{status:"UNAVAILABLE",reason:"NONPOSITIVE_ENTERPRISE_VALUE",authority:"NONE"});
});
test("large flows remain exact with integer arithmetic",()=>{
  const r=evaluateEnterpriseDcf(evidence,{...req,scenarios:scenarios.map(x=>({...x,annualFcff:Array(3).fill("999999999999999999999999")}))});
  assert.equal(r.status,"AVAILABLE");if(r.status==="AVAILABLE")assert.equal(r.range.central,"9999999999999999999999990.000000");
});

test("DCF abstains on stale annual base even when a recent envelope is supplied",()=>{
  const stale={...evidence,value:{...evidence.value,periodStart:"2024-01-01",periodEnd:"2024-12-31"}};
  assert.deepEqual(evaluateEnterpriseDcf(stale,req),{status:"UNAVAILABLE",reason:"BASE_EVIDENCE_UNAVAILABLE",authority:"NONE"});
});
