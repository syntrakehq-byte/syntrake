import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {parseSecIssuerCatalog} from "../../market-data-core/secIssuerCatalog";
import {parseNasdaqDirectory} from "../../market-data-core/nasdaqResearchUniverse";
import {researchNasdaqIssuerBatch} from "../intelligence/issuerResearch";
import { normalizeSecAnnualStatements,readSecAnnualStatements,normalizeSecIssuerAnnualResearch,SEC_ANNUAL_POLICY } from "../../market-data-core/secAnnualStatements";
import { analyzeAnnualFundamentals, calculateAnnualMetrics, calculateAnnualSupplementMetrics, calculateCapitalEfficiencyMetrics } from "../intelligence/fundamentalAnalysis";
const mapping={issuerId:"11111111-1111-4111-8111-111111111111",cik:"0000320193",reportingCurrency:"USD" as const,identityEvidence:"Synthetic test mapping only"};
const observedAt="2026-12-04T20:00:00.000Z";
const accn="0000320193-26-000001";
const filings={cik:"0000320193",filings:{recent:{accessionNumber:[accn],reportDate:["2025-12-31"],filingDate:["2026-02-01"],acceptanceDateTime:["2026-02-01T10:00:00.000Z"],form:["10-K"]}}};
function fact(val:number,start:string|undefined,end="2025-12-31",accession=accn){
  return {val,...(start?{start}:{}),end,accn:accession,form:"10-K",filed:"2026-02-01"};
}
function unit(...values:unknown[]){return {units:{USD:values}};}
function company(){return {cik:320193,facts:{"us-gaap":{
  RevenueFromContractWithCustomerExcludingAssessedTax:unit(fact(1000,"2025-01-01"),fact(800,"2024-01-01","2024-12-31"),fact(99999,"2025-01-01","2025-12-31","0000320193-25-000001")),
  OperatingIncomeLoss:unit(fact(200,"2025-01-01")),NetIncomeLoss:unit(fact(-50,"2025-01-01")),
  NetCashProvidedByUsedInOperatingActivities:unit(fact(300,"2025-01-01")),
  PaymentsToAcquirePropertyPlantAndEquipment:unit(fact(100,"2025-01-01")),
  AssetsCurrent:unit(fact(400,undefined)),LiabilitiesCurrent:unit(fact(200,undefined)),
  CashAndCashEquivalentsAtCarryingValue:unit(fact(300,undefined)),
}}};}
test("exact accession, current observation, consolidated USD and comparable fiscal years feed analytics",()=>{
  const e=normalizeSecAnnualStatements(company(),filings,mapping,observedAt);
  assert.equal(e.current.asKnownAt,observedAt);assert.equal(e.current.sourceRefs[0].originalSourceId,accn);
  const a=analyzeAnnualFundamentals(e.current,e.prior,{issuerId:mapping.issuerId,asOf:observedAt,observedAt,approvedRightsPolicyId:SEC_ANNUAL_POLICY});
  assert.equal(a.status,"PARTIAL");assert.equal(a.metrics.operatingMargin.value,"0.200000");assert.equal(a.metrics.revenueGrowth.value,"0.250000");assert.equal(a.metrics.netDebt.value,null);
});
test("rejects different CIK, future filing, amended filing and ambiguous fiscal periods",()=>{
  assert.throws(()=>normalizeSecAnnualStatements({...company(),cik:42},filings,mapping,observedAt),/SEC_IDENTITY_MISMATCH/);
  const recent=filings.filings.recent;
  for(const change of [{acceptanceDateTime:["2026-12-05T00:00:00.000Z"]},{form:["10-K/A"]}]){
    assert.throws(()=>normalizeSecAnnualStatements(company(),{...filings,filings:{recent:{...recent,...change}}},mapping,observedAt));
  }
  const x=company();x.facts["us-gaap"].OperatingIncomeLoss=unit(fact(200,"2025-01-02"));
  assert.throws(()=>normalizeSecAnnualStatements(x,filings,mapping,observedAt),/SEC_ANNUAL_PERIOD_UNRESOLVED/);
});
test("conflicting duplicate facts and unsafe integers become unavailable, not zero",()=>{
  const x=company();x.facts["us-gaap"].OperatingIncomeLoss=unit(fact(200,"2025-01-01"),fact(201,"2025-01-01"));
  x.facts["us-gaap"].AssetsCurrent=unit(fact(Number.MAX_SAFE_INTEGER+1,undefined));
  const e=normalizeSecAnnualStatements(x,filings,mapping,observedAt);
  assert.equal(e.current.value?.operatingIncome,null);assert.equal(e.current.value?.currentAssets,null);
});
test("uses fixed SEC endpoints, no redirects and exactly two calls",async()=>{
  const seen:string[]=[];
  const e=await readSecAnnualStatements(mapping,{userAgent:"SYNTRAKE Test security@syntrake.com",clock:()=>new Date(observedAt),transport:async(url,init)=>{
    seen.push(url);assert.equal(init.redirect,"error");
    return Response.json(seen.length===1?filings:company());
  }});
  assert.deepEqual(seen,["https://data.sec.gov/submissions/CIK0000320193.json","https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json"]);
  assert.equal(e.accession,accn);
});

