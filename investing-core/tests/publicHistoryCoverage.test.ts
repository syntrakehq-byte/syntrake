import test from "node:test";
import assert from "node:assert/strict";
import {probePublicHistoryCoverage} from "../../market-data-core/publicHistoryCoverage";
import type {DynamicMarketHistory} from "../../market-data-core/dynamicMarketGateway";
import {ISSUER_ACTION_RESEARCH_POLICY} from "../../market-data-core/issuerActionDates";
const at="2026-12-05T15:00:00.000Z";
const evidence={status:"CORROBORATED_RESEARCH",authority:"NONE",ticker:"AAPL",issuerCik:"0000320193",requestedMic:"XNGS",currency:"USD",requestedIsin:"US0378331005",observedAt:at,secHash:"a".repeat(64),responseHash:"b".repeat(64),revisionId:"sha256:"+"c".repeat(64),canonicalInstrumentId:null,canonicalListingId:null};
const candidate={name:"Apple Inc",symbol:"AAPL",mic:"XNGS",currency:"USD",kind:"EQUITY" as const,token:"fixture"};
const dates=Array.from({length:365},(_,i)=>new Date(Date.UTC(2025,11,5+i)).toISOString().slice(0,10)).filter(d=>![0,6].includes(new Date(d+"T00:00:00Z").getUTCDay()));
// Fixture only: weekdays are not an exchange calendar. Must remain unverified.
const h:DynamicMarketHistory={status:"AVAILABLE",...candidate,interval:"1day",adjustment:"none",startDate:"2025-12-05",endDate:"2026-12-04",observedAt:at,provider:"TWELVE_DATA",source:"PROVIDER",providerCalls:1,candles:dates.map(marketDate=>({marketDate,open:"100",high:"101",low:"99",close:"100",volume:"1000"}))};
let calls=0;
const core={discover:async()=>[candidate],readHistory:async(_s:Omit<typeof candidate,"token">|Omit<import("../../market-data-core/dynamicMarketGateway").DynamicMarketCandidate,"token">,start:string,end:string)=>{calls++;assert.equal(start,h.startDate);assert.equal(end,h.endDate);return h;}};
const options={clock:()=>new Date(at),approvedRightsPolicyIds:[],transport:async()=>{throw Error("unapproved request");}};
test("bounded history probe provides coverage metadata without output prices or total-return authority",async()=>{
 const r=await probePublicHistoryCoverage(evidence,"Apple Inc",core,options);
 assert.equal(r.status,"PARTIAL_RESEARCH");if(r.status!=="PARTIAL_RESEARCH")return;
 assert.equal(r.history.candles,dates.length);assert.equal(r.history.meetsPreliminarySample,true);
 assert.equal(r.history.sessionCoverage,"UNVERIFIED");assert.equal(r.actions.status,"UNAVAILABLE");
 assert.equal(r.totalReturn,null);assert.equal(r.beta,null);assert.equal("prices" in r.history,false);
 assert.equal(calls,1);
});
test("no history call on uncorroborated identity; reject wrong date, currency, duplicate or invalid OHLC",async()=>{
 const before=calls;
 assert.equal((await probePublicHistoryCoverage(null,"Apple Inc",core,options)).status,"UNAVAILABLE");
 assert.equal((await probePublicHistoryCoverage(evidence,"Apple Inc",{...core,discover:async()=>[{...candidate,mic:"XNAS"}]},options)).status,"UNAVAILABLE");assert.equal(calls,before);
 for(const bad of [{...h,currency:"EUR"},{...h,endDate:"2026-12-05"},{...h,candles:[h.candles[0],h.candles[0]]},{...h,candles:[{...h.candles[0],close:"200"}]}]){
  assert.equal((await probePublicHistoryCoverage(evidence,"Apple Inc",{...core,readHistory:async()=>bad},options)).status,"UNAVAILABLE");
 }
});
test("issuer disclosures retain missing ex-date, not substituted with record date",async()=>{
 const html="<p>first date shares trade on a split-adjusted basis</p><table><tr><th>Declared</th><th>Record</th><th>Payable</th><th>Amount</th><th>Type</th></tr><tr><td>November 1, 2026</td><td>November 9, 2026</td><td>November 12, 2026</td><td>$0.25</td><td>Regular Cash</td></tr></table>";
 const r=await probePublicHistoryCoverage(evidence,"Apple Inc",core,{...options,approvedRightsPolicyIds:[ISSUER_ACTION_RESEARCH_POLICY],transport:async()=>new Response(html)});
 assert.equal(r.status,"PARTIAL_RESEARCH");if(r.status!=="PARTIAL_RESEARCH"||r.actions.status!=="PARTIAL")return assert.fail("expected partial disclosure");
 assert.equal(r.actions.missingExplicitExDate,1);assert.equal(r.actions.explicitExDatesInReturnedSessions,0);assert.equal(r.actions.coverage,"UNVERIFIED");assert.equal(r.totalReturn,null);
});
