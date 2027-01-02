import {screenAllocationPage} from "../server/issuerDashboard";
import {bindReviewTime,matchesListing,previewReviewReader,reviewedPosition} from "../server/marketComparison";
import {createHash} from "node:crypto";
import {statementSchema} from "../../market-data-core/annualStatement";
import {reviewOpportunity,assessReviewedOpportunity,matchScreenedFiling} from "../intelligence/opportunityReview";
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

import { evaluateRelativeValuation } from "../intelligence/equityValuation";
import {evaluateOpportunityResearch,summarizeOpportunityDiscovery} from "../intelligence/opportunityResearch";
test("relative valuation reuses complete reviewed capital and current quote without a DCF forecast",()=>{
 const relative={annualEvidence:annual,capitalEvidence:capital,quoteEvidence:quote,registry,context:{...context,annualPolicyId:"annual-policy"}};
 const r=evaluateRelativeValuation(relative);assert.equal(r.status,"PARTIAL");if(!("metrics" in r))return;
 assert.equal(r.dilutedEquityValue,"750.000000");assert.equal(r.estimatedEnterpriseValue,"850.000000");
 assert.equal(r.metrics.dilutedEquityToReportedNetIncome.value,"7.500000");
 assert.equal(r.metrics.dilutedEquityToSales.value,"0.750000");
 assert.equal(r.metrics.estimatedEnterpriseValueToReportedOperatingIncome.value,"4.250000");
 assert.equal(r.metrics.reportedNetIncomeYieldOnDilutedEquity.value,"0.133333");
 assert.equal(r.conventionalPE,null);assert.equal(r.conventionalMarketCap,null);assert.equal(r.peerRanking,null);
 assert.equal(evaluateRelativeValuation({...relative,capitalEvidence:null}).status,"UNAVAILABLE");
 assert.equal(evaluateRelativeValuation({...relative,quoteEvidence:null}).status,"UNAVAILABLE");
 const negative=evaluateRelativeValuation({...relative,annualEvidence:{...annual,value:{...annual.value,netIncome:"-100"}}});
 assert.equal(negative.status,"PARTIAL");if("metrics" in negative){
 assert.equal(negative.metrics.dilutedEquityToReportedNetIncome.value,null);
 assert.equal(negative.metrics.reportedNetIncomeYieldOnDilutedEquity.value,"-0.133333");}
});

test("discovery preserves real blockers instead of treating financial metrics as trade eligibility",()=>{
 const source={secHash:"a".repeat(64),nasdaqHash:"b".repeat(64)};
 const f={observedAt:asOf,revisionIds:["annual"],metrics:{operatingMargin:{value:"0.2"}},capitalReconciliation:null,factors:{status:"PARTIAL",features:[{value:"0.2"}]}};
 const r=summarizeOpportunityDiscovery([{ticker:"AAA",cik:"0000000001",status:"RESEARCH_METRICS_AVAILABLE",financials:f},
 {ticker:"BBB",cik:"0000000002",status:"IDENTITY_REVIEW_REQUIRED",financials:null}],asOf,source);
 assert.equal(r.eligibleCount,0);assert.equal(r.candidates[0].status,"RESEARCH_CANDIDATE");
 assert.equal(r.candidates[1].status,"RESEARCH_BLOCKED");assert.ok(r.candidates[0].blockers.includes("BROKER_ELIGIBILITY_UNVERIFIED"));
 assert.equal(r.investmentRanking,null);
});
test("canonical orchestration retains relative metrics when assumptions are missing, without ranking",()=>{
 const r=evaluateOpportunityResearch({annualEvidence:annual,priorAnnualEvidence:null,assumptionEvidence:null,capitalEvidence:capital,quoteEvidence:quote,registry,
 context:{...context,annualPolicyId:"annual-policy",assumptionPolicyId:"assumptions",approvedRightsPolicyIds:["annual-policy","assumptions","capital-policy","quote-policy"]},
 sensitivityGrid:null});
 assert.equal(r.status,"PARTIAL");if(!("relative" in r))return;
 assert.equal(r.projection.status,"UNAVAILABLE");assert.equal(r.intrinsic,null);
 assert.equal(r.relative.status,"PARTIAL");assert.equal(r.investmentEligibility,"UNAVAILABLE");assert.equal(r.investmentRanking,null);
 assert.equal(r.allocation,null);assert.ok(r.blockers.includes("FORECAST_CALIBRATION_UNVERIFIED"));
});