test("capital inventory uses latest original quarterly filing, preserves fact semantics and never grants bridge authority",()=>{
  const latest="0000320193-26-000002";
  const recent={accessionNumber:[latest,accn],reportDate:["2026-09-30","2025-12-31"],filingDate:["2026-11-01","2026-02-01"],
    acceptanceDateTime:["2026-11-01T10:00:00.000Z","2026-02-01T10:00:00.000Z"],form:["10-Q","10-K"]};
  const q=(val:number,end="2026-09-30",start?:string)=>({val,end,...(start?{start}:{}),accn:latest,form:"10-Q",filed:"2026-11-01"});
  const x=company(),g=x.facts["us-gaap"];
  g.CashAndCashEquivalentsAtCarryingValue=unit(fact(300,undefined),q(350));
  const evidence=normalizeSecAnnualStatements({...x,facts:{...x.facts,
    "us-gaap":{...g,LongTermDebtCurrent:unit(q(200),q(201)),LongTermDebtNoncurrent:unit(q(800)),
      WeightedAverageNumberOfDilutedSharesOutstanding:{units:{shares:[q(120,"2026-09-30","2026-07-01")]}}},
    dei:{EntityCommonStockSharesOutstanding:{units:{shares:[q(100,"2026-10-25")]}}}
  }},{...filings,filings:{recent}},mapping,observedAt);
  const capital=evidence.capital;assert.ok(capital);assert.equal(capital.accession,latest);
  assert.equal(capital.bridgeAuthority,"NONE");
  const find=(tag:string)=>capital.facts.find(f=>f.tag===tag);
  assert.equal(find("CashAndCashEquivalentsAtCarryingValue")?.value,"350");
  assert.equal(find("LongTermDebtCurrent")?.status,"CONFLICT");
  assert.equal(find("LongTermDebtNoncurrent")?.value,"800");
  assert.equal(find("EntityCommonStockSharesOutstanding")?.value,"100");
  assert.equal(find("WeightedAverageNumberOfDilutedSharesOutstanding")?.value,"120");
  assert.equal(find("PreferredStockValue")?.status,"MISSING");
  assert.equal(find("PreferredStockValue")?.value,null);
});

test("issuer-level research reuses annual facts and metrics without fabricating a canonical issuer UUID",()=>{
 const r=normalizeSecIssuerAnnualResearch(company(),filings,"0000320193",observedAt);
 assert.equal(r.scope,"SEC_ISSUER_RESEARCH");assert.equal(r.authority,"NONE");assert.equal(r.cik,"0000320193");
 assert.equal("issuerId" in r.current,false);assert.equal(r.accession,accn);
 const metrics=calculateAnnualMetrics(r.current,r.prior);
 assert.equal(metrics.operatingMargin.value,"0.200000");assert.equal(metrics.revenueGrowth.value,"0.250000");assert.equal(metrics.netDebt.value,null);
 assert.throws(()=>normalizeSecIssuerAnnualResearch(company(),filings,"0000789019",observedAt),/SEC_IDENTITY_MISMATCH/);
});

test("canonical revision hash remains byte-compatible with the previous schema key order",()=>{
 const e=normalizeSecAnnualStatements(company(),filings,mapping,observedAt);
 assert.ok(e.current.value);
 const previousShape={issuerId:mapping.issuerId,reportingCurrency:"USD",accountingBasis:"US_GAAP",
  periodStart:"2025-01-01",periodEnd:"2025-12-31",periodKind:"ANNUAL",scope:"CONSOLIDATED",
  revenue:"1000",operatingIncome:"200",netIncome:"-50",operatingCashFlow:"300",capexOutflow:"100",
  currentAssets:"400",currentLiabilities:"200",totalDebt:null,cashAndEquivalents:"300"};
 assert.equal(JSON.stringify(e.current.value),JSON.stringify(previousShape));
 assert.equal(e.current.revisionId,"sha256:"+createHash("sha256").update(JSON.stringify([mapping.cik,accn,previousShape])).digest("hex"));
});
test("research pipeline abstains on missing FIGI and unapproved source rights without fetching financials",async()=>{
 const sec=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[320193,"Apple Inc.","AAPL","Nasdaq"]]}),observedAt);
 const directory=parseNasdaqDirectory(["Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares","AAPL|Apple Inc. - Common Stock|Q|N|N|40|N|N","File Creation Time: 1204202614:30|||||||"].join("\n"),observedAt);
 let calls=0;
 const options={asOf:observedAt,tickers:["AAPL"],approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,"openfigi-public-symbology-v1"],userAgent:"SYNTRAKE Test security@syntrake.com",clock:()=>new Date(observedAt),transport:async(url:RequestInfo|URL)=>{calls++;assert.equal(url,"https://api.openfigi.com/v3/mapping");return Response.json([{warning:"No identifier found."}]);}};
 await assert.rejects(researchNasdaqIssuerBatch(sec,directory,{...options,approvedRightsPolicyIds:[]}),/ISSUER_RESEARCH_RIGHTS_UNAPPROVED/);
 assert.equal(calls,0);
 const r=await researchNasdaqIssuerBatch(sec,directory,options);
 assert.equal(calls,1);assert.equal(r.rows[0].status,"IDENTITY_REVIEW_REQUIRED");
 assert.equal(r.rows[0].financials,null);assert.equal(r.rows[0].instrumentEligibility,"UNAVAILABLE");
});

