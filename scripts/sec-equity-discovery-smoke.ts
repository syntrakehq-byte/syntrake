import assert from "node:assert/strict";
import {readSecIssuerCatalog} from "../market-data-core/secIssuerCatalog";
import {readNasdaqDirectory} from "../market-data-core/nasdaqResearchUniverse";
import {readOtherListedDirectory,discoverFilteredCommonStockBatch} from "../market-data-core/filteredCommonStockDiscovery";
async function main(){
 const sec=await readSecIssuerCatalog({userAgent:"SYNTRAKE Registry Research security@syntrake.com"});
 const nasdaq=await readNasdaqDirectory(),nyse=await readOtherListedDirectory();
 for(const source of [{market:"NASDAQ" as const,directory:nasdaq},{market:"NYSE" as const,directory:nyse}]){
  const r=await discoverFilteredCommonStockBatch(sec,source,{asOf:new Date().toISOString(),limit:10});
  assert.equal(r.rows.length,10);assert.ok(r.eligibleForIdentityReview>10);
  assert.ok(r.rows.every(x=>x.canonicalIdentity===null&&!x.valuationReady));
  console.log("FILTERED_UNIVERSE_LIVE",JSON.stringify({market:source.market,filtered:r.eligibleForIdentityReview,scanned:r.rows.length,supporting:r.rows.filter(x=>x.evidence.reason==="SUPPORTING_MATCH").length,rows:r.rows.map(x=>({ticker:x.candidate.ticker,cik:x.candidate.cik,reason:x.evidence.reason})),rejected:r.rejected,nextCursor:r.nextCursor}));
 }
}
main().catch(e=>{console.error("SEC_UNIVERSE_DISCOVERY_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