test("reverse DCF uses the same canonical price, capital and annual evidence in opportunity orchestration",()=>{
 const assumptionEvidence=envelope({issuerId,currency:"USD",baseRevisionId:"annual",modelScope:"NONFINANCIAL_OPERATING_ENTERPRISE",
 modelSuitabilityEvidenceId:"fixture-model",method:"REVENUE_EBIT_TAX_NET_REINVESTMENT_V1",
 scenarios:["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,assumptionId:"fixture-"+name,rationale:"Synthetic only",
 waccBps:1000,terminalGrowthBps:0,years:Array.from({length:3},()=>({revenueGrowthBps:0,operatingMarginBps:1000+i*500,effectiveOperatingTaxBps:2000,netReinvestmentBpsOfRevenue:200}))}))},"assumption-fixture","assumptions");
 const r=evaluateOpportunityResearch({annualEvidence:annual,priorAnnualEvidence:null,assumptionEvidence,capitalEvidence:capital,quoteEvidence:quote,registry,
 context:{...context,annualPolicyId:"annual-policy",assumptionPolicyId:"assumptions",approvedRightsPolicyIds:["annual-policy","assumptions","capital-policy","quote-policy"]},sensitivityGrid:{waccOffsetsBps:[-100,0,100],terminalGrowthOffsetsBps:[-100,0,100]}});
 assert.equal(r.status,"PARTIAL");
 assert.equal(r.reverseDcf?.status,"CONDITIONAL_BRACKET");
 assert.equal(r.reverseDcf.targetEnterpriseValue,"850.000000");
 assert.ok(r.reverseDcf.bracket.upperGrowthBps<0);
 assert.equal(r.investmentRanking,null);assert.equal(r.investmentEligibility,"UNAVAILABLE");
});