test("issuer research refuses out-of-window identity observations before requesting SEC financial facts",async()=>{
 const sec=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[320193,"Apple Inc.","AAPL","Nasdaq"]]}),observedAt);
 const directory=parseNasdaqDirectory(["Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares","AAPL|Apple Inc. - Common Stock|Q|N|N|40|N|N","File Creation Time: 1204202614:30|||||||"].join("\n"),observedAt);
 let calls=0;
 const result=await researchNasdaqIssuerBatch(sec,directory,{asOf:observedAt,tickers:["AAPL"],approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,"openfigi-public-symbology-v1"],userAgent:"SYNTRAKE Test security@syntrake.com",clock:()=>new Date(Date.parse(observedAt)+300001),transport:async(url)=>{
  calls++;assert.equal(url,"https://api.openfigi.com/v3/mapping");return Response.json([{data:[{figi:"BBG000B9XRY4",shareClassFIGI:"BBG001S5N8V8",compositeFIGI:"BBG000B9XRY4",ticker:"AAPL",name:"Apple Inc.",exchCode:"US",marketSector:"Equity",securityType2:"Common Stock"}]}]);
 }});
 assert.equal(calls,1);assert.equal(result.rows[0].status,"IDENTITY_REVIEW_REQUIRED");assert.equal(result.rows[0].financials,null);
});

test("supplementary annual ratios use exact filed facts and average balances without rewriting existing revisions",()=>{
 const x=company(),g=x.facts["us-gaap"];
 const enriched={...x,facts:{"us-gaap":{...g,
   GrossProfit:unit(fact(400,"2025-01-01")),
   Assets:unit(fact(600,undefined),fact(400,undefined,"2024-12-31")),
   StockholdersEquity:unit(fact(300,undefined),fact(200,undefined,"2024-12-31")),
   ProfitLoss:unit(fact(-40,"2025-01-01")),
 }}};
 const e=normalizeSecIssuerAnnualResearch(enriched,filings,mapping.cik,observedAt);
 const original=normalizeSecIssuerAnnualResearch(x,filings,mapping.cik,observedAt);
 assert.deepEqual(e.revisionIds,original.revisionIds);assert.notEqual(e.supplement.revisionId,original.supplement.revisionId);
 const canonical=normalizeSecAnnualStatements(enriched,filings,mapping,observedAt);
 assert.deepEqual(canonical.supplement,e.supplement);
 const m=calculateAnnualSupplementMetrics(e.current,e.prior,e.supplement.current,e.supplement.prior);
 assert.deepEqual(Object.fromEntries(Object.entries(m).map(([k,v])=>[k,v.value])),{
  grossMargin:"0.400000",returnOnParentEquity:"-0.200000",returnOnAssets:"-0.080000",assetTurnover:"2.000000",parentEquityToAssets:"0.500000"});
 const negative={...e.supplement.current,parentEquity:"-10"};
 assert.equal(calculateAnnualSupplementMetrics(e.current,e.prior,negative,e.supplement.prior).returnOnParentEquity.reason,"NONPOSITIVE_DENOMINATOR");
 const missing=calculateAnnualSupplementMetrics(original.current,original.prior,original.supplement.current,original.supplement.prior);
 assert.ok(Object.values(missing).every(v=>v.value===null));
 assert.equal(calculateAnnualSupplementMetrics(e.current,null,e.supplement.current,null).returnOnAssets.reason,"NO_COMPARABLE_PERIOD");
 assert.equal(calculateAnnualSupplementMetrics(e.current,e.prior,{...e.supplement.current,periodEnd:"2024-12-31"},e.supplement.prior).grossMargin.value,null);
 const conflict={...enriched,facts:{"us-gaap":{...enriched.facts["us-gaap"],GrossProfit:unit(fact(400,"2025-01-01"),fact(401,"2025-01-01"))}}};
 const bad=normalizeSecIssuerAnnualResearch(conflict,filings,mapping.cik,observedAt);
 assert.equal(bad.supplement.current.grossProfit,null);
});

test("capital efficiency extracts exact units and periods, preserves prior hashes, and avoids false EBITDA or dilution",()=>{
 const x=company(),g=x.facts["us-gaap"];
 const enriched={...x,facts:{"us-gaap":{...g,Assets:unit(fact(600,undefined)),Liabilities:unit(fact(360,undefined)),
   DepreciationDepletionAndAmortization:unit(fact(30,"2025-01-01")),
   WeightedAverageNumberOfDilutedSharesOutstanding:{units:{shares:[fact(100,"2025-01-01"),fact(125,"2024-01-01","2024-12-31")],USD:[fact(999,"2025-01-01")]}}
 }}};
 const e=normalizeSecIssuerAnnualResearch(enriched,filings,mapping.cik,observedAt);
 const m=calculateCapitalEfficiencyMetrics(e.current,e.prior,e.capitalEfficiency.current,e.capitalEfficiency.prior,e.supplement.current);
 assert.deepEqual(Object.fromEntries(Object.entries(m).map(([k,v])=>[k,v.value])),{
  reportedDepreciationAndAmortization:"30.000000",operatingIncomePlusReportedDA:"230.000000",weightedAverageDilutedShares:"100.000000",weightedAverageDilutedShareGrowth:"-0.200000",liabilitiesToAssets:"0.600000"});
 const withoutDA={...enriched,facts:{"us-gaap":{...enriched.facts["us-gaap"],DepreciationDepletionAndAmortization:unit(fact(30,"2025-01-01"),fact(31,"2025-01-01"))}}};
 const bad=normalizeSecIssuerAnnualResearch(withoutDA,filings,mapping.cik,observedAt);
 assert.deepEqual(bad.revisionIds,e.revisionIds);assert.equal(bad.supplement.revisionId,e.supplement.revisionId);assert.notEqual(bad.capitalEfficiency.revisionId,e.capitalEfficiency.revisionId);
 assert.equal(calculateCapitalEfficiencyMetrics(bad.current,bad.prior,bad.capitalEfficiency.current,bad.capitalEfficiency.prior,bad.supplement.current).operatingIncomePlusReportedDA.value,null);
 assert.equal(calculateCapitalEfficiencyMetrics(e.current,e.prior,{...e.capitalEfficiency.current,weightedAverageDilutedShares:"0"},e.capitalEfficiency.prior,e.supplement.current).weightedAverageDilutedShareGrowth.value,null);
});

