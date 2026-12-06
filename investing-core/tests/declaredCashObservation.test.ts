import assert from "node:assert/strict";
import test from "node:test";
import { observeDeclaredCash } from "../portfolio/declaredCashObservation";
import { projectObservationNewsCoverage } from "../portfolio/observationNewsCoverage";
import type { DynamicMarketQuote } from "../../market-data-core/dynamicMarketGateway";
const cutoff = "2026-11-28T12:00:00.000Z";
const line = { currency: "JPY", minor: 100n } as const;
const quote: DynamicMarketQuote = { status: "AVAILABLE", price: "0.00555", kind: "FX", currency: "EUR",
  mic: null, symbol: "JPY/EUR", name: "JPY/EUR", interval: "1day", priceType: "DAILY_CLOSE",
  provider: "TWELVE_DATA", observedAt: cutoff, marketDate: "2026-11-27", providerCalls: 1, source: "PROVIDER" };
test("A08 base currency preserves exact declared units", () => {
  assert.equal(observeDeclaredCash({currency:"KWD",minor:9007199254740993123n},"KWD",cutoff).estimatedMinor,"9007199254740993123");
});
test("A06 indicative directed daily FX rounds once in base minor units", () => {
  assert.equal(observeDeclaredCash(line,"EUR",cutoff,quote).estimatedMinor,"56");
});
test("A03/A04/A05 unavailable, inverted, future, stale and unusable rates", () => {
  for (const value of [null, {...quote,symbol:"EUR/JPY"}, {...quote,price:"0"},
    {...quote,observedAt:"2026-11-29T00:00:00Z"}, {...quote,marketDate:"2026-11-29"},
    {...quote,marketDate:"2026-11-19"}, {...quote,price:"NaN"}]) {
    assert.equal(observeDeclaredCash(line,"EUR",cutoff,value).estimatedMinor,null);
  }
});

test("FX rejects same-day bars and observations older than five minutes",()=>{
  assert.equal(observeDeclaredCash(line,"EUR",cutoff,{...quote,marketDate:"2026-11-28"}).status,"UNAVAILABLE");
  assert.equal(observeDeclaredCash(line,"EUR",cutoff,{...quote,observedAt:"2026-11-28T11:54:59.999Z"}).status,"STALE");
  assert.equal(observeDeclaredCash(line,"EUR",cutoff,{...quote,observedAt:"2026-11-28T11:55:00.000Z"}).status,"INDICATIVE");
});
const newsEnvelope={schemaVersion:"1.0",requestId:"fixture-request",status:"AVAILABLE",asOf:cutoff,servedAt:cutoff,qualityFlags:[],nextCursor:null};
const fact={factEventId:"event",factRevisionId:"fact",confirmationStatus:"PRIMARY_CONFIRMED",lifecycleStatus:"ACTIVE",asKnownAt:"2026-11-28T11:00:00.000Z",committedAt:"2026-11-28T11:01:00.000Z",statement:"not persisted"};
const pub={publicationRevisionId:"publication",asKnownAt:"2026-11-28T11:00:00.000Z",title:"not persisted"};
const news={asOf:cutoff,status:"AVAILABLE",paginationComplete:true,publications:{contractVersion:"news-consumer-v1",consumer:"INVESTING",news:{...newsEnvelope,data:[pub]}},events:{contractVersion:"news-consumer-v1",consumer:"INVESTING",news:{...newsEnvelope,data:[fact]}}};
test("observation news records only metadata and does not describe a truncated page as full coverage",()=>{
 const full=projectObservationNewsCoverage(news,cutoff);assert.equal(full.status,"AVAILABLE");assert.equal(full.paginationComplete,true);
 assert.deepEqual(full.publicationRevisionIds,["publication"]);assert.equal(full.facts?.length,1);assert.equal("statement" in full.facts![0],false);
 const partial=projectObservationNewsCoverage({...news,publications:{...news.publications,news:{...news.publications.news,nextCursor:"next"}}},cutoff);
 assert.equal(partial.status,"PARTIAL");assert.equal(partial.paginationComplete,false);
});
test("observation news rejects future, duplicate or untrusted streams independently",()=>{
 for(const row of [{...fact,asKnownAt:"2026-11-29T00:00:00.000Z"},{...fact,committedAt:"2026-11-29T00:00:00.000Z"},{...fact,confirmationStatus:"MADE_UP"}]){
  const r=projectObservationNewsCoverage({...news,events:{...news.events,news:{...news.events.news,data:[row]}}},cutoff);
  assert.equal(r.status,"PARTIAL");assert.equal(r.facts,null);assert.deepEqual(r.publicationRevisionIds,["publication"]);
 }
 assert.equal(projectObservationNewsCoverage({...news,events:{...news.events,news:{...news.events.news,data:[fact,fact]}}},cutoff).facts,null);
 assert.equal(projectObservationNewsCoverage({...news,asOf:"2026-11-29T00:00:00.000Z"},cutoff).status,"UNAVAILABLE");
 assert.equal(projectObservationNewsCoverage(null,cutoff).status,"UNAVAILABLE");
 const missing=projectObservationNewsCoverage({...news,status:"UNAVAILABLE",publications:{...news.publications,news:{...news.publications.news,status:"UNAVAILABLE",data:[]}},events:{...news.events,news:{...news.events.news,status:"UNAVAILABLE",data:[]}}},cutoff);
 assert.equal(missing.status,"UNAVAILABLE");assert.equal(missing.paginationComplete,false);
});
