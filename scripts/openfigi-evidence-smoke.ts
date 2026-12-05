import assert from "node:assert/strict";
import {readSecIssuerCatalog} from "../market-data-core/secIssuerCatalog";
import {readOpenFigiEvidence} from "../market-data-core/openFigiEvidence";
async function main(){
 const sec=await readSecIssuerCatalog({userAgent:"SYNTRAKE Registry Research security@syntrake.com"});
 const rows=await readOpenFigiEvidence(sec,["AAPL","MSFT"].map(ticker=>({ticker,mic:"XNGS" as const,currency:"USD" as const})));
 for(const row of rows)console.log("OPENFIGI_LIVE_EVIDENCE",JSON.stringify(row));
 for(const row of rows){
  assert.equal(row.reason,"SUPPORTING_MATCH");assert.equal(row.authority,"NONE");assert.ok(row.figi);
 }
 assert.notEqual(rows[0].figi?.shareClassFIGI,rows[1].figi?.shareClassFIGI);
 console.log("OPENFIGI_LIVE_PASS",{count:rows.length,canonicalPromotions:0});
}
main().catch(e=>{console.error("OPENFIGI_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