test("issuer research shares the recent capital extraction without a fabricated canonical identity",()=>{
 const x=company(),g=x.facts["us-gaap"],latest="0000320193-26-000002";
 const recent={accessionNumber:[latest,accn],reportDate:["2026-09-30","2025-12-31"],filingDate:["2026-11-01","2026-02-01"],acceptanceDateTime:["2026-11-01T10:00:00.000Z","2026-02-01T10:00:00.000Z"],form:["10-Q","10-K"]};
 const q={val:350,end:"2026-09-30",accn:latest,form:"10-Q",filed:"2026-11-01"};
 const facts={...x,facts:{"us-gaap":{...g,CashAndCashEquivalentsAtCarryingValue:unit(fact(300,undefined),q)}}};
 const submissions={...filings,filings:{recent}};
 const r=normalizeSecIssuerAnnualResearch(facts,submissions,mapping.cik,observedAt),canonical=normalizeSecAnnualStatements(facts,submissions,mapping,observedAt);
 assert.ok(r.capital&&canonical.capital);assert.equal(r.capital.accession,latest);assert.equal(r.capital.revisionId,canonical.capital.revisionId);
 assert.deepEqual(r.capital.facts,canonical.capital.facts);assert.equal("issuerId" in r.capital,false);assert.equal(r.capital.bridgeAuthority,"NONE");
 assert.equal(r.capital.facts.find(f=>f.tag==="CashAndCashEquivalentsAtCarryingValue")?.value,"350");
 assert.equal(r.capital.facts.find(f=>f.tag==="PreferredStockValue")?.value,null);
 assert.equal(normalizeSecIssuerAnnualResearch(company(),filings,mapping.cik,observedAt).capital,null);
});


test("three-period same-filing projection drivers preserve dates, nulls and base revisions",async()=>{
 const {analyzeProjectionHistory}=await import("../intelligence/projectionHistory");
 const x=company(),g=x.facts["us-gaap"];
 const enriched={...x,facts:{"us-gaap":{...g,
 RevenueFromContractWithCustomerExcludingAssessedTax:unit(fact(1000,"2025-01-01"),fact(800,"2024-01-01","2024-12-31"),fact(640,"2023-01-01","2023-12-31"),fact(1,"2023-01-01","2023-12-31","0000320193-25-000001")),
 IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest:unit(fact(200,"2025-01-01")),
 IncomeTaxExpenseBenefit:unit(fact(40,"2025-01-01")),
 DepreciationDepletionAndAmortization:unit(fact(50,"2025-01-01"))}}};
 const e=normalizeSecAnnualStatements(enriched,filings,mapping,observedAt),old=normalizeSecAnnualStatements(x,filings,mapping,observedAt);
 assert.equal(e.current.revisionId,old.current.revisionId);assert.equal(e.prior?.revisionId,old.prior?.revisionId);
 const h=analyzeProjectionHistory(e.projectionHistory,observedAt);assert.equal(h.status,"RESEARCH_ONLY");if(h.status!=="RESEARCH_ONLY")return;
 assert.equal(h.periods.length,3);assert.equal(h.periods[0].revenueGrowthBps,2500);assert.equal(h.periods[1].revenueGrowthBps,2500);assert.equal(h.periods[2].revenueGrowthBps,null);
 assert.equal(h.periods[0].reportedEffectiveTaxBps,2000);assert.equal(h.periods[0].reportedDaToRevenueBps,500);assert.equal(h.periods[0].capexToRevenueBps,1000);
 assert.equal(h.periods[1].reportedEffectiveTaxBps,null);assert.equal(h.forecastAssumptions,null);
 assert.equal(analyzeProjectionHistory(e.projectionHistory,"2026-12-03T20:00:00.000Z").status,"UNAVAILABLE");
 assert.equal(analyzeProjectionHistory({...e.projectionHistory,periods:[e.projectionHistory.periods[0],e.projectionHistory.periods[2]]},observedAt).status,"UNAVAILABLE");
});


