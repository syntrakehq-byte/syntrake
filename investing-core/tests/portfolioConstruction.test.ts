import test from "node:test";
import assert from "node:assert/strict";
import {constructConditionalPortfolio,describePortfolioMethods} from "../portfolio/portfolioConstruction";
const uuid=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const at="2026-12-05T12:00:00.000Z",accountId=uuid(1),profileRevisionId="profile",mandateRevisionId="mandate";
const context={accountId,profileRevisionId,asOf:at,observedAt:at};
const policy={accountId,profileRevisionId,mandateRevisionId,reviewEvidenceId:"fixture-review",scope:"REVIEWED_RESEARCH_POLICY",baseCurrency:"EUR",
 validFrom:"2026-12-01T00:00:00.000Z",validUntil:"2027-01-01T00:00:00.000Z",
 method:"STRATEGIC_EQUAL_WITHIN_CLASS",cashTargetBps:1000,strategicTargets:[{assetClass:"EQUITY",weightBps:6001},{assetClass:"FIXED_INCOME",weightBps:2999}],
 classLimits:[{assetClass:"EQUITY",minBps:4000,maxBps:7000},{assetClass:"FIXED_INCOME",minBps:2000,maxBps:5000},{assetClass:"CASH",minBps:1000,maxBps:2000}],
 maxSingleInstrumentBps:4000,maxDirectIssuerBps:4000,maxSingleFundBps:4000};
const universe={accountId,profileRevisionId,mandateRevisionId,revisionId:"fixture-universe",asKnownAt:at,scope:"REVIEWED_RESEARCH_UNIVERSE",
 instruments:[0,1,2].map(i=>({instrumentId:uuid(10+i),listingId:uuid(20+i),issuerId:uuid(30+i),kind:i===2?"ETF":"EQUITY",
 assetClass:i===2?"FIXED_INCOME":"EQUITY",currency:"EUR",identityEvidenceId:"identity-"+i,eligibilityReviewId:"eligibility-"+i}))};
const input={context,policy,universe};
test("strategic weights preserve exact totals and deterministic remainder allocation",()=>{
 const r=constructConditionalPortfolio(input);assert.equal(r.status,"CONDITIONAL_RESEARCH");if(r.status!=="CONDITIONAL_RESEARCH")return;
 assert.deepEqual(r.weights.map(w=>w.weightBps),[3001,3000,2999]);assert.equal(r.cashWeightBps,1000);
 assert.equal(r.weights.reduce((s,w)=>s+w.weightBps,0)+r.cashWeightBps,10000);
 assert.deepEqual(constructConditionalPortfolio({...input,universe:{...universe,instruments:[...universe.instruments].reverse()}}),r);
 assert.equal(r.expectedReturn,null);assert.equal(r.orders,null);assert.equal(r.executionEligibility,"UNAVAILABLE");
});
test("equal weights allocate only the noncash budget and reject infeasible limits",()=>{
 const r=constructConditionalPortfolio({...input,policy:{...policy,method:"EQUAL_WEIGHT_WITH_CASH_RESERVE",strategicTargets:[]}});
 assert.equal(r.status,"CONDITIONAL_RESEARCH");if(r.status==="CONDITIONAL_RESEARCH")assert.deepEqual(r.weights.map(w=>w.weightBps),[3000,3000,3000]);
 for(const changed of [{...input,policy:{...policy,maxSingleInstrumentBps:2999}},
 {...input,policy:{...policy,maxSingleFundBps:2000}},
 {...input,universe:{...universe,instruments:universe.instruments.map((i,n)=>n===1?{...i,issuerId:universe.instruments[0].issuerId}:i)}},
 {...input,universe:{...universe,instruments:[...universe.instruments,universe.instruments[0]]}},
 {...input,universe:{...universe,accountId:uuid(99)}},
 {...input,universe:{...universe,asKnownAt:"2026-12-05T11:00:00.000Z"}},
 {...input,universe:{...universe,instruments:universe.instruments.map(i=>({...i,currency:"USD"}))}}]){
 assert.equal(constructConditionalPortfolio(changed).status,"UNAVAILABLE");
 }
 assert.equal(describePortfolioMethods().filter(m=>m.status==="CONDITIONAL_RESEARCH").length,7);
});

test("candidate weights are independently constrained by baseline class totals and all original caps",()=>{
 const candidate=universe.instruments.map((i,n)=>({instrumentId:i.instrumentId,weightBps:[3500,2501,2999][n]}));
 assert.equal(constructConditionalPortfolio(input,candidate).status,"CONDITIONAL_RESEARCH");
 assert.equal(constructConditionalPortfolio(input,candidate.map((w,i)=>({...w,weightBps:[4001,2000,2999][i]}))).status,"UNAVAILABLE");
 assert.equal(constructConditionalPortfolio(input,candidate.map((w,i)=>({...w,weightBps:[3500,2500,3000][i]}))).status,"UNAVAILABLE");
});

test("case variants cannot split issuer caps or duplicate an instrument or listing",()=>{
 const id="abcdefab-0000-4000-8000-000000000001";
 for(const key of ["issuerId","listingId","instrumentId"]){
  const instruments=universe.instruments.map((w,i)=>i===2?w:{...w,[key]:i?id.toUpperCase():id});
  const result=constructConditionalPortfolio({...input,universe:{...universe,instruments}});
  assert.equal(result.status,"UNAVAILABLE");
  if(result.status==="UNAVAILABLE")assert.equal(result.reason,key==="issuerId"?"DIRECT_ISSUER_LIMIT_BREACH":"DUPLICATE_INSTRUMENT_OR_LISTING");
 }
});
test("policy change alters audit revision even when weights stay fixed",()=>{
 const a=constructConditionalPortfolio(input);
 const b=constructConditionalPortfolio({...input,policy:{...policy,maxSingleInstrumentBps:3999}});
 assert.ok(a.status==="CONDITIONAL_RESEARCH"&&b.status==="CONDITIONAL_RESEARCH");
 assert.deepEqual(a.weights,b.weights);
 assert.notEqual(a.revisionId,b.revisionId);
});
