import test from "node:test";
import assert from "node:assert/strict";
import {planIssuerPage} from "../intelligence/issuerQueue";

test("interleave, deduplicate across markets, resume, reject drift and invalid offsets",()=>{
 const a=["A","B","C","D","E"].map(ticker=>({ticker,cik:ticker,mic:"XNGS" as const}));
 const b=["V","A","W"].map(ticker=>({ticker,cik:ticker,mic:"XNYS" as const}));
 const first=planIssuerPage(a,b,["v1"]);
 assert.ok(first.next);
 const last=planIssuerPage(a,b,["v1"],first.next);
 assert.deepEqual([...first.items,...last.items].map(x=>x.cik),["A","V","B","C","W","D","E"]);
 assert.equal(last.next,null);
 assert.throws(()=>planIssuerPage(a,b,["v2"],first.next!));
 for(const offset of [0,1,-4,8,NaN])assert.throws(()=>planIssuerPage(a,b,["v1"],{snapshot:first.snapshot,offset}));
 assert.equal(planIssuerPage([],[],[]).total,0);
});