test("note depreciation and intangible amortization stay separate, and conditional DCF never certifies equity",async()=>{
 const {evaluateHistoricalDcfSensitivity}=await import("../intelligence/historicalDcfSensitivity");
 const {analyzeProjectionHistory}=await import("../intelligence/projectionHistory");
 const periods=[["2025-01-01","2025-12-31",1000],["2024-01-01","2024-12-31",900],["2023-01-01","2023-12-31",800]] as const;
 const series=(fn:(r:number)=>number)=>unit(...periods.map(([start,end,r])=>fact(fn(r),start,end)));
 const x=company(),g=x.facts["us-gaap"];
 const e=normalizeSecAnnualStatements({...x,facts:{"us-gaap":{...g,
 RevenueFromContractWithCustomerExcludingAssessedTax:series(r=>r),OperatingIncomeLoss:series(r=>r/5),
 IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest:series(r=>r/5),IncomeTaxExpenseBenefit:series(r=>r/25),
 Depreciation:series(r=>r/20),AmortizationOfIntangibleAssets:series(r=>r/100),PaymentsToAcquirePropertyPlantAndEquipment:series(r=>r/10),
 NetCashProvidedByUsedInOperatingActivities:series(r=>r/4)}}},filings,mapping,observedAt);
 const h=analyzeProjectionHistory(e.projectionHistory,observedAt);assert.equal(h.status,"RESEARCH_ONLY");if(h.status!=="RESEARCH_ONLY")return;
 assert.equal(h.periods[0].reportedDaToRevenueBps,null);assert.equal(h.periods[0].noteDepreciationToRevenueBps,500);assert.equal(h.periods[0].noteIntangibleAmortizationToRevenueBps,100);
 const r=evaluateHistoricalDcfSensitivity(e.current,e.projectionHistory,observedAt);assert.equal(r.status,"CONDITIONAL_RESEARCH_ONLY");if(r.status!=="CONDITIONAL_RESEARCH_ONLY")return;
 assert.equal(r.valuationReady,false);assert.equal(r.valuePerShare,null);assert.equal(r.marginOfSafety,null);assert.equal(r.cases[1].discountRateBps,1000);assert.equal(r.cases[1].daBps,600);
 assert.equal(evaluateHistoricalDcfSensitivity(e.current,{...e.projectionHistory,periods:e.projectionHistory.periods.map(p=>({...p,noteIntangibleAmortization:null}))},observedAt).status,"UNAVAILABLE");
 assert.equal(evaluateHistoricalDcfSensitivity(e.current,{...e.projectionHistory,accession:"0000320193-26-000999"},observedAt).status,"UNAVAILABLE");
});

test("productive asset outflow remains distinct from PP&E FCF and conflicting standard facts are visible",async()=>{
 const {calculateReportedProductiveAssetCashFlow}=await import("../intelligence/fundamentalAnalysis");
 const x=company(),g=x.facts["us-gaap"];
 const enriched={...x,facts:{"us-gaap":{...g,PaymentsToAcquireProductiveAssets:unit(fact(150,"2025-01-01")),PaymentsToAcquireIntangibleAssets:unit(fact(20,"2025-01-01"))}}};
 const e=normalizeSecIssuerAnnualResearch(enriched,filings,mapping.cik,observedAt),original=normalizeSecIssuerAnnualResearch(x,filings,mapping.cik,observedAt);
 assert.deepEqual(e.revisionIds,original.revisionIds);
 const ctx={cik:mapping.cik,accession:accn,asOf:observedAt};
 assert.equal(calculateAnnualMetrics(e.current,e.prior).freeCashFlow.value,"200.000000");
 const m=calculateReportedProductiveAssetCashFlow(e.current,e.cashFlowFactEvidence,ctx);
 assert.equal(m.status,"RESEARCH_ONLY");assert.equal(m.operatingCashFlowAfterProductiveAssetPurchases.value,"150.000000");assert.equal(m.canonicalFcfSubstitution,false);
 const {PaymentsToAcquirePropertyPlantAndEquipment:_,...withoutPpe}=enriched.facts["us-gaap"];void _;
 const alt=normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":withoutPpe}},filings,mapping.cik,observedAt);
 assert.equal(calculateAnnualMetrics(alt.current,alt.prior).freeCashFlow.value,null);
 assert.equal(calculateReportedProductiveAssetCashFlow(alt.current,alt.cashFlowFactEvidence,ctx).operatingCashFlowAfterProductiveAssetPurchases.value,"150.000000");
 const bad=normalizeSecIssuerAnnualResearch({...enriched,facts:{"us-gaap":{...enriched.facts["us-gaap"],PaymentsToAcquireProductiveAssets:unit(fact(150,"2025-01-01"),fact(151,"2025-01-01")),OperatingIncomeLoss:unit(fact(200,"2025-01-01"),fact(201,"2025-01-01"))}}},filings,mapping.cik,observedAt);
 assert.equal(bad.cashFlowFactEvidence.facts.find(f=>f.tag==="OperatingIncomeLoss")?.status,"CONFLICT");
 assert.equal(calculateReportedProductiveAssetCashFlow(bad.current,bad.cashFlowFactEvidence,ctx).status,"UNAVAILABLE");
 assert.equal(calculateReportedProductiveAssetCashFlow(e.current,e.cashFlowFactEvidence,{...ctx,accession:"0000320193-26-000999"}).status,"UNAVAILABLE");
 const canonical=normalizeSecAnnualStatements(enriched,filings,mapping,observedAt);
 assert.deepEqual(canonical.cashFlowFactEvidence,e.cashFlowFactEvidence);
});

test("issuer industry is evidence-bound and finance requires a specialized model",async()=>{
 const {assessIndustryMetricApplicability}=await import("../intelligence/industryMetricApplicability");
 const e=normalizeSecIssuerAnnualResearch(company(),{...filings,sic:"6022",sicDescription:"State Commercial Banks"},mapping.cik,observedAt);
 const ctx={cik:mapping.cik,asOf:observedAt};
 const r=assessIndustryMetricApplicability(e.industry,ctx);assert.equal(r.dcfApplicability,"SPECIALIZED_MODEL_REQUIRED");assert.equal(r.peerRanking,null);
 assert.equal(assessIndustryMetricApplicability(e.industry,{...ctx,cik:"0000789019"}).status,"UNAVAILABLE");
 const ordinary=normalizeSecIssuerAnnualResearch(company(),{...filings,sic:"3571",sicDescription:"Electronic Computers"},mapping.cik,observedAt);
 assert.equal(assessIndustryMetricApplicability(ordinary.industry,ctx).dcfApplicability,"REVIEW_REQUIRED");
 const missing=normalizeSecIssuerAnnualResearch(company(),filings,mapping.cik,observedAt);
 assert.equal(assessIndustryMetricApplicability(missing.industry,ctx).status,"UNAVAILABLE");
 assert.deepEqual(e.revisionIds,ordinary.revisionIds);
});

