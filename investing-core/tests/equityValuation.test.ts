import {reviewOpportunity} from "../intelligence/opportunityReview";
import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCommonEquity,evaluateResolvedSecCommonEquity,readResolvedSecFundamentals } from "../intelligence/equityValuation";
import type { CanonicalIdentity } from "../../market-data-core/canonicalIdentityResolver";
import type { CatalogCandidate,CatalogSource } from "../../market-data-core/instrumentDiscovery";
import { SEC_ANNUAL_POLICY } from "../../market-data-core/secAnnualStatements";
import { readCanonicalSecDailyClose } from "../../market-data-core/dynamicMarketGateway";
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

const validity={validFrom:"2020-01-01",validTo:null};
const source:CatalogSource={providerKey:"TWELVE_DATA",snapshotId:"fixture-source",snapshotVersion:"1",observedAt:asOf,licensePolicyId:"catalog-policy",storageAllowed:true,sharingAllowed:false};
const listing={listingRef:listingId,ticker:"TEST",mic:"XNAS",micRole:"OPERATING" as const,tradingCurrency:"USD",validity};
const identity:CanonicalIdentity={issuerRef:issuerId,instrumentRef:instrumentId,instrumentIssuerRef:issuerId,listingRef:listingId,assetClass:"EQUITY",denominationCurrency:"USD",listing,validity,
 aliases:[{providerKey:"TWELVE_DATA",providerReference:"TEST",listingRef:listingId,validity,observedAt:asOf}],
 identifiers:[
 {...{evidenceId:"issuer-evidence",type:"CIK",value:"0000320193",scope:"ISSUER",issuerRef:issuerId,instrumentRef:null,listingRef:null} as const,source:"D1_REGISTRY",verified:true,sourceId:"fixture",snapshotId:"fixture",rightsPolicyId:"registry-policy",observedAt:asOf,validity},
 {...{evidenceId:"instrument-evidence",type:"ISIN",value:"US0378331005",scope:"INSTRUMENT",issuerRef:null,instrumentRef:instrumentId,listingRef:null} as const,source:"D1_REGISTRY",verified:true,sourceId:"fixture",snapshotId:"fixture",rightsPolicyId:"registry-policy",observedAt:asOf,validity},
 {...{evidenceId:"listing-evidence",type:"FIGI",value:"BBG000B9XRY4",scope:"LISTING",issuerRef:null,instrumentRef:instrumentId,listingRef:listingId} as const,source:"D1_REGISTRY",verified:true,sourceId:"fixture",snapshotId:"fixture",rightsPolicyId:"registry-policy",observedAt:asOf,validity}
 ]};
const candidate:CatalogCandidate={issuer:null,instrument:null,listing,source,providerReference:{providerKey:"TWELVE_DATA",providerReference:"TEST",identifierType:"PROVIDER_NATIVE",scope:"LISTING",source,validity},
 identifiers:[{type:"PROVIDER_NATIVE",value:"TEST",scope:"LISTING",source,evidenceKind:"PROVIDER_CATALOG",strength:"SUPPORTING",verified:false,validity,marketMic:"XNAS"}]};
const accession="0000320193-26-000001";
const secAnnual={...annual,rights:{...annual.rights,policyId:SEC_ANNUAL_POLICY},sourceRefs:[{provider:"SEC_EDGAR",originalSourceId:accession,requestId:null,sourceDocumentUri:"https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/"+accession+"-index.htm"}]};
const canonicalInput={candidate,registry:[identity],approvedRegistryPolicyIds:["catalog-policy","registry-policy",SEC_ANNUAL_POLICY],annualEvidence:secAnnual,dcfRequest:{...dcfRequest,approvedRightsPolicyId:SEC_ANNUAL_POLICY},capitalEvidence:capital,quoteEvidence:{...quote,value:{...quote.value,identityEvidenceId:"listing-evidence"}},context};
test("canonical valuation composes D3, SEC annual provenance and verified listing quote evidence",()=>{
 const r=evaluateResolvedSecCommonEquity(canonicalInput);assert.equal(r.status,"AVAILABLE");if(r.status!=="AVAILABLE")return;
 assert.equal(r.issuerCik,"0000320193");assert.equal(r.scenarios[1].valuePerShare,"90.000000");assert.equal(r.authority,"NONE");
 for(const bad of [{...canonicalInput,registry:[]},{...canonicalInput,approvedRegistryPolicyIds:["registry-policy"]},
  {...canonicalInput,annualEvidence:{...secAnnual,sourceRefs:[{...secAnnual.sourceRefs[0],sourceDocumentUri:"https://www.sec.gov/Archives/edgar/data/789019/000032019326000001/"+accession+"-index.htm"}]}},
  {...canonicalInput,quoteEvidence:{...quote,value:{...quote.value,identityEvidenceId:"issuer-evidence"}}},
  {...canonicalInput,quoteEvidence:{...quote,value:{...quote.value,identityEvidenceId:"unreviewed"}}}])assert.equal(evaluateResolvedSecCommonEquity(bad).status,"UNAVAILABLE");
});
test("canonical SEC reader refuses unresolved or unlicensed identity before any network call",async()=>{
 let calls=0;
 const options={candidate,registry:[identity],approvedRegistryPolicyIds:canonicalInput.approvedRegistryPolicyIds,asOf,userAgent:"SYNTRAKE Test security@syntrake.com",clock:()=>new Date(asOf),transport:async()=>{calls++;return new Response("{}",{status:503});}};
 assert.equal((await readResolvedSecFundamentals({...options,registry:[]})).status,"UNAVAILABLE");
 assert.equal((await readResolvedSecFundamentals({...options,approvedRegistryPolicyIds:["registry-policy","catalog-policy"]})).status,"UNAVAILABLE");
 assert.equal(calls,0);
 assert.equal((await readResolvedSecFundamentals(options)).status,"UNAVAILABLE");assert.equal(calls,1);
});

