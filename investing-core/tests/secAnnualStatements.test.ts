import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import type {SecIssuerCapitalInventory} from "../../market-data-core/secCapitalFacts";
import {reconcileReportedCapital} from "../intelligence/capitalReconciliation";
import {deriveHistoricalAssumptionAnchors} from "../intelligence/historicalAssumptionAnchors";
import {parseSecIssuerCatalog} from "../../market-data-core/secIssuerCatalog";
import {parseNasdaqDirectory} from "../../market-data-core/nasdaqResearchUniverse";
import {researchNasdaqIssuerBatch} from "../intelligence/issuerResearch";
import { normalizeSecAnnualStatements,readSecAnnualStatements,normalizeSecIssuerAnnualResearch,SEC_ANNUAL_POLICY } from "../../market-data-core/secAnnualStatements";
import { analyzeAnnualFundamentals, calculateAnnualMetrics } from "../intelligence/fundamentalAnalysis";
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
  const quarterlyFacts={...x,facts:{...x.facts,
    "us-gaap":{...g,LongTermDebtCurrent:unit(q(200),q(201)),LongTermDebtNoncurrent:unit(q(800)),
      WeightedAverageNumberOfDilutedSharesOutstanding:{units:{shares:[q(120,"2026-09-30","2026-07-01")]}}},
    dei:{EntityCommonStockSharesOutstanding:{units:{shares:[q(100,"2026-10-25")]}}}
  } };
  const quarterlyFilings={...filings,filings:{recent}};
  const evidence=normalizeSecAnnualStatements(quarterlyFacts,quarterlyFilings,mapping,observedAt);
  const research=normalizeSecIssuerAnnualResearch(quarterlyFacts,quarterlyFilings,mapping.cik,observedAt);
  assert.ok(research.capital);
  assert.equal("issuerId" in research.capital,false);
  assert.equal(research.capital.bridgeAuthority,"NONE");
  assert.equal(research.capital.revisionId,evidence.capital?.revisionId);
  assert.deepEqual(research.capital.facts,evidence.capital?.facts);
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
 assert.equal("issuerId" in r.current,false);assert.equal(r.accession,accn);assert.equal(r.capital,null);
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

test("capital reconciliation preserves dated accounting subtotals without inventing total debt or fully diluted shares",()=>{
 const date="2026-09-30";
 const fact=(tag:string,value:string|null,status:"AVAILABLE"|"MISSING"|"CONFLICT"="AVAILABLE")=>({taxonomy:"us-gaap",tag,unit:"USD",kind:"BALANCE",start:null,end:date,value,status});
 const inventory:SecIssuerCapitalInventory={status:"PARTIAL",cik:mapping.cik,accession:accn,form:"10-Q",reportDate:date,filingAcceptedAt:"2026-11-01T10:00:00.000Z",observedAt,revisionId:"test",sourceDocumentUri:"https://www.sec.gov",bridgeAuthority:"NONE",missingReview:["DEBT_COMPONENT_OVERLAP"],facts:[
  fact("LongTermDebtCurrent","100"),fact("LongTermDebtNoncurrent","800"),
  fact("FinanceLeaseLiabilityCurrent","10"),fact("FinanceLeaseLiabilityNoncurrent","20"),
  fact("LongTermDebtAndFinanceLeaseObligationsCurrent","110"),fact("LongTermDebtAndFinanceLeaseObligationsNoncurrent","820"),
  fact("CashAndCashEquivalentsAtCarryingValue","350"),fact("OperatingLeaseLiabilityCurrent","40"),
  {...fact("EntityCommonStockSharesOutstanding","100"),taxonomy:"dei",unit:"shares",kind:"COVER",end:"2026-10-25"},
  {...fact("WeightedAverageNumberOfDilutedSharesOutstanding","120"),unit:"shares",kind:"DURATION",start:"2026-07-01"}
 ]};
 const result=reconcileReportedCapital(inventory);
 assert.equal(result.reportedLongTermDebt.value,"900");assert.equal(result.reportedFinanceLeases.value,"30");
 assert.equal(result.reportedDebtAndFinanceLeases.value,"930");assert.equal(result.debtComponentConsistency,"ARITHMETIC_MATCH");
 assert.equal(result.reportedOperatingLeases.status,"MISSING");assert.equal(result.reportedOperatingLeases.value,null);
 assert.equal(result.reportedCoverShares.value,"100");assert.equal(result.reportedWeightedAverageDilutedShares.value,"120");
 assert.equal(result.totalDebt,null);assert.equal(result.netDebt,null);assert.equal(result.fullyDilutedPointInTimeShares,null);assert.equal(result.equityBridge,null);
 const changed={...inventory,facts:inventory.facts.map(f=>f.tag==="LongTermDebtAndFinanceLeaseObligationsCurrent"?{...f,value:"111"}:f)};
 assert.equal(reconcileReportedCapital(changed).debtComponentConsistency,"ARITHMETIC_MISMATCH");
 const conflict={...inventory,facts:[...inventory.facts,fact("LongTermDebtCurrent","101")]};
 assert.equal(reconcileReportedCapital(conflict).reportedLongTermDebt.status,"CONFLICT");
 const stale={...inventory,facts:inventory.facts.map(f=>f.tag==="LongTermDebtCurrent"?{...f,end:"2026-06-30"}:f)};
 assert.equal(reconcileReportedCapital(stale).reportedLongTermDebt.status,"CONFLICT");
});

