import test from "node:test";
import assert from "node:assert/strict";
import {parseSecIssuerCatalog} from "../secIssuerCatalog";
import {parseNasdaqDirectory,screenNasdaqResearchUniverse,enrichNasdaqResearchBatch,NASDAQ_DIRECTORY_URL,readNasdaqDirectory} from "../nasdaqResearchUniverse";
const asOf="2026-12-05T07:30:00.000Z";
const sec=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[
 [320193,"Apple Inc.","AAPL","Nasdaq"],[789019,"Microsoft Corp","MSFT","Nasdaq"],[1,"Test Inc","TEST","Nasdaq"],
 [2,"Bad Inc","BAD","Nasdaq"],[3,"Other Corp","OTHER","Nasdaq"],[4,"Fund","ETF","Nasdaq"],[5,"No listing","NONE","Nasdaq"],[6,"Elsewhere","ELSE","NYSE"],
 [7,"Duplicate Inc","DUP","Nasdaq"],[8,"Preferred Inc","PREF","Nasdaq"]
]}),asOf);
const header="Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares";
const footer="File Creation Time: 1204202617:03|||||||";
const raw=[header,"AAPL|Apple Inc. - Common Stock|Q|N|N|40|N|N","MSFT|Microsoft Corporation - Common Stock|Q|N|N|40|N|N",
 "TEST|Test Inc - Common Stock|Q|Y|N|100|N|N","BAD|Bad Inc - Common Stock|Q|N|D|100|N|N",
 "OTHER|Wrong Corp - Common Stock|Q|N|N|100|N|N","ETF|Fund - Common Stock|Q|N|N|100|Y|N",
 "DUP|Duplicate Inc - Common Stock|Q|N|N|100|N|N","DUP|Duplicate Inc - Common Stock|Q|N|N|100|N|N",
 "PREF|Preferred Inc - Preferred Stock|Q|N|N|100|N|N",footer].join("\n");
test("official listing pre-screen excludes unsupported, troubled, test and ambiguous listings",()=>{
 const d=parseNasdaqDirectory(raw,asOf),r=screenNasdaqResearchUniverse(sec,d,asOf);
 assert.deepEqual(r.candidates.map(x=>x.ticker),["AAPL","MSFT"]);
 assert.equal(r.candidates[0].mic,"XNGS");assert.equal(r.candidates[0].currency,null);assert.equal(r.canonicalPromotions,0);
 assert.equal(r.rejected.TEST_OR_ABNORMAL_STATUS,2);assert.equal(r.rejected.OUTSIDE_INITIAL_SCOPE,2);
 assert.equal(r.rejected.AMBIGUOUS_LISTING,1);assert.equal(r.rejected.ISSUER_NAME_MISMATCH,1);
 assert.equal(r.rejected.NO_DIRECTORY_MATCH,1);assert.equal(r.rejected.NOT_NASDAQ,1);
 assert.equal(r.candidates.length+Object.values(r.rejected).reduce((a,b)=>a+b,0),sec.rows.length);
});
test("rejects malformed or future/stale directory and future observation",()=>{
 for(const bad of [raw.replace(footer,""),raw.replace(footer,"File Creation Time: 1206202601:03|||||||"),raw.replace(footer,"File Creation Time: 1129202617:03|||||||"),raw.replace("|40|N|N","|oops|N|N")])assert.throws(()=>parseNasdaqDirectory(bad,asOf));
 assert.throws(()=>screenNasdaqResearchUniverse(sec,parseNasdaqDirectory(raw,asOf),"2026-12-05T07:29:00.000Z"));
});
test("bounded enrichment respects cursor and never grants authority",async()=>{
 const d=parseNasdaqDirectory(raw,asOf);let calls=0;
 const r=await enrichNasdaqResearchBatch(sec,d,asOf,{limit:1,clock:()=>new Date(asOf),transport:async(_url,init)=>{
 calls++;const jobs=JSON.parse(String(init?.body));assert.equal(jobs.length,1);assert.equal(jobs[0].idValue,"AAPL");return Response.json([{warning:"No identifier found."}]);
 }});
 assert.equal(r.nextCursor,"AAPL");assert.equal(r.authority,"NONE");assert.equal(r.evidence[0].reason,"NO_MATCH");assert.equal(calls,1);
 const end=await enrichNasdaqResearchBatch(sec,d,asOf,{afterTicker:"MSFT",transport:async()=>{throw Error("unexpected call");}});
 assert.equal(end.nextCursor,null);assert.equal(end.evidence.length,0);
});
test("fixed official source fetch, no redirects and no invented successful response",async()=>{
 const d=await readNasdaqDirectory({clock:()=>new Date(asOf),transport:async(url,init)=>{assert.equal(url,NASDAQ_DIRECTORY_URL);assert.equal(init?.redirect,"error");return new Response(raw);}});
 assert.equal(d.rows.length,9);
 await assert.rejects(readNasdaqDirectory({transport:async()=>new Response("",{status:429})}),/NASDAQ_DIRECTORY_HTTP_429/);
});
