import test from "node:test";
import assert from "node:assert/strict";
import {parseSecIssuerCatalog} from "../secIssuerCatalog";
import {parseOpenFigiEvidence,readOpenFigiEvidence,OPENFIGI_MAPPING_URL,validIsin,compareIsinTickerEvidence} from "../openFigiEvidence";
const t="2026-12-05T05:30:00.000Z";
const sec=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[320193,"Apple Inc.","AAPL","Nasdaq"]]}),t);
const q=[{ticker:"AAPL",mic:"XNAS" as const,currency:"USD" as const}];
// Known valid FIGIs used only as fixtures; no registry promotion.
const row={figi:"BBG000B9XRY4",shareClassFIGI:"BBG001S5N8V8",compositeFIGI:"BBG000B9XRY4",ticker:"AAPL",name:"APPLE INC",exchCode:"US",marketSector:"Equity" as const,securityType2:"Common Stock" as const};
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

test("ISIN and ticker queries share one bounded batch; exact cross-query evidence never creates canonical IDs",async()=>{
 const isin="US0378331005",queries=[q[0],{...q[0],isin}];
 assert.equal(validIsin(isin),true);assert.equal(validIsin("US0378331006"),false);
 let calls=0;
 const r=await readOpenFigiEvidence(sec,queries,{clock:()=>new Date(t),transport:async(_url,init)=>{
  calls++;const jobs=JSON.parse(String(init?.body));
  assert.equal(jobs.length,2);assert.equal(jobs[0].idType,"TICKER");assert.equal(jobs[1].idType,"ID_ISIN");assert.equal(jobs[1].idValue,isin);assert.equal(jobs[1].micCode,"XNAS");
  return Response.json([{data:[row]},{data:[row]}]);
 }});
 assert.equal(calls,1);const c=compareIsinTickerEvidence(r[0],r[1],isin);assert.equal(c.status,"CORROBORATED_RESEARCH");assert.equal(c.canonicalInstrumentId,null);assert.equal(c.canonicalListingId,null);
 for(const wrong of [undefined,{...r[1],responseHash:"different"},{...r[1],figi:{...row,exchCode:"UW"}},{...r[1],requestedIsin:"US5949181045"}]){
  assert.equal(compareIsinTickerEvidence(r[0],wrong,isin).status,"UNAVAILABLE");
 }
 const conflict=parseOpenFigiEvidence(sec,queries,JSON.stringify([{data:[row]},{data:[row,{...row,exchCode:"UW"}]}]),t);
 assert.equal(compareIsinTickerEvidence(conflict[0],conflict[1],isin).status,"UNAVAILABLE");
 assert.throws(()=>parseOpenFigiEvidence(sec,[{...q[0],isin:"US0378331006"}],JSON.stringify([{data:[row]}]),t));
});
