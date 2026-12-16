import test from "node:test";
import assert from "node:assert/strict";
import {parseSecIssuerCatalog} from "../secIssuerCatalog";
import {discoverSecEquityBatch} from "../secEquityDiscovery";
const asOf="2026-12-12T10:00:00.000Z";
const sec=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[1,"First Inc","AAA","Nasdaq"],[2,"Second Inc","BBB","Nasdaq"],[3,"Third Inc","CCC","NYSE"],[4,"Fourth Inc","DDD","NYSE"],[5,"Other Inc","EEE","OTC"]]}),asOf);
test("discovers distinct companies across Nasdaq and NYSE without ticker allowlist; cursor is source-bound",async()=>{
 const transport:typeof fetch=async(_url,init)=>{const jobs=JSON.parse(String(init?.body));return Response.json(jobs.map(()=>({warning:"No identifier found."})));};
 const options={asOf,market:"NASDAQ" as const,limit:1,transport,clock:()=>new Date(asOf)};
 const a=await discoverSecEquityBatch(sec,options);assert.equal(a.marketCandidateCount,2);assert.equal(a.rows[0].ticker,"AAA");assert.ok(a.nextCursor);assert.equal(a.requestedMic,"XNAS");
 const b=await discoverSecEquityBatch(sec,{...options,cursor:a.nextCursor!});assert.equal(b.rows[0].ticker,"BBB");assert.equal(b.nextCursor,null);
 const n=await discoverSecEquityBatch(sec,{...options,market:"NYSE"});assert.equal(n.rows[0].ticker,"CCC");assert.equal(n.requestedMic,"XNYS");assert.equal(n.rows[0].canonicalIdentity,null);
 await assert.rejects(discoverSecEquityBatch(sec,{...options,market:"NYSE",cursor:a.nextCursor!}),/SNAPSHOT_MISMATCH/);
 await assert.rejects(discoverSecEquityBatch({...sec,contentHash:"f".repeat(64)},{...options,cursor:a.nextCursor!}),/SNAPSHOT_MISMATCH/);
 await assert.rejects(discoverSecEquityBatch(sec,{...options,transport:async()=>new Response("",{status:429})}),/OPENFIGI_HTTP_429/);
});