import {evaluateConditionalDecision} from "../intelligence/conditionalInvestmentDecision";
test("decision rules distinguish conditional buy, hold and sell while all real actions abstain",async()=>{
 const assumptions=envelope({issuerId,currency:"USD",baseRevisionId:"annual",modelScope:"NONFINANCIAL_OPERATING_ENTERPRISE",
 modelSuitabilityEvidenceId:"fixture-model",method:"REVENUE_EBIT_TAX_NET_REINVESTMENT_V1",
 scenarios:["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,assumptionId:"fixture-"+name,rationale:"Synthetic only",
 waccBps:1000,terminalGrowthBps:0,years:Array.from({length:3},()=>({revenueGrowthBps:0,operatingMarginBps:1500+i*500,effectiveOperatingTaxBps:2000,netReinvestmentBpsOfRevenue:200}))}))},"assumption-fixture","assumptions");
 const prior=envelope({...annual.value,periodStart:"2024-01-01",periodEnd:"2024-12-31",revenue:"900"},"prior","annual-policy");
 const opportunity={annualEvidence:annual,priorAnnualEvidence:prior,assumptionEvidence:assumptions,capitalEvidence:capital,quoteEvidence:quote,registry,
 context:{...context,annualPolicyId:"annual-policy",assumptionPolicyId:"assumptions",approvedRightsPolicyIds:["annual-policy","assumptions","capital-policy","quote-policy"]},sensitivityGrid:{waccOffsetsBps:[-100,0,100],terminalGrowthOffsetsBps:[-100,0,100]}};
 const policy={scope:"CONDITIONAL_DECISION_RESEARCH_ONLY",policyRevisionId:"fixture-policy",reviewEvidenceId:"fixture-review",validFrom:"2026-12-01T00:00:00.000Z",validUntil:"2026-12-31T00:00:00.000Z",
 holdingScenario:"NOT_HELD",minimumConservativeMarginBps:1000,minimumOptimisticOvervaluationBps:1000,maximumTerminalValueFractionBps:9000,maximumScenarioSpreadBps:10000};
 const cases=["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,years:Array.from({length:3},()=>({revenueGrowthBps:0,operatingMarginBps:1000+1000*i,taxRateBps:0,operatingDaToRevenueBps:500,capexToRevenueBps:500,incrementalOperatingWorkingCapitalBps:1000})),riskFreeBps:400,equityRiskPremiumBps:600,betaMilli:1000,debtSpreadBps:200,debtWeightBps:0,debtTaxRateBps:2500,terminalGrowthBps:0,rationale:"Synthetic composition fixture",evidenceIds:["fixture-input"]}));
 const review=envelope({issuerId,currency:"USD",baseRevisionId:"annual",reviewedAt:asOf,reviewEvidenceId:"fixture-review",coverage:"REVIEWED_FCFF_INPUTS_V1",scenarios:cases},"forecast-review","review-policy");

 const reviewed={...canonicalInput,reviewedAssumptions:review,context:{...context,assumptionPolicyId:"review-policy"},
  quoteEvidence:{...canonicalInput.quoteEvidence,value:{...canonicalInput.quoteEvidence.value,price:"40"}}};
 const combined={...opportunity,annualEvidence:secAnnual,quoteEvidence:reviewed.quoteEvidence,
  priorAnnualEvidence:{...prior,sourceRefs:secAnnual.sourceRefs,rights:secAnnual.rights},
  context:{...opportunity.context,annualPolicyId:SEC_ANNUAL_POLICY,approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,"assumptions","capital-policy","quote-policy"]}};
 const instrumentFigi="BBG001S5N8V8",listingFigi="BBG000B9XRY4";
 const mapped={...identity,identifiers:identity.identifiers.map(e=>e.scope==="INSTRUMENT"?{...e,type:"FIGI" as const,value:instrumentFigi}:e)};
 const mappedInputs={reviewed:{...reviewed,registry:[mapped]},policy,opportunity:combined};
 const cik="0000320193";
 const annualRevisionIds=[secAnnual,combined.priorAnnualEvidence].map(e=>{
  const {issuerId:_,...facts}=statementSchema.parse(e.value);
  return "sha256:"+createHash("sha256").update(JSON.stringify([cik,accession,facts])).digest("hex");
 });
 const key={cik,ticker:"TEST",mic:"XNAS",accession,instrumentFigi,listingFigi,annualRevisionIds};
 assert.equal(matchScreenedFiling(mappedInputs,key),true);
 assert.equal(previewReviewReader({...process.env,VERCEL_ENV:"production"}),undefined);
 const binding={cik,ticker:key.ticker,mic:key.mic,listing:listingFigi,instrument:instrumentFigi};
 assert.equal(matchesListing(mapped,binding),true);
 assert.equal(matchesListing(mapped,{...binding,listing:instrumentFigi}),false);
 const bound=bindReviewTime(JSON.parse(JSON.stringify(mappedInputs)),new Date(asOf));
 assert.ok(bound);
 assert.equal(assessReviewedOpportunity(bound).status,"CROSSCHECKED_RESEARCH");
 assert.equal(bindReviewTime(mappedInputs,new Date(Date.parse(asOf)-1)),null);
 assert.equal(bindReviewTime(mappedInputs,new Date(Date.parse(asOf)+170001)),null);
 assert.equal(bindReviewTime({},new Date(asOf)),null);
 for(const mismatch of [{mic:"XNYS"},{ticker:"OTHER"},{listingFigi:instrumentFigi},{cik:"0000000001"},
    {instrumentFigi:listingFigi},{annualRevisionIds:[...annualRevisionIds].reverse()},{accession:"0000320193-26-000002"}]){
  assert.equal(matchScreenedFiling(mappedInputs,{...key,...mismatch}),false);
 }
 assert.equal(assessReviewedOpportunity({...mappedInputs,opportunity:{...combined,quoteEvidence:quote}}).status,"BLOCKED");
 const paired=assessReviewedOpportunity({reviewed,policy,opportunity:combined});
 assert.equal(paired.status,"CROSSCHECKED_RESEARCH","reason" in paired?paired.reason:undefined);
 const checked={...paired,cik,ticker:key.ticker};
 const visible=reviewedPosition(checked,Date.parse(asOf));
 assert.deepEqual(visible,{position:"BELOW_RANGE",marketDate:quote.value.marketDate,asOf});
 assert.equal(reviewedPosition({...checked,cik:"0000000001"},Date.parse(asOf)),null);
 assert.equal(reviewedPosition(checked,Date.parse(asOf)+300001),null);
 const listed={ticker:"TEST",mic:"XNYS" as const,cik,issuerName:"Test Company"};
 const value={value:"0.1"};
 const page={totalIssuers:1,coverage:{processed:1},rows:[{...listed,status:"RESEARCH_METRICS_AVAILABLE",
  identityEvidence:{reason:"SUPPORTING_MATCH",figi:{figi:listingFigi,shareClassFIGI:instrumentFigi}},
  financials:{apiObservedAt:asOf,observedAt:asOf,accession,revisionIds:annualRevisionIds,sourceUri:secAnnual.sourceRefs[0].sourceDocumentUri,
   thesis:{status:"RESEARCH_THESIS",revisionId:"test",observations:[]},industryApplicability:{status:"AVAILABLE",dcfApplicability:"APPLICABLE"},
   periodEnd:annual.value.periodEnd,reportingCurrency:"USD",metrics:{operatingMargin:value,netMargin:value,revenueGrowth:value,
    freeCashFlowMargin:value,freeCashFlow:value,currentRatio:value,netDebt:value}}}],
   researchQueue:{queue:[{ticker:"TEST",cik,thesisRevisionId:"test",stage:"VALUATION_RESEARCH"}]}} as unknown as Parameters<typeof screenAllocationPage>[0];
 const input=bindReviewTime(JSON.parse(JSON.stringify(mappedInputs).replaceAll("XNAS","XNYS")),new Date(asOf));
 assert.ok(input);
 const sample=await screenAllocationPage(page,[listed],asOf,async()=>input,()=>new Date(asOf));
 assert.equal(sample.cards[0].stage,"COMPARED",sample.cards[0].reason);
 assert.deepEqual(sample.cards[0].comparison,visible);
 assert.equal(JSON.stringify(sample).includes("BUY_RESEARCH"),false);
 assert.equal(sample.orders,null);
 const blocked=await screenAllocationPage(page,[listed],asOf,async()=>null,()=>new Date(asOf));
 assert.equal(blocked.cards[0].comparison,null);
 assert.equal(blocked.cards[0].stage,"PRICE");
 assert.equal(paired.conditionalAction,"BUY_RESEARCH");
 assert.equal(paired.decision,"ABSTAIN");assert.equal(paired.orders,null);
 for(const invalid of [{...reviewed,capitalEvidence:null},{...reviewed,reviewedAssumptions:null},
  {...reviewed,quoteEvidence:{...reviewed.quoteEvidence,quality:{coverage:"FULL",flags:["LATENCY_NOT_VERIFIED"]}}}]){
  assert.equal(assessReviewedOpportunity({reviewed:invalid,policy,opportunity:combined}).status,"BLOCKED");
 }
 assert.equal(assessReviewedOpportunity({reviewed,policy,opportunity:{...combined,priorAnnualEvidence:null}}).status,"BLOCKED");
 const atPrice=(price:string,holdingScenario:string)=>evaluateConditionalDecision({opportunity:{...opportunity,quoteEvidence:{...quote,value:{...quote.value,price}}},policy:{...policy,holdingScenario}});
 for(const [price,holding,action] of [["50","NOT_HELD","BUY_RESEARCH"],["120","HELD","HOLD_RESEARCH"],["220","HELD","SELL_RESEARCH"],["220","NOT_HELD","ABSTAIN"]]){
  const r=atPrice(price,holding);assert.equal(r.status,"CONDITIONAL_RULE_EVALUATION");assert.equal(r.conditionalAction,action);assert.equal(r.decision,"ABSTAIN");assert.equal(r.orders,null);assert.equal(r.allocation,null);
 }
 const stressed={...opportunity,quoteEvidence:{...quote,value:{...quote.value,price:"50"}},sensitivityGrid:{waccOffsetsBps:[-100,0,2000],terminalGrowthOffsetsBps:[-1000,0,100]}};
 const failedEntry=evaluateConditionalDecision({opportunity:stressed,policy});
 assert.equal(failedEntry.conditionalAction,"ABSTAIN");assert.equal(failedEntry.reason,"ENTRY_MARGIN_FAILS_STRESS");
 assert.equal(reviewConditionalDecision({opportunity:stressed,policy},failedEntry).status,"NUMERICAL_CROSSCHECK_PASS");
 const stressedExit={...opportunity,quoteEvidence:{...quote,value:{...quote.value,price:"220"}},sensitivityGrid:{waccOffsetsBps:[-500,0,100],terminalGrowthOffsetsBps:[-100,0,300]}};
 const failedExit=evaluateConditionalDecision({opportunity:stressedExit,policy:{...policy,holdingScenario:"HELD"}});
 assert.equal(failedExit.conditionalAction,"ABSTAIN");assert.equal(failedExit.reason,"EXIT_MARGIN_FAILS_STRESS");
 const fragile=evaluateConditionalDecision({opportunity,policy:{...policy,maximumTerminalValueFractionBps:100}});
 assert.equal(fragile.conditionalAction,"ABSTAIN");assert.equal(fragile.reason,"MODEL_FRAGILITY_LIMIT_EXCEEDED");
 assert.equal(evaluateConditionalDecision({opportunity:{...opportunity,capitalEvidence:null},policy}).status,"UNAVAILABLE");
 assert.equal(evaluateConditionalDecision({opportunity,policy:{...policy,validUntil:asOf}}).status,"UNAVAILABLE");
 assert.equal(evaluateConditionalDecision({opportunity,policy:null}).status,"UNAVAILABLE");
 const missing=evaluateConditionalDecision({opportunity:{...opportunity,priorAnnualEvidence:null},policy});
 assert.equal(missing.conditionalAction,"ABSTAIN");assert.equal(missing.reason,"FUNDAMENTAL_EVIDENCE_INCOMPLETE");
});

