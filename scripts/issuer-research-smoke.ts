import assert from "node:assert/strict";
import {readSecIssuerCatalog} from "../market-data-core/secIssuerCatalog";
import {readNasdaqDirectory} from "../market-data-core/nasdaqResearchUniverse";
import {SEC_ANNUAL_POLICY} from "../market-data-core/secAnnualStatements";
import {OPENFIGI_POLICY} from "../market-data-core/openFigiEvidence";
import {researchNasdaqIssuerBatch} from "../investing-core/intelligence/issuerResearch";
async function main(){
 const userAgent="SYNTRAKE Registry Research security@syntrake.com";
 const sec=await readSecIssuerCatalog({userAgent});
 const directory=await readNasdaqDirectory();
 const r=await researchNasdaqIssuerBatch(sec,directory,{asOf:new Date().toISOString(),tickers:["AAPL","MSFT"],approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY],userAgent});
 assert.equal(r.rows.length,2);
 for(const row of r.rows){
  console.log("ISSUER_RESEARCH_LIVE",JSON.stringify(row));
  assert.ok(row.financials);assert.ok(row.financials.metrics.operatingMargin.value!==null);
  assert.ok(row.financials.metrics.freeCashFlow.value!==null);
  assert.ok(row.financials.industry);assert.equal(row.financials.quality.authority,"NONE");
  const factors=row.financials.factors;
  assert.equal(factors.status,"PARTIAL");assert.ok(factors.features?.every(f=>f.value!==null));
  assert.equal(factors.authority,"NONE");
  console.log("ISSUER_FACTORS_LIVE",JSON.stringify({ticker:row.ticker,features:factors.features,authority:factors.authority}));
  const anchors=row.financials.historicalAssumptionAnchors;
  assert.equal(anchors.status,"PARTIAL");if(anchors.status!=="PARTIAL")throw Error("HISTORICAL_ANCHORS_UNAVAILABLE");
  assert.ok(anchors.annualPeriods>=2);assert.ok(anchors.revenueGrowth);assert.ok(anchors.operatingMargin);
  assert.equal(anchors.forecastAssumptions,null);assert.equal(anchors.waccBps,null);
  console.log("ISSUER_HISTORICAL_ANCHORS",JSON.stringify({ticker:row.ticker,periods:anchors.annualPeriods,revenueGrowth:anchors.revenueGrowth,operatingMargin:anchors.operatingMargin,forecastAssumptions:anchors.forecastAssumptions}));
  const distributions=row.financials.distributions;
  assert.equal(distributions.status,"PARTIAL","AAPL/MSFT annual dividend disclosures required");
  assert.ok(distributions.facts.some(f=>f.status==="AVAILABLE"&&(f.meaning==="DECLARED_PER_SHARE"||f.meaning==="REPORTED_CASH_PAID"||f.meaning==="COMMON_CASH_PAID")));
  assert.equal(distributions.events,null);assert.equal(distributions.coverage,null);assert.equal(distributions.totalReturnAuthority,"NONE");
  console.log("ISSUER_DISTRIBUTIONS_LIVE",JSON.stringify({ticker:row.ticker,accession:distributions.accession,available:distributions.facts.filter(f=>f.status==="AVAILABLE"),coverage:distributions.coverage}));
  const capital=row.financials.capital;
  assert.ok(capital,"fresh original SEC capital inventory required for this live sample");
  const reconciled=row.financials.capitalReconciliation;
  assert.ok(reconciled);assert.equal(reconciled.sourceRevisionId,capital.revisionId);
  assert.equal(reconciled.equityBridge,null);assert.equal(reconciled.fullyDilutedPointInTimeShares,null);
  assert.equal(reconciled.totalDebt,null);assert.equal(reconciled.authority,"NONE");
  console.log("ISSUER_CAPITAL_RECONCILIATION",JSON.stringify({ticker:row.ticker,reportedLongTermDebt:reconciled.reportedLongTermDebt,reportedCash:reconciled.reportedCash,reportedCoverShares:reconciled.reportedCoverShares,debtComponentConsistency:reconciled.debtComponentConsistency}));
  assert.equal(capital.cik,row.cik);assert.equal(capital.bridgeAuthority,"NONE");
  assert.equal("issuerId" in capital,false);
  assert.ok(capital.facts.some(f=>f.status==="AVAILABLE"));
  console.log("ISSUER_CAPITAL_LIVE",JSON.stringify({ticker:row.ticker,accession:capital.accession,reportDate:capital.reportDate,revisionId:capital.revisionId,available:capital.facts.filter(f=>f.status==="AVAILABLE").length,missing:capital.facts.filter(f=>f.status==="MISSING").length,conflicts:capital.facts.filter(f=>f.status==="CONFLICT").length,bridgeAuthority:capital.bridgeAuthority}));
  assert.equal(row.instrumentEligibility,"UNAVAILABLE");assert.equal(row.authority,"NONE");assert.equal(row.valuation,null);
 }
 assert.equal(r.comparison?.status,"NOT_COMPARABLE");assert.equal(r.comparison?.reason,"DIFFERENT_SEC_SIC");
 console.log("ISSUER_QUALITY_COMPARISON",JSON.stringify(r.comparison));
 console.log("ISSUER_RESEARCH_LIVE_PASS",{count:r.rows.length,eligible:0});
}
main().catch(e=>{console.error("ISSUER_RESEARCH_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