test("reconcile exact original facts only, distinguish broader revenues and machinery purchases",async()=>{
 const {reconcileOriginalAnnualResearch}=await import("../intelligence/originalAnnualReconciliation");
 const x=company(),g=x.facts["us-gaap"];
 const {OperatingIncomeLoss:_,PaymentsToAcquirePropertyPlantAndEquipment:__,...rest}=g;void _;void __;
 const e=normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":rest}},filings,mapping.cik,observedAt);
 const reported=(tag:string,value:string)=>({namespace:"http://fasb.org/us-gaap/2025",tag,scope:"STANDARD_FACT",status:"REPORTED",value});
 const raw={cik:mapping.cik,accession:accn,acceptedAt:e.filingAcceptedAt,sourceUri:"https://www.sec.gov/Archives/edgar/data/320193/"+accn.replaceAll("-","")+"/fixture_htm.xml",contentHash:"a".repeat(64),observedAt,authority:"NONE",canonicalPromotion:false,periodStart:e.current.periodStart,periodEnd:e.current.periodEnd,rows:[reported("NetCashProvidedByUsedInOperatingActivities","300"),reported("OperatingIncomeLoss","200"),reported("RevenueFromContractWithCustomerExcludingAssessedTax","1000"),reported("RevenueFromContractWithCustomerIncludingAssessedTax","1200"),reported("PaymentsToAcquireMachineryAndEquipment","150")]};
 const {assessAnnualResearch}=await import("../intelligence/annualResearchAssessment");
 const options={asOf:observedAt,clock:()=>new Date(observedAt),originalAnnualReader:async()=>raw};
 const review=await assessAnnualResearch(e,options);
 assert.equal(review.assessment.review,"RECONCILED");
 assert.equal(review.apiMetrics.operatingMargin.value,null);
 assert.equal(review.metrics?.operatingMargin.value,"0.200000");
 assert.deepEqual(review.assessment.recovered,["operatingMargin"]);
 assert.equal(review.metrics?.freeCashFlow.value,null);
 assert.equal(review.assessment.revisionId,(await assessAnnualResearch(e,options)).assessment.revisionId);
 const contradiction=await assessAnnualResearch(e,{...options,originalAnnualReader:async()=>({...raw,
   rows:raw.rows.map(f=>f.tag==="NetCashProvidedByUsedInOperatingActivities"?{...f,value:"301"}:f)})});
 assert.equal(contradiction.status,"RESEARCH_EVIDENCE_CONFLICT");
 assert.equal(contradiction.metrics,null);
 const expired=await assessAnnualResearch(e,{...options,clock:()=>new Date(Date.parse(observedAt)+300001)});
 assert.equal(expired.assessment.review,"OUTSIDE_RESEARCH_WINDOW");
 assert.equal(expired.metrics?.operatingMargin.value,null);
 const unavailable=await assessAnnualResearch(e,{...options,originalAnnualReader:async()=>{throw Error("DO_NOT_LOG");}});
 assert.equal(unavailable.assessment.review,"DOCUMENT_UNAVAILABLE");
 assert.deepEqual(unavailable.metrics,review.apiMetrics);
 assert.equal(JSON.stringify(unavailable).includes("DO_NOT_LOG"),false);
 const r=reconcileOriginalAnnualResearch(e,raw,observedAt);
 assert.equal(r.status,"RESEARCH_ONLY");if(r.status!=="RESEARCH_ONLY")return;
 assert.deepEqual(r.recoveredFields,["operatingIncome"]);assert.equal(r.metrics.operatingMargin.value,"0.200000");assert.equal(r.metrics.freeCashFlow.value,null);
 assert.equal(r.alternativeMetrics.operatingIncomeOverRevenueIncludingAssessedTax,"0.166667");assert.equal(r.alternativeMetrics.operatingCashFlowAfterMachineryAndEquipmentPurchases,"150");assert.equal(e.current.operatingIncome,null);
 assert.equal(reconcileOriginalAnnualResearch(e,{...raw,rows:raw.rows.map(f=>f.tag==="NetCashProvidedByUsedInOperatingActivities"?{...f,value:"301"}:f)},observedAt).status,"UNAVAILABLE");
 assert.equal(reconcileOriginalAnnualResearch(e,{...raw,cik:"0000789019"},observedAt).status,"UNAVAILABLE");
 assert.equal(reconcileOriginalAnnualResearch(e,{...raw,observedAt:"2026-12-05T00:00:00.000Z"},observedAt).status,"UNAVAILABLE");
});