test("canonical daily close reuses gated Market adapter, preserves source quality, and rejects ambiguity",async()=>{
 const sha="a".repeat(40);
 const env={VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_SHA:sha,SYNTRAKE_MARKET_MODE:"on-demand",SYNTRAKE_MARKET_VISIBILITY:"authenticated",SYNTRAKE_MARKET_PERSISTENCE:"disabled",SYNTRAKE_MARKET_APPROVED_SHA:sha,SYNTRAKE_TWELVE_DATA_API_KEY:"fixture_key_not_real_1234"};
 const opts={candidate,registry:[identity],approvedPolicyIds:[...canonicalInput.approvedRegistryPolicyIds,"market-authenticated-readthrough"],asOf,env,checkoutSha:sha,clock:()=>new Date(asOf)};
 let calls=0;
 const transport=async(url:string)=>{calls++;const u=new URL(url);assert.equal(u.hostname,"api.twelvedata.com");assert.equal(u.searchParams.get("symbol"),"TEST");assert.equal(u.searchParams.get("mic_code"),"XNAS");
  return Response.json({status:"ok",meta:{symbol:"TEST",interval:"1day",currency:"USD",exchange_timezone:"America/New_York",type:"Common Stock",mic_code:"XNAS"},
    values:[{datetime:"2026-12-04",open:"80",high:"81",low:"79",close:"80",volume:"10"},{datetime:"2026-12-03",open:"75",high:"76",low:"74",close:"75",volume:"10"}]});};
 assert.equal((await readCanonicalSecDailyClose({...opts,registry:[],transport})).status,"UNAVAILABLE");
 assert.equal((await readCanonicalSecDailyClose({...opts,registry:[{...identity,aliases:[...identity.aliases,...identity.aliases]}],transport})).status,"UNAVAILABLE");
 assert.equal((await readCanonicalSecDailyClose({...opts,approvedPolicyIds:[],transport})).status,"UNAVAILABLE");
 assert.equal((await readCanonicalSecDailyClose({...opts,env:{...env,SYNTRAKE_MARKET_APPROVED_SHA:"b".repeat(40)},transport})).status,"UNAVAILABLE");
 assert.equal(calls,0);
 const result=await readCanonicalSecDailyClose({...opts,transport});assert.equal(calls,1);assert.equal(result.status,"AVAILABLE");if(result.status!=="AVAILABLE")return;
 assert.equal(result.quoteEvidence.marketDate,"2026-12-03");
 assert.equal(result.quoteEvidence.value.identityEvidenceId,"listing-evidence");
 assert.deepEqual(result.quoteEvidence.quality.flags,["LATENCY_NOT_VERIFIED"]);
 assert.equal(result.quoteEvidence.publishedAt,undefined);
 assert.notEqual(result.quoteEvidence.revisionId,result.sourceRevisionId);
 assert.equal(result.price,"75");assert.equal(result.marketDate,"2026-12-03");assert.equal(result.listingId,listingId);
 assert.equal(result.valuationReady,false);assert.deepEqual(result.quality.flags,["LATENCY_NOT_VERIFIED"]);assert.match(result.sourceRevisionId,/^sha256:[a-f0-9]{64}$/);
});


