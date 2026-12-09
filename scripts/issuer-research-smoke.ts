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
  assert.ok(row.financials.supplementaryMetrics.grossMargin.value!==null);
  assert.ok(row.financials.supplementaryMetrics.assetTurnover.value!==null);
  assert.match(row.financials.supplementRevisionId,/^sha256:[a-f0-9]{64}$/);
  assert.ok(row.financials.capitalInventory);const capital=row.financials.capitalInventory;
  assert.equal(capital.cik,row.cik);assert.equal(capital.bridgeAuthority,"NONE");assert.equal("issuerId" in capital,false);
  assert.ok(capital.facts.some(f=>f.tag==="CashAndCashEquivalentsAtCarryingValue"&&f.status==="AVAILABLE"));
  assert.ok(capital.facts.some(f=>f.tag==="EntityCommonStockSharesOutstanding"&&f.status==="AVAILABLE"));
  assert.equal(row.financials.projectionHistory.status,"RESEARCH_ONLY");
  if(row.financials.projectionHistory.status!=="RESEARCH_ONLY")throw Error("PROJECTION_HISTORY_UNAVAILABLE");
  assert.ok(row.financials.projectionHistory.periods.length>=2);
  console.log("ISSUER_PROJECTION_HISTORY_LIVE_PASS",JSON.stringify({ticker:row.ticker,history:row.financials.projectionHistory}));
  const notes=row.financials.capitalNoteReconciliation;
  console.log("ISSUER_CAPITAL_NOTE_RECONCILIATION",JSON.stringify({ticker:row.ticker,notes}));
  if(notes.status==="RECONCILED_REPORTED_COMPONENTS"){assert.equal(notes.authority,"NONE");assert.equal(notes.completeEquityBridge,null);}
  assert.equal(row.financials.valuationReadiness.status,"BLOCKED");
  console.log("ISSUER_CAPITAL_RESEARCH_LIVE_PASS",{ticker:row.ticker,accession:capital.accession,availableFacts:capital.facts.filter(f=>f.status==="AVAILABLE").length,blockers:row.financials.valuationReadiness.blockers});
  assert.equal(row.instrumentEligibility,"UNAVAILABLE");assert.equal(row.authority,"NONE");assert.equal(row.valuation,null);
 }
 console.log("ISSUER_RESEARCH_LIVE_PASS",{count:r.rows.length,eligible:0});
}
main().catch(e=>{console.error("ISSUER_RESEARCH_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