test("annual capital reports debt aggregates and ROCE without certifying ROIC or summing overlapping financing claims",async()=>{
 const {analyzeReportedAnnualCapital}=await import("../intelligence/reportedAnnualCapitalAnalysis");
 const x=company(),g=x.facts["us-gaap"];
 const enriched={...x,facts:{"us-gaap":{...g,
  Assets:unit(fact(1000,undefined),fact(800,undefined,"2024-12-31")),
  LiabilitiesCurrent:unit(fact(200,undefined),fact(200,undefined,"2024-12-31")),
  Liabilities:unit(fact(600,undefined),fact(500,undefined,"2024-12-31")),
  StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest:unit(fact(400,undefined),fact(300,undefined,"2024-12-31")),
  DebtLongtermAndShorttermCombinedAmount:unit(fact(500,undefined)),
  LongTermDebtCurrent:unit(fact(100,undefined)),LongTermDebtNoncurrent:unit(fact(300,undefined)),
  FinanceLeaseLiabilityCurrent:unit(fact(10,undefined)),FinanceLeaseLiabilityNoncurrent:unit(fact(20,undefined))
 }}};
 const sub={...filings,sic:"3571",sicDescription:"Electronic Computers"};
 const e=normalizeSecIssuerAnnualResearch(enriched,sub,mapping.cik,observedAt),ctx={cik:mapping.cik,accession:accn,asOf:observedAt};
 const r=analyzeReportedAnnualCapital(e.current,e.annualCapitalResearch,e.industry,ctx);
 assert.equal(r.status,"RESEARCH_ONLY");if(r.status!=="RESEARCH_ONLY")return;
 assert.equal(r.metrics.returnOnCapitalEmployed,"0.285714");
 assert.equal(r.metrics.reportedLongAndShortTermDebt,"500");assert.equal(r.metrics.reportedLongAndShortTermDebtLessCash,"200");assert.equal(r.metrics.reportedLongTermDebt,"400");assert.equal(r.metrics.reportedFinanceLeaseSubtotal,"30");
 assert.equal(r.reviewedRoic,null);assert.equal(r.comprehensiveDebt,null);
 const bank=normalizeSecIssuerAnnualResearch(enriched,{...sub,sic:"6022"},mapping.cik,observedAt);
 assert.equal(analyzeReportedAnnualCapital(bank.current,bank.annualCapitalResearch,bank.industry,ctx).metrics?.returnOnCapitalEmployed,null);
 assert.equal(analyzeReportedAnnualCapital(e.current,{...e.annualCapitalResearch,revisionId:"sha256:"+"f".repeat(64)},e.industry,ctx).status,"UNAVAILABLE");
 const conflict=normalizeSecIssuerAnnualResearch({...enriched,facts:{"us-gaap":{...enriched.facts["us-gaap"],DebtLongtermAndShorttermCombinedAmount:unit(fact(300,undefined))}}},sub,mapping.cik,observedAt);
 assert.equal(analyzeReportedAnnualCapital(conflict.current,conflict.annualCapitalResearch,conflict.industry,ctx).metrics?.reportedLongAndShortTermDebt,null);
 assert.deepEqual(normalizeSecAnnualStatements(enriched,sub,mapping,observedAt).annualCapitalResearch,e.annualCapitalResearch);
});


test("SIC routes reported facts without confusing missing data, zero, conflict or different periods",async()=>{
 const {assessSectorResearch}=await import("../intelligence/sectorResearch");
 const raw=company();
 const make=(sic:string,rd=unit(fact(80,"2025-01-01")))=>{
  const facts={...raw.facts["us-gaap"],Assets:unit(fact(2000,undefined)),
    ResearchAndDevelopmentExpense:rd,
    OperatingLeaseCost:unit(fact(20,"2025-01-01"),fact(400,"2025-10-01")),
    InterestExpense:unit(fact(0,"2025-01-01")),
    NetCashProvidedByUsedInOperatingActivities:unit(fact(-72,"2025-01-01"))};
  return normalizeSecIssuerAnnualResearch({...raw,facts:{"us-gaap":facts}},
    {...filings,sic,sicDescription:"Fixture"},mapping.cik,observedAt);
 };
 const pharma=make("2834");
 const r=assessSectorResearch(pharma,observedAt);
 assert.equal(r.status,"RESEARCH_ONLY");if(r.status!=="RESEARCH_ONLY")return;
 assert.equal(r.sector,"PHARMACEUTICALS");
 assert.deepEqual(r.measures.map(m=>m.value),["0.040000","0.150000","72.000000","0.080000"]);
 assert.equal(assessSectorResearch(pharma,"2026-12-03T19:00:00.000Z").status,"UNAVAILABLE");
 const transport=assessSectorResearch(make("4512"),observedAt);
 assert.equal(transport.status,"RESEARCH_ONLY");if(transport.status!=="RESEARCH_ONLY")return;
 assert.equal(transport.measures[0].value,"0.020000");
 assert.equal(transport.measures[2].reason,"NONPOSITIVE_DENOMINATOR");
 const finance=assessSectorResearch(make("6022"),observedAt);
 assert.equal(finance.status,"RESEARCH_ONLY");if(finance.status!=="RESEARCH_ONLY")return;
 assert.equal(finance.modelReview,"SPECIALIZED_MODEL_REQUIRED");
 assert.equal(finance.valuation,null);assert.equal(finance.peerRanking,null);
 assert.deepEqual(finance.measures.map(m=>m.key),["returnOnParentEquity","returnOnAssets","parentEquityToAssets"]);
 for(const invalid of [unit(fact(-1,"2025-01-01")),unit(fact(1,"2025-01-01"),fact(2,"2025-01-01")),
   unit(fact(2,"2025-01-01","2025-12-31","0000320193-25-000001"))]){
  const other=make("2834",invalid);
  assert.equal(other.sectorInputs.ResearchAndDevelopmentExpense,null);
  assert.notEqual(other.sectorRevisionId,pharma.sectorRevisionId);
  assert.deepEqual(other.revisionIds,pharma.revisionIds);
 }
 const missing=normalizeSecIssuerAnnualResearch(company(),filings,mapping.cik,observedAt);
 assert.equal(assessSectorResearch(missing,observedAt).status,"UNAVAILABLE");
});

