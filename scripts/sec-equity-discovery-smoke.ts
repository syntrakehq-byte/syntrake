import assert from "node:assert/strict";
import {readSecIssuerCatalog} from "../market-data-core/secIssuerCatalog";
import {discoverSecEquityBatch} from "../market-data-core/secEquityDiscovery";
async function main(){
 const sec=await readSecIssuerCatalog({userAgent:"SYNTRAKE Registry Research security@syntrake.com"});
 for(const market of ["NASDAQ","NYSE"] as const){
  const r=await discoverSecEquityBatch(sec,{market,asOf:new Date().toISOString(),limit:10});
  assert.equal(r.rows.length,10);assert.ok(r.marketCandidateCount>10);assert.equal(r.authority,"NONE");
  assert.ok(r.rows.every(x=>x.canonicalIdentity===null&&!x.valuationReady));
  console.log("SEC_UNIVERSE_DISCOVERY_LIVE",JSON.stringify({market,universe:r.marketCandidateCount,scanned:r.rows.length,supporting:r.rows.filter(x=>x.status==="SUPPORTING_IDENTITY_EVIDENCE").length,rows:r.rows.map(x=>({ticker:x.ticker,cik:x.cik,reason:x.evidence.reason})),nextCursor:r.nextCursor,canonicalPromotions:0}));
 }
}
main().catch(e=>{console.error("SEC_UNIVERSE_DISCOVERY_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
