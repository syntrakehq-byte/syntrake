import assert from "node:assert/strict";
import {readSecIssuerCatalog} from "../market-data-core/secIssuerCatalog";
import {readNasdaqDirectory,screenNasdaqResearchUniverse} from "../market-data-core/nasdaqResearchUniverse";
import {readOpenFigiEvidence} from "../market-data-core/openFigiEvidence";
async function main(){
 const sec=await readSecIssuerCatalog({userAgent:"SYNTRAKE Registry Research security@syntrake.com"});
 const nasdaq=await readNasdaqDirectory();
 const r=screenNasdaqResearchUniverse(sec,nasdaq,new Date().toISOString());
 assert.equal(r.candidates.length+Object.values(r.rejected).reduce((a,b)=>a+b,0),sec.rows.length);
 assert.ok(r.candidates.length>0);
 console.log("NASDAQ_RESEARCH_SCREEN_PASS",JSON.stringify({input:sec.rows.length,officialListings:nasdaq.rows.length,candidates:r.candidates.length,rejected:r.rejected,fileLocalTime:nasdaq.fileLocalTime,secHash:r.secHash,nasdaqHash:r.nasdaqHash,canonicalPromotions:0}));
 const selected=r.candidates.filter(x=>["AAPL","MSFT"].includes(x.ticker));
 assert.equal(selected.length,2);
 const evidence=await readOpenFigiEvidence(sec,selected.map(x=>({ticker:x.ticker,mic:x.mic,currency:"USD" as const})));
 for(const x of evidence){assert.equal(x.reason,"SUPPORTING_MATCH");assert.equal(x.authority,"NONE");console.log("NASDAQ_FIGI_RESEARCH_PASS",JSON.stringify({ticker:x.ticker,mic:x.requestedMic,figi:x.figi?.figi,shareClassFIGI:x.figi?.shareClassFIGI,authority:x.authority}));}
}
main().catch(e=>{console.error("NASDAQ_RESEARCH_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