import {buildIssuerResearchThesis} from "../intelligence/issuerResearchThesis";
test("issuer thesis preserves contradictory net income, missing leverage and evidence lineage",()=>{
 const e=normalizeSecIssuerAnnualResearch(company(),filings,mapping.cik,observedAt);
 const t=buildIssuerResearchThesis(e,observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(t.status,"RESEARCH_THESIS");
 assert.equal(t.hypothesis,"FUNDAMENTAL_CONCERNS_REQUIRE_REVIEW");
 assert.equal(t.decision,"ABSTAIN");assert.equal(t.orders,null);assert.equal(t.intrinsicValue,null);
 assert.equal(t.observations.find(x=>x.metric==="netMargin")?.evidence,"CONTRADICTS_HYPOTHESIS");
 assert.equal(t.observations.find(x=>x.metric==="revenueGrowth")?.evidence,"SUPPORTS_HYPOTHESIS");
 assert.equal(t.observations.find(x=>x.metric==="revenueGrowth")?.sourceRevisions.length,2);
 assert.ok(t.criticalFindings.some(x=>x.code==="NET_DEBT_NOT_ESTABLISHED"));
 assert.equal(t.reviewTriggers.length,4);
 assert.equal(buildIssuerResearchThesis(e,observedAt,[]).status,"UNAVAILABLE");
 assert.equal(buildIssuerResearchThesis(e,"2026-12-05T00:00:00.000Z",[SEC_ANNUAL_POLICY]).status,"UNAVAILABLE");
 assert.equal(buildIssuerResearchThesis({...e,annualHistory:e.annualHistory.map((x,i)=>i===0?{...x,facts:{...x.facts,revenue:"2000"}}:x)},observedAt,[SEC_ANNUAL_POLICY]).status,"UNAVAILABLE");
});
test("profitable growth remains a research thesis, missing income and revenue stay unknown",()=>{
 const x=company(),g=x.facts["us-gaap"];
 const positive=normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":{...g,NetIncomeLoss:unit(fact(100,"2025-01-01"))}}},filings,mapping.cik,observedAt);
 const t=buildIssuerResearchThesis(positive,observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(t.status,"RESEARCH_THESIS");
 assert.equal(t.hypothesis,"PROFITABLE_GROWTH_CASH_GENERATION_REQUIRES_VALUATION");
 assert.equal(t.decision,"ABSTAIN");
 const missing=normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":{...g,NetIncomeLoss:unit(fact(100,"2025-01-01"),fact(101,"2025-01-01"))}}},filings,mapping.cik,observedAt);
 const m=buildIssuerResearchThesis(missing,observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(m.status,"RESEARCH_THESIS");assert.equal(m.hypothesis,"INSUFFICIENT_FUNDAMENTAL_EVIDENCE");
 assert.equal(m.observations.find(o=>o.metric==="netMargin")?.value,null);
});

import {prioritizeIssuerResearch} from "../intelligence/issuerResearchQueue";
test("prioritize real-fact research work without investment ranking, reject tampered or cross-issuer thesis",()=>{
 const e=normalizeSecIssuerAnnualResearch(company(),filings,mapping.cik,observedAt);
 const t=buildIssuerResearchThesis(e,observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(t.status,"RESEARCH_THESIS");
 const row={ticker:"AAA",cik:e.cik,financials:{observedAt,revisionIds:e.revisionIds,thesis:t}};
 const source={secHash:"a".repeat(64),nasdaqHash:"b".repeat(64)};
 const missing={ticker:"BBB",cik:"0000000001",financials:null};
 const q=prioritizeIssuerResearch([missing,row],observedAt,source);
 assert.equal(q.status,"RESEARCH_QUEUE");
 assert.equal(q.queue[0].stage,"CRITICAL_REVIEW");assert.equal(q.queue[1].stage,"EVIDENCE_COLLECTION");assert.equal(q.investmentRanking,null);
 assert.equal(q.eligibleCount,0);assert.ok(q.queue.every(x=>x.decision==="ABSTAIN"));
 const stale=prioritizeIssuerResearch([row],"2026-12-04T20:06:00.000Z",source);
 assert.equal(stale.status,"RESEARCH_QUEUE");assert.equal(stale.queue[0].stage,"EVIDENCE_COLLECTION");
 const wrong=prioritizeIssuerResearch([{...row,cik:"0000000002"}],observedAt,source);
 assert.equal(wrong.status,"RESEARCH_QUEUE");assert.equal(wrong.queue[0].reason,"THESIS_LINEAGE_OR_FRESHNESS_INVALID");
 const tampered=prioritizeIssuerResearch([{...row,financials:{...row.financials,thesis:{...t,criticalFindings:[]}}}],observedAt,source);
 assert.equal(tampered.status,"RESEARCH_QUEUE");assert.equal(tampered.queue[0].stage,"EVIDENCE_COLLECTION");
 assert.equal(prioritizeIssuerResearch([row,row],observedAt,source).status,"UNAVAILABLE");
});
