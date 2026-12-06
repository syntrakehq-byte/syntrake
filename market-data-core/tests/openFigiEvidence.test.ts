import test from "node:test";
import assert from "node:assert/strict";
import {parseSecIssuerCatalog} from "../secIssuerCatalog";
import {parseOpenFigiEvidence,readOpenFigiEvidence,OPENFIGI_MAPPING_URL,corroborateOpenFigiCrosswalk} from "../openFigiEvidence";
const t="2026-12-05T05:30:00.000Z";
const sec=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[320193,"Apple Inc.","AAPL","Nasdaq"]]}),t);
const q=[{ticker:"AAPL",mic:"XNAS" as const,currency:"USD" as const}];
// Known valid FIGIs used only as fixtures; no registry promotion.
const row={figi:"BBG000B9XRY4",shareClassFIGI:"BBG001S5N8V8",compositeFIGI:"BBG000B9XRY4",ticker:"AAPL",name:"APPLE INC",exchCode:"US",marketSector:"Equity",securityType2:"Common Stock"};
const parse=(data:unknown)=>parseOpenFigiEvidence(sec,q,JSON.stringify([data]),t)[0];
test("exact name/ticker match remains supporting evidence with no authority",()=>{
 const r=parse({data:[row]});
 assert.equal(r.reason,"SUPPORTING_MATCH");assert.equal(r.status,"REVIEW_REQUIRED");assert.equal(r.authority,"NONE");
 assert.equal(r.figi?.figi,row.figi);assert.equal(r.issuerCik,"0000320193");assert.equal(r.secHash,sec.contentHash);
});
test("rejects contradictory names, malformed FIGI, other class and ambiguous alternatives",()=>{
 for(const bad of [{...row,name:"OTHER INC"},{...row,figi:"BBG000B9XRY0"},{...row,securityType2:"ADR"},{...row,ticker:"MSFT"}]){
  assert.equal(parse({data:[row,bad]}).reason,"CONTRADICTION");
  assert.equal(parse({data:[bad]}).figi,null);
 }
 assert.equal(parse({data:[row,{...row,exchCode:"UW"}]}).reason,"AMBIGUOUS");
 assert.equal(parse({warning:"No identifier found."}).reason,"NO_MATCH");
 assert.equal(parse({error:"Provider error"}).reason,"PROVIDER_ERROR");
});
test("requires current SEC association, correct request venue, batch correspondence and distinct jobs",()=>{
 assert.throws(()=>parseOpenFigiEvidence(sec,[{...q[0],mic:"XNYS"}],JSON.stringify([{data:[row]}]),t));
 assert.throws(()=>parseOpenFigiEvidence(sec,q,"[]",t));
 assert.throws(()=>parseOpenFigiEvidence(sec,[...q,...q],JSON.stringify([{data:[row]},{data:[row]}]),t));
 assert.throws(()=>parseOpenFigiEvidence(sec,q,JSON.stringify([{data:[row]}]),"2026-12-07T05:30:00.000Z"));
});
test("one fixed-host POST, no redirect, no retries on 429",async()=>{
 let calls=0;
 const r=await readOpenFigiEvidence(sec,q,{clock:()=>new Date(t),transport:async(url,init)=>{
 calls++;assert.equal(url,OPENFIGI_MAPPING_URL);assert.equal(init?.method,"POST");assert.equal(init?.redirect,"error");
 assert.deepEqual(JSON.parse(String(init?.body)),[{idType:"TICKER",idValue:"AAPL",micCode:"XNAS",currency:"USD",marketSecDes:"Equity",securityType2:"Common Stock"}]);
 return Response.json([{data:[row]}]);}});
 assert.equal(r[0].reason,"SUPPORTING_MATCH");assert.equal(calls,1);
 await assert.rejects(readOpenFigiEvidence(sec,q,{transport:async()=>new Response("",{status:429})}),/OPENFIGI_HTTP_429/);
});

test("operating and segment MICs are distinct lookup filters, never inferred listing proof",()=>{
 const r=parseOpenFigiEvidence(sec,[{...q[0],mic:"XNGS"}],JSON.stringify([{data:[row]}]),t)[0];
 assert.equal(r.requestedMic,"XNGS");assert.equal(r.authority,"NONE");
});

test("independent ISIN request must corroborate every FIGI scope, not merely ticker",async()=>{
 const jobs=[q[0],{...q[0],isin:"US0378331005"}];
 const r=await readOpenFigiEvidence(sec,jobs,{clock:()=>new Date(t),transport:async(_url,init)=>{
   const body=JSON.parse(String(init?.body));assert.equal(body[1].idType,"ID_ISIN");assert.equal(body[1].idValue,"US0378331005");
   return Response.json([{data:[row]},{data:[row]}]);}});
 const matched=corroborateOpenFigiCrosswalk(r[0],r[1]);assert.equal(matched.status,"CORROBORATED_FOR_REVIEW");assert.equal(matched.authority,"NONE");
 assert.ok(r[1].figi);
 const bad={...r[1],figi:{...r[1].figi,shareClassFIGI:"BBG001S5S399"}};
 assert.equal(corroborateOpenFigiCrosswalk(r[0],bad).status,"UNAVAILABLE");
 assert.equal(corroborateOpenFigiCrosswalk(r[0],{...r[1],issuerCik:"0000789019"}).status,"UNAVAILABLE");
 assert.throws(()=>parseOpenFigiEvidence(sec,[{...q[0],isin:"US0378331000"}],JSON.stringify([{data:[row]}]),t));
});
