import test from "node:test";
import assert from "node:assert/strict";
import {parseSecIssuerCatalog,readSecIssuerCatalog,SEC_CATALOG_URL} from "../secIssuerCatalog";
const asOf="2026-12-05T05:30:00.000Z";
const raw=JSON.stringify({fields:["cik","name","ticker","exchange"],data:[
 [320193,"Apple Inc.","AAPL","Nasdaq"],[789019,"Microsoft Corp","MSFT","Nasdaq"],
 [320193,"Apple Inc.","AAPL","Nasdaq"],[1,"Conflicting issuer","DUP","Nasdaq"],[2,"Other","DUP","NYSE"],
 [0,"Invalid","INVALID","NYSE"],[4,"No exchange","NOEX",null]
]});
test("preserves current SEC associations, rejects ambiguous symbols and does not infer a MIC",()=>{
 const r=parseSecIssuerCatalog(raw,asOf);
 assert.equal(r.rows.length,2);assert.equal(r.rows[0].cik,"0000320193");assert.equal(r.rows[0].exchange,"Nasdaq");
 assert.equal(r.duplicates,1);assert.equal(r.ambiguous,2);assert.equal(r.rejected,2);
 assert.equal(r.inputCount,r.rows.length+r.duplicates+r.ambiguous+r.rejected);
 assert.equal("mic" in r.rows[0],false);assert.match(r.contentHash,/^[a-f0-9]{64}$/);
});
test("validates field order and rejects unknown schema, empty and invalid clocks",()=>{
 const r=parseSecIssuerCatalog(JSON.stringify({fields:["exchange","ticker","name","cik"],data:[["Nasdaq","AAPL","Apple",320193]]}),asOf);
 assert.equal(r.rows[0].cik,"0000320193");
 for(const bad of ["{}",JSON.stringify({fields:["cik","name","ticker","mic"],data:[[1,"x","X","XNAS"]]}),JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[0,"x","X","NYSE"]]})])assert.throws(()=>parseSecIssuerCatalog(bad,asOf));
 assert.throws(()=>parseSecIssuerCatalog(raw,"invalid"));
});
test("uses fixed official endpoint and never follows redirects",async()=>{
 const r=await readSecIssuerCatalog({userAgent:"SYNTRAKE Test security@syntrake.com",clock:()=>new Date(asOf),
 transport:async(url,init)=>{assert.equal(url,SEC_CATALOG_URL);assert.equal(init?.redirect,"error");return new Response(raw);}});
 assert.equal(r.rows.length,2);
 await assert.rejects(readSecIssuerCatalog({userAgent:"SYNTRAKE Test security@syntrake.com",transport:async()=>new Response("",{status:429})}),/SEC_CATALOG_HTTP_429/);
});