import {reviewConditionalDecision} from "../intelligence/conditionalDecisionReview";
import {compareConditionalOpportunities} from "../intelligence/compareConditionalOpportunities";
test("alternate DCF arithmetic and decision table detect tampering; cohort Pareto is conditional only",()=>{
 const make=(issuer:string,instrument:string,listing:string,price:string)=>{
  const facts={...annual,value:{...annual.value,issuerId:issuer}};
  const assumptions=envelope({issuerId:issuer,currency:"USD",baseRevisionId:"annual",modelScope:"NONFINANCIAL_OPERATING_ENTERPRISE",
   modelSuitabilityEvidenceId:"fixture-model",method:"REVENUE_EBIT_TAX_NET_REINVESTMENT_V1",
   scenarios:["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,assumptionId:"fixture-"+name,rationale:"Synthetic only",
    waccBps:1000,terminalGrowthBps:0,years:Array.from({length:3},()=>({revenueGrowthBps:0,operatingMarginBps:1500+i*500,effectiveOperatingTaxBps:2000,netReinvestmentBpsOfRevenue:200}))}))},"assumption-fixture","assumptions");
  const prior=envelope({...facts.value,periodStart:"2024-01-01",periodEnd:"2024-12-31",revenue:"900"},"prior","annual-policy");
  return {annualEvidence:facts,priorAnnualEvidence:prior,assumptionEvidence:assumptions,
   capitalEvidence:{...capital,value:{...capital.value,issuerId:issuer,instrumentId:instrument}},
   quoteEvidence:{...quote,value:{...quote.value,issuerId:issuer,instrumentId:instrument,listingId:listing,price}},
   registry:{instrument:{...registry.instrument,issuerId:issuer,instrumentId:instrument},listing:{...registry.listing,instrumentId:instrument,listingId:listing}},
   context:{...context,annualPolicyId:"annual-policy",assumptionPolicyId:"assumptions",approvedRightsPolicyIds:["annual-policy","assumptions","capital-policy","quote-policy"]},sensitivityGrid:{waccOffsetsBps:[-100,0,100],terminalGrowthOffsetsBps:[-100,0,100]}};
 };
 const policy={scope:"CONDITIONAL_DECISION_RESEARCH_ONLY",policyRevisionId:"fixture-policy",reviewEvidenceId:"fixture-review",validFrom:"2026-12-01T00:00:00.000Z",validUntil:"2026-12-31T00:00:00.000Z",
  holdingScenario:"NOT_HELD",minimumConservativeMarginBps:1000,minimumOptimisticOvervaluationBps:1000,maximumTerminalValueFractionBps:9000,maximumScenarioSpreadBps:10000};
 const a=make(issuerId,instrumentId,listingId,"40");
 const second="22222222-2222-4222-8222-222222222222",b=make(second,"second-common","second-listing","50");
 const input={opportunity:a,policy},d=evaluateConditionalDecision(input);
 assert.equal(d.status,"CONDITIONAL_RULE_EVALUATION");
 assert.equal(d.conditionalAction,"BUY_RESEARCH");
 const r=reviewConditionalDecision(input,d);
 assert.equal(r.status,"NUMERICAL_CROSSCHECK_PASS");assert.equal(r.decision,"ABSTAIN");assert.equal(r.modelValidation,null);
 assert.equal(reviewConditionalDecision(input,{...d,conditionalAction:"SELL_RESEARCH"}).status,"REVIEW_BLOCKED");
 assert.equal(reviewConditionalDecision({...input,opportunity:b},d).status,"REVIEW_BLOCKED");
 const boundary={opportunity:make(issuerId,instrumentId,listingId,"81"),policy};
 assert.equal(reviewConditionalDecision(boundary,evaluateConditionalDecision(boundary)).status,"REVIEW_BLOCKED");
 const cohort={scope:"REVIEWED_CONDITIONAL_VALUATION_COHORT",cohortRevisionId:"cohort",comparabilityReviewId:"fixture-comparability",asOf,currency:"USD",forecastYears:3,
  members:[{issuerId,instrumentId,listingId},{issuerId:second,instrumentId:"second-common",listingId:"second-listing"}]};
 const cmp=compareConditionalOpportunities({opportunities:[b,a],cohort,policy});
 assert.equal(cmp.status,"CONDITIONAL_COMPARISON");
 assert.deepEqual(cmp.researchParetoInstrumentIds,[instrumentId]);assert.equal(cmp.investmentRanking,null);assert.equal(cmp.selectedInstrument,null);
 assert.equal(compareConditionalOpportunities({opportunities:[a,b],cohort:{...cohort,currency:"EUR"},policy}).status,"UNAVAILABLE");
 assert.equal(compareConditionalOpportunities({opportunities:[a,{...b,capitalEvidence:null}],cohort,policy}).status,"UNAVAILABLE");
 assert.equal(compareConditionalOpportunities({opportunities:[a,b],cohort,policy:{...policy,holdingScenario:"HELD"}}).status,"UNAVAILABLE");
});
