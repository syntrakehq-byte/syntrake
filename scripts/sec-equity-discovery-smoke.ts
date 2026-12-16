import assert from "node:assert/strict";
import {readSecIssuerCatalog} from "../market-data-core/secIssuerCatalog";
import {readNasdaqDirectory} from "../market-data-core/nasdaqResearchUniverse";
import {readOtherListedDirectory,discoverFilteredCommonStockBatch} from "../market-data-core/filteredCommonStockDiscovery";
import {researchNyseIssuerBatch} from "../investing-core/intelligence/issuerResearch";
import {SEC_ANNUAL_POLICY} from "../market-data-core/secAnnualStatements";
import {OPENFIGI_POLICY} from "../market-data-core/openFigiEvidence";
async function main(){
 const userAgent="SYNTRAKE Registry Research security@syntrake.com";
 const sec=await readSecIssuerCatalog({userAgent});
 const nasdaq=await readNasdaqDirectory(),nyse=await readOtherListedDirectory();
 for(const source of [{market:"NASDAQ" as const,directory:nasdaq},{market:"NYSE" as const,directory:nyse}]){
  const r=await discoverFilteredCommonStockBatch(sec,source,{asOf:new Date().toISOString(),limit:10});
  assert.equal(r.rows.length,10);assert.ok(r.eligibleForIdentityReview>10);
  assert.ok(r.rows.every(x=>x.canonicalIdentity===null&&!x.valuationReady));
  console.log("FILTERED_UNIVERSE_LIVE",JSON.stringify({market:source.market,filtered:r.eligibleForIdentityReview,scanned:r.rows.length,supporting:r.rows.filter(x=>x.evidence.reason==="SUPPORTING_MATCH").length,rows:r.rows.map(x=>({ticker:x.candidate.ticker,cik:x.candidate.cik,reason:x.evidence.reason})),rejected:r.rejected,nextCursor:r.nextCursor}));
  if(source.market==="NYSE"){
   const tickers=r.rows.filter(x=>x.evidence.reason==="SUPPORTING_MATCH").slice(0,2).map(x=>x.candidate.ticker);
   assert.ok(tickers.length>0,"NYSE_SUPPORTING_EVIDENCE_REQUIRED");
   const research=await researchNyseIssuerBatch(sec,source.directory,{asOf:new Date().toISOString(),tickers,approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY],userAgent});
   assert.equal(research.rows.length,tickers.length);
   for(const row of research.rows){assert.equal(row.authority,"NONE");assert.equal(row.valuation,null);
    console.log("NYSE_ISSUER_RESEARCH_LIVE",JSON.stringify({ticker:row.ticker,cik:row.cik,status:row.status,periodEnd:row.financials?.periodEnd??null,metrics:row.financials?.metrics??null,annualCapitalResearch:row.financials?.annualCapitalResearch??null,industry:row.financials?.industry??null,industryApplicability:row.financials?.industryApplicability??null,cashFlowFactEvidence:row.financials?.cashFlowFactEvidence??null,productiveAssetCashFlow:row.financials?.productiveAssetCashFlow??null}));}
  }
 }
}
main().catch(e=>{console.error("SEC_UNIVERSE_DISCOVERY_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