test("same accession comparatives provide historical anchors, never forecast defaults",()=>{
 const x=company(),g=x.facts["us-gaap"];
 g.RevenueFromContractWithCustomerExcludingAssessedTax=unit(fact(1000,"2025-01-01"),fact(800,"2024-01-01","2024-12-31"),fact(500,"2023-01-01","2023-12-31"));
 g.OperatingIncomeLoss=unit(fact(200,"2025-01-01"),fact(80,"2024-01-01","2024-12-31"),fact(50,"2023-01-01","2023-12-31"));
 const e=normalizeSecIssuerAnnualResearch(x,filings,mapping.cik,observedAt);
 assert.equal(e.annualHistory.length,3);assert.equal(e.revisionIds.length,2);
 const a=deriveHistoricalAssumptionAnchors(e,observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(a.status,"PARTIAL");if(a.status!=="PARTIAL")return;
 assert.equal(a.revenueGrowth?.sampleSize,2);assert.equal(a.revenueGrowth?.minBps,"2500");
 assert.equal(a.revenueGrowth?.maxBps,"6000");assert.equal(a.revenueGrowth?.meanBps,"4250");
 assert.equal(a.operatingMargin?.minBps,"1000");assert.equal(a.operatingMargin?.maxBps,"2000");
 assert.equal(a.waccBps,null);assert.equal(a.forecastAssumptions,null);assert.equal(a.sectorCalibration,null);
 assert.equal(deriveHistoricalAssumptionAnchors(e,observedAt,[]).status,"UNAVAILABLE");
 assert.equal(deriveHistoricalAssumptionAnchors(e,"2026-12-04T20:06:00.000Z",[SEC_ANNUAL_POLICY]).status,"UNAVAILABLE");
 const tampered={...e,annualHistory:e.annualHistory.map((h,i)=>i===1?{...h,facts:{...h.facts,revenue:"1"}}:h)};
 assert.equal(deriveHistoricalAssumptionAnchors(tampered,observedAt,[SEC_ANNUAL_POLICY]).status,"UNAVAILABLE");
 const gap={...e,annualHistory:[e.annualHistory[0],e.annualHistory[2]]};
 assert.equal(deriveHistoricalAssumptionAnchors(gap,observedAt,[SEC_ANNUAL_POLICY]).status,"UNAVAILABLE");
});

test("SEC dividend and split disclosures retain accounting periods and do not infer ex-dates or coverage",()=>{
 const x=company(),g={...x.facts["us-gaap"],
 CommonStockDividendsPerShareDeclared:{units:{"USD/shares":[fact(1.25,"2025-01-01"),fact(1.1,"2024-01-01","2024-12-31")]}},
 PaymentsOfDividends:unit(fact(100,"2025-01-01")),
 PaymentsOfDividendsCommonStock:unit(fact(100,"2025-01-01"),fact(101,"2025-01-01")),
 StockholdersEquityNoteStockSplitConversionRatio1:{units:{pure:[fact(4,undefined,"2025-06-01")]}}};
 const r=normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":g}},filings,mapping.cik,observedAt).distributions;
 assert.equal(r.status,"PARTIAL");assert.equal(r.authority,"NONE");
 const find=(tag:string)=>r.facts.find(f=>f.tag===tag&&f.periodEnd==="2025-12-31");
 assert.equal(find("CommonStockDividendsPerShareDeclared")?.value,"1.25");
 assert.equal(find("PaymentsOfDividends")?.value,"100");
 assert.equal(find("PaymentsOfDividendsCommonStock")?.status,"CONFLICT");
 assert.equal(r.facts.find(f=>f.meaning==="REPORTED_SPLIT_RATIO")?.value,"4");
 assert.equal(r.events,null);assert.equal(r.coverage,null);assert.equal(r.totalReturnAuthority,"NONE");
 const absent=normalizeSecIssuerAnnualResearch(company(),filings,mapping.cik,observedAt).distributions;
 assert.equal(absent.status,"UNAVAILABLE");assert.equal(absent.events,null);
});

test("operating valuation anchors use exact same-filing tax and investment facts with no forecast substitution",()=>{
 const x=company(),g={...x.facts["us-gaap"],
 IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest:unit(fact(160,"2025-01-01"),fact(999,"2025-01-01","2025-12-31","0000320193-25-000001")),
 IncomeTaxExpenseBenefit:unit(fact(32,"2025-01-01")),
 DepreciationDepletionAndAmortization:unit(fact(60,"2025-01-01"))};
 const e=normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":g}},filings,mapping.cik,observedAt);
 const a=deriveHistoricalAssumptionAnchors(e,observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(a.status,"PARTIAL");if(a.status!=="PARTIAL")return;
 assert.equal(a.operatingInputs.reportedIncomeTaxExpenseToPretaxIncome?.meanBps,"2000");
 assert.equal(a.operatingInputs.reportedPpeCapexToRevenue?.meanBps,"1000");
 assert.equal(a.operatingInputs.reportedDepreciationDepletionAmortizationToRevenue?.meanBps,"600");
 assert.equal(a.operatingInputs.reportedPpeCapexLessDdaToRevenue?.meanBps,"400");
 assert.equal(a.effectiveOperatingTaxBps,null);assert.equal(a.netReinvestmentBpsOfRevenue,null);
 assert.equal(a.operatingInputs.operatingWorkingCapitalChange,null);
 const tampered={...e,operatingHistory:e.operatingHistory.map((h,i)=>i===0?{...h,facts:{...h.facts,incomeTaxExpense:{status:"AVAILABLE",value:"1"}}}:h)};
 assert.equal(deriveHistoricalAssumptionAnchors(tampered,observedAt,[SEC_ANNUAL_POLICY]).status,"UNAVAILABLE");
 const conflict=normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":{...g,IncomeTaxExpenseBenefit:unit(fact(32,"2025-01-01"),fact(33,"2025-01-01")),DepreciationDepletionAndAmortization:unit(fact(-60,"2025-01-01"))}}},filings,mapping.cik,observedAt);
 assert.equal(conflict.operatingHistory[0].facts.incomeTaxExpense.status,"CONFLICT");
 const c=deriveHistoricalAssumptionAnchors(conflict,observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(c.status,"PARTIAL");if(c.status!=="PARTIAL")return;
 assert.equal(c.operatingInputs.reportedIncomeTaxExpenseToPretaxIncome,null);assert.equal(c.operatingInputs.reportedPpeCapexLessDdaToRevenue,null);
 const loss=normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":{...g,IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest:unit(fact(-160,"2025-01-01"))}}},filings,mapping.cik,observedAt);
 const l=deriveHistoricalAssumptionAnchors(loss,observedAt,[SEC_ANNUAL_POLICY]);assert.equal(l.status,"PARTIAL");if(l.status==="PARTIAL")assert.equal(l.operatingInputs.reportedIncomeTaxExpenseToPretaxIncome,null);
});

test("trade working capital uses only dated same-accession balances, preserves negative deltas and never fills missing components",()=>{
 const x=company(),g={...x.facts["us-gaap"],
 AccountsReceivableNetCurrent:unit(fact(150,undefined),fact(100,undefined,"2024-12-31")),
 InventoryNet:unit(fact(70,undefined),fact(60,undefined,"2024-12-31")),
 AccountsPayableCurrent:unit(fact(120,undefined),fact(40,undefined,"2024-12-31")),
 DepreciationDepletionAndAmortization:unit(fact(60,"2025-01-01"))};
 const build=(gaap:Record<string,unknown>)=>normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":gaap}},filings,mapping.cik,observedAt);
 const e=build(g),a=deriveHistoricalAssumptionAnchors(e,observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(a.status,"PARTIAL");if(a.status!=="PARTIAL")return;
 const w=a.operatingInputs.reportedTradeComponents;
 assert.equal(w.periods[0].reportedTradeComponentsBalance,"100.000000");
 assert.equal(w.periods[1].reportedTradeComponentsBalance,"120.000000");
 assert.equal(w.periods[0].changeFromPrior,"-20.000000");
 assert.equal(w.periods[0].partialReinvestment,"20.000000");
 assert.equal(w.changeToRevenue?.meanBps,"-200");assert.equal(w.ppeCapexLessDdaPlusTradeChangeToRevenue?.meanBps,"200");
 assert.equal(a.operatingInputs.operatingWorkingCapitalChange,null);assert.equal(a.netReinvestmentBpsOfRevenue,null);
 const missing=deriveHistoricalAssumptionAnchors(build({...g,InventoryNet:unit(fact(70,undefined))}),observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(missing.status,"PARTIAL");if(missing.status==="PARTIAL"){assert.equal(missing.operatingInputs.reportedTradeComponents.changeToRevenue,null);assert.equal(missing.operatingInputs.reportedTradeComponents.ppeCapexLessDdaPlusTradeChangeToRevenue,null);}
 const conflict=deriveHistoricalAssumptionAnchors(build({...g,AccountsPayableCurrent:unit(fact(120,undefined),fact(121,undefined),fact(40,undefined,"2024-12-31"))}),observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(conflict.status,"PARTIAL");if(conflict.status==="PARTIAL")assert.equal(conflict.operatingInputs.reportedTradeComponents.periods[0].reportedTradeComponentsBalance,null);
});

import {describeReportedDebtFinancing} from "../intelligence/reportedDebtFinancing";
test("reported financing burden preserves separate interest tags and dated debt subtotals",()=>{
 const x=company(),g={...x.facts["us-gaap"],InterestExpense:unit(fact(45,"2025-01-01")),InterestAndDebtExpense:unit(fact(50,"2025-01-01")),
 InterestPaidNet:unit(fact(40,"2025-01-01")),LongTermDebtCurrent:unit(fact(100,undefined),fact(100,undefined,"2024-12-31")),
 LongTermDebtNoncurrent:unit(fact(900,undefined),fact(700,undefined,"2024-12-31")),LongTermDebtFairValue:unit(fact(950,undefined))};
 const build=(gaap:Record<string,unknown>)=>normalizeSecIssuerAnnualResearch({...x,facts:{"us-gaap":gaap}},filings,mapping.cik,observedAt);
 const e=build(g),r=describeReportedDebtFinancing(e.debtFinancing,observedAt,[SEC_ANNUAL_POLICY]);
 assert.equal(r.status,"PARTIAL");if(r.status!=="PARTIAL")return;
 assert.equal(r.periods[0].reportedLongTermDebtSubtotal,"1000");
 assert.equal(r.periods[0].interestExpenseToAverageReportedLongTermDebtBps,"500");
 assert.equal(r.periods[0].interestAndDebtExpenseToAverageReportedLongTermDebtBps,"556");
 assert.equal(r.periods[0].reported.interestPaid.value,"40");
 assert.equal(r.periods[0].reported.longTermDebtFairValue.value,"950");
 assert.equal(r.marginalDebtCostBps,null);assert.equal(r.marketValueCapitalWeights,null);
 const tampered={...e.debtFinancing,periods:e.debtFinancing.periods.map((p,i)=>i===0?{...p,facts:{...p.facts,interestExpense:{status:"AVAILABLE",value:"1"}}}:p)};
 assert.equal(describeReportedDebtFinancing(tampered,observedAt,[SEC_ANNUAL_POLICY]).status,"UNAVAILABLE");
 assert.equal(describeReportedDebtFinancing(e.debtFinancing,observedAt,[]).status,"UNAVAILABLE");
 const m=describeReportedDebtFinancing(build({...g,LongTermDebtCurrent:unit(fact(100,undefined))}).debtFinancing,observedAt,[SEC_ANNUAL_POLICY]);
 if(m.status==="PARTIAL")assert.equal(m.periods[0].interestExpenseToAverageReportedLongTermDebtBps,null);else assert.fail("expected partial");
 const c=describeReportedDebtFinancing(build({...g,InterestExpense:unit(fact(45,"2025-01-01"),fact(46,"2025-01-01"))}).debtFinancing,observedAt,[SEC_ANNUAL_POLICY]);
 if(c.status==="PARTIAL"){assert.equal(c.periods[0].reported.interestExpense.status,"CONFLICT");assert.equal(c.periods[0].interestExpenseToAverageReportedLongTermDebtBps,null);}else assert.fail("expected partial");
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
