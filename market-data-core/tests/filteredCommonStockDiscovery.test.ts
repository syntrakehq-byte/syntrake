import test from "node:test";
import assert from "node:assert/strict";
import {parseSecIssuerCatalog} from "../secIssuerCatalog";
import {parseOtherListedDirectory,screenNyseCommonStock,discoverFilteredCommonStockBatch} from "../filteredCommonStockDiscovery";
const asOf="2026-12-12T10:00:00.000Z";
const sec=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[1,"First Inc","AAA","NYSE"],[2,"Fund Inc","BBB","NYSE"],[3,"Unit Corp","CCC","NYSE"],[4,"Other Inc","DDD","NYSE"],[5,"Second Inc","EEE","NYSE"]]}),asOf);
const raw=["ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol","AAA|First Inc. Common Stock |N|AAA|N|100|N|AAA","BBB|Fund Inc Common Stock|N|BBB|Y|100|N|BBB","CCC|Unit Corp Units|N|CCC|N|100|N|CCC","DDD|Wrong Inc Common Stock|N|DDD|N|100|N|DDD","EEE|Second Inc - Common Stock|N|EEE|N|100|N|EEE","File Creation Time: 1211202617:03||||||"].join("\n");
test("directory excludes funds, units and contradictory names before provider request",async()=>{
 const directory=parseOtherListedDirectory(raw,asOf),r=screenNyseCommonStock(sec,directory,asOf);assert.deepEqual(r.candidates.map(c=>c.ticker),["AAA","EEE"]);assert.equal(r.rejected.OUTSIDE_SCOPE,2);assert.equal(r.rejected.NAME_MISMATCH,1);
 let calls=0;
 const options={asOf,limit:1,clock:()=>new Date(asOf),transport:async(_url:RequestInfo|URL,init?:RequestInit)=>{calls++;assert.equal(JSON.parse(String(init?.body)).length,1);return Response.json([{warning:"No identifier found."}]);}};
 const source={market:"NYSE" as const,directory};
 const a=await discoverFilteredCommonStockBatch(sec,source,options);assert.equal(a.rows[0].candidate.ticker,"AAA");assert.ok(a.nextCursor);
 const b=await discoverFilteredCommonStockBatch(sec,source,{...options,cursor:a.nextCursor!});assert.equal(b.rows[0].candidate.ticker,"EEE");assert.equal(b.nextCursor,null);assert.equal(calls,2);
 await assert.rejects(discoverFilteredCommonStockBatch(sec,{...source,directory:{...directory,contentHash:"f".repeat(64)}},{...options,cursor:a.nextCursor!}),/FILTERED_CURSOR_INVALID/);
 assert.throws(()=>parseOtherListedDirectory(raw.replace("12112026","12012026"),asOf));
});

test("rejects wrong header and incorrect footer delimiter count",()=>{
 assert.throws(()=>parseOtherListedDirectory(raw.replace("NASDAQ Symbol","Nasdaq Symbol"),asOf),/SCHEMA_INVALID/);
 assert.throws(()=>parseOtherListedDirectory(raw+"|",asOf),/FOOTER_INVALID/);
});
