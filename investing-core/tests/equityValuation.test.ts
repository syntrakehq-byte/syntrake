import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCommonEquity } from "../intelligence/equityValuation";
const issuerId="11111111-1111-4111-8111-111111111111",asOf="2026-12-04T20:00:00.000Z";
const instrumentId="fixture-common",listingId="fixture-listing";
const registry={instrument:{issuerId,instrumentId,kind:"EQUITY" as const,denominationCurrency:"USD"},
  listing:{listingId,instrumentId,mic:"XNAS",tradingCurrency:"USD",ticker:"TEST",validFrom:"2020-01-01",validTo:null}};
function envelope<T>(value:T,revisionId:string,policyId:string,marketDate?:string){
  return {status:"AVAILABLE",schemaVersion:"1.0",revisionId,firstSeenAt:asOf,ingestedAt:asOf,asKnownAt:asOf,publishedAt:asOf,
    sourceRefs:[{provider:"TEST_FIXTURE",originalSourceId:revisionId,requestId:null,sourceDocumentUri:null}],
    quality:{coverage:"FULL",flags:[]},rights:{policyId,display:true,retentionUntil:null},value,...(marketDate?{marketDate}:{})};
}
const annual=envelope({issuerId,reportingCurrency:"USD",accountingBasis:"US_GAAP",periodStart:"2025-01-01",periodEnd:"2025-12-31",periodKind:"ANNUAL",scope:"CONSOLIDATED",
  revenue:"1000",operatingIncome:"200",netIncome:"100",operatingCashFlow:"200",capexOutflow:"100",currentAssets:null,currentLiabilities:null,totalDebt:null,cashAndEquivalents:null},"annual","annual-policy");
const capital=envelope({issuerId,instrumentId,currency:"USD",balanceDate:"2026-09-30",shareCountDate:"2026-11-01",baseRevisionId:"annual",
  coverage:"COMPLETE_REVIEWED_EQUITY_BRIDGE",shareClass:"SOLE_ECONOMIC_COMMON_CLASS",interestBearingDebt:"200",nonOperatingCash:"100",
  otherNonOperatingAssets:"0",preferredClaims:"0",nonControllingInterests:"0",otherSeniorClaims:"0",fullyDilutedCommonShares:"10",
  reviewEvidenceId:"fixture-review"},"capital","capital-policy");
const quote=envelope({issuerId,instrumentId,listingId,symbol:"TEST",mic:"XNAS",currency:"USD",marketDate:"2026-12-03",
  observedAt:asOf,price:"75",priceType:"DAILY_CLOSE",identityEvidenceId:"fixture-identity"},"quote","quote-policy","2026-12-03");
const dcfRequest={issuerId,asOf,observedAt:asOf,approvedRightsPolicyId:"annual-policy",baseRevisionId:"annual",
  scenarios:["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,annualFcff:Array(3).fill(String(50+i*50)),waccBps:1000,terminalGrowthBps:0,assumptionId:"synthetic-"+name,rationale:"Synthetic formula fixture"}))};
const context={asOf,observedAt:asOf,capitalPolicyId:"capital-policy",quotePolicyId:"quote-policy"};
const input={annualEvidence:annual,dcfRequest,capitalEvidence:capital,quoteEvidence:quote,registry,context};
test("EV bridge subtracts senior claims, divides by verified shares and calculates signed margins",()=>{
  const r=evaluateCommonEquity(input);assert.equal(r.status,"AVAILABLE");if(r.status!=="AVAILABLE")return;
  assert.deepEqual(r.scenarios.map(x=>[x.equityValue,x.valuePerShare,x.marginOfSafety]),[
    ["400.000000","40.000000","-0.875000"],["900.000000","90.000000","0.166667"],["1400.000000","140.000000","0.464286"]]);
  assert.equal(r.authority,"NONE");assert.equal(r.revisions.quote,"quote");
});
test("rejects missing and ambiguous capital, zero shares, stale balance and different issuer",()=>{
  for(const v of [null,{...capital,value:{...capital.value,interestBearingDebt:null}},
    {...capital,value:{...capital.value,shareClass:"MULTIPLE_CLASSES"}},
    {...capital,value:{...capital.value,fullyDilutedCommonShares:"0"}},
    {...capital,value:{...capital.value,balanceDate:"2025-12-31"}},
    {...capital,value:{...capital.value,baseRevisionId:"wrong"}}]){
      assert.equal(evaluateCommonEquity({...input,capitalEvidence:v}).status,"UNAVAILABLE");
  }
  assert.equal(evaluateCommonEquity({...input,registry:{...registry,instrument:{...registry.instrument,issuerId:"22222222-2222-4222-8222-222222222222"}}}).status,"UNAVAILABLE");
});
test("rejects unverified quote identity, expired rights, stale observation, current/future dates and zero price",()=>{
  for(const v of [{...quote,value:{...quote.value,listingId:"wrong"}},
    {...quote,rights:{...quote.rights,retentionUntil:asOf}},
    {...quote,value:{...quote.value,observedAt:"2026-12-04T19:00:00.000Z"}},
    {...quote,marketDate:"2026-12-04",value:{...quote.value,marketDate:"2026-12-04"}},
    {...quote,marketDate:"2026-12-05",value:{...quote.value,marketDate:"2026-12-05"}},
    {...quote,value:{...quote.value,price:"0"}},
    {...quote,value:{...quote.value,currency:"EUR"}}]){
      assert.equal(evaluateCommonEquity({...input,quoteEvidence:v}).status,"UNAVAILABLE");
  }
});
test("does not claim per-share valuation when the conservative equity is nonpositive",()=>{
  const r=evaluateCommonEquity({...input,capitalEvidence:{...capital,value:{...capital.value,interestBearingDebt:"1000"}}});
  assert.deepEqual(r,{status:"UNAVAILABLE",reason:"NONPOSITIVE_EQUITY",authority:"NONE"});
});

test("nested DCF cannot use an earlier observation clock to bypass annual evidence retention",()=>{
  const later="2026-12-04T20:02:00.000Z";
  const expiring={...annual,rights:{...annual.rights,retentionUntil:"2026-12-04T20:01:00.000Z"}};
  const r=evaluateCommonEquity({...input,annualEvidence:expiring,context:{...context,observedAt:later}});
  assert.deepEqual(r,{status:"UNAVAILABLE",reason:"DCF_UNAVAILABLE",authority:"NONE"});
  const sameClock=evaluateCommonEquity({...input,annualEvidence:expiring,context:{...context,observedAt:later},dcfRequest:{...dcfRequest,observedAt:later}});
  assert.deepEqual(sameClock,{status:"UNAVAILABLE",reason:"DCF_UNAVAILABLE",authority:"NONE"});
});