test("reviewed canonical valuation composes FCFF and WACC with equity bridge and listing quote; never falls back to hypothetical DCF",async()=>{
 const {evaluateReviewedCanonicalValuation}=await import("../intelligence/reviewedCanonicalValuation");
 const cases=["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,years:Array.from({length:3},()=>({revenueGrowthBps:0,operatingMarginBps:1000+1000*i,taxRateBps:0,operatingDaToRevenueBps:500,capexToRevenueBps:500,incrementalOperatingWorkingCapitalBps:1000})),riskFreeBps:400,equityRiskPremiumBps:600,betaMilli:1000,debtSpreadBps:200,debtWeightBps:0,debtTaxRateBps:2500,terminalGrowthBps:0,rationale:"Synthetic composition fixture",evidenceIds:["fixture-input"]}));
 const review=envelope({issuerId,currency:"USD",baseRevisionId:"annual",reviewedAt:asOf,reviewEvidenceId:"fixture-review",coverage:"REVIEWED_FCFF_INPUTS_V1",scenarios:cases},"forecast-review","review-policy");
 const i={...canonicalInput,reviewedAssumptions:review,context:{...context,assumptionPolicyId:"review-policy"}};
 const r=evaluateReviewedCanonicalValuation(i);assert.equal(r.status,"AVAILABLE");if(r.status!=="AVAILABLE")return;
 assert.equal(r.valuation.scenarios[1].valuePerShare,"190.000000");assert.equal(r.reviewedAssumptionRevisionId,"forecast-review");assert.equal(r.authority,"NONE");
 const risk=r.sensitivity;
 for(const [price,expected] of [["75","DISCOUNT_SURVIVES_STRESS"],["85","DISCOUNT_SENSITIVE_TO_STRESS"],
   ["190","WITHIN_ESTIMATED_RANGE"],["291","ABOVE_OPTIMISTIC_VALUE"]]){
   const assessment=reviewOpportunity({...i,quoteEvidence:{...i.quoteEvidence,value:{...i.quoteEvidence.value,price}}});
   assert.equal(assessment.decision,"ABSTAIN");assert.equal(assessment.orders,null);
   assert.equal(assessment.status,"RESEARCH_ONLY");
   if(assessment.status==="RESEARCH_ONLY")assert.equal(assessment.conclusion,expected);
 }
 const unverified=reviewOpportunity({...i,quoteEvidence:{...i.quoteEvidence,quality:{coverage:"FULL",flags:["LATENCY_NOT_VERIFIED"]}}});
 assert.equal(unverified.status,"BLOCKED");assert.equal(unverified.valuation,null);
 assert.deepEqual(risk.range,{low:"90.000000",central:"190.000000",high:"290.000000"});
 assert.equal(risk.impliedFcffMultiplier,"0.425000");
 assert.equal(risk.relativeSpread,"1.052632");
 assert.equal(risk.position,"BELOW_RANGE");
 assert.equal(risk.coverage,"COMPLETE");
 assert.equal(risk.belowConservativeInAllCases,true);
 assert.equal(risk.decision,"ABSTAIN");assert.equal(risk.orders,null);
 const higherRate=risk.stress[0];
 assert.equal(higherRate.status,"CALCULATED");
 if(higherRate.status==="CALCULATED")assert.equal(higherRate.central,"171.818182");
 const compare=(price:string)=>{
   const v=evaluateReviewedCanonicalValuation({...i,quoteEvidence:{...i.quoteEvidence,value:{...i.quoteEvidence.value,price}}});
   assert.equal(v.status,"AVAILABLE");if(v.status!=="AVAILABLE")throw Error("EXPECTED_REVIEWED_VALUE");
   return v.sensitivity;
 };
 assert.equal(compare("85").belowConservativeInAllCases,false);
 assert.equal(compare("90").position,"WITHIN_RANGE");
 assert.equal(compare("89.999999999999").position,"BELOW_RANGE");
 assert.equal(compare("290.000000000001").position,"ABOVE_RANGE");
 assert.equal(compare("190").impliedFcffMultiplier,"1.000000");
 assert.equal(compare("75").revisionId,risk.revisionId);
 assert.notEqual(compare("76").revisionId,risk.revisionId);
 const limited=evaluateReviewedCanonicalValuation({...i,reviewedAssumptions:{...review,value:{...review.value,
   scenarios:cases.map(c=>({...c,terminalGrowthBps:-1000}))}}});
 assert.equal(limited.status,"AVAILABLE",JSON.stringify(limited));
 if(limited.status==="AVAILABLE"){
   assert.equal(limited.sensitivity.coverage,"PARTIAL");
   assert.equal(limited.sensitivity.belowConservativeInAllCases,null);
 }
 for(const bad of [{...i,reviewedAssumptions:null},{...i,reviewedAssumptions:{...review,revisionId:"annual"}},{...i,reviewedAssumptions:{...review,value:{...review.value,baseRevisionId:"other"}}}]){
  const v=evaluateReviewedCanonicalValuation(bad);assert.equal(v.status,"UNAVAILABLE");if(v.status==="UNAVAILABLE")assert.equal(v.stage,"REVIEWED_DCF");
 }
 for(const bad of [{...i,capitalEvidence:null},{...i,quoteEvidence:null},{...i,quoteEvidence:{...i.quoteEvidence,quality:{coverage:"FULL",flags:["LATENCY_NOT_VERIFIED"]}}},{...i,capitalEvidence:{...capital,revisionId:"forecast-review"}}]){
  const v=evaluateReviewedCanonicalValuation(bad);assert.equal(v.status,"UNAVAILABLE");if(v.status==="UNAVAILABLE")assert.equal(v.stage,"EQUITY");
 }
 assert.equal(evaluateReviewedCanonicalValuation({...i,registry:[]}).status,"UNAVAILABLE");
});
