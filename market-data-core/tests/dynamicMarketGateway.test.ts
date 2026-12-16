import test from "node:test";
import assert from "node:assert/strict";
import { createDynamicMarketGateway } from "../dynamicMarketGateway";
import { reviewTwelveDataPilotIdentity } from "../twelveData";

const SHA = "f".repeat(40);
const env = {
  VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_SHA: SHA,
  SYNTRAKE_MARKET_APPROVED_SHA: SHA, SYNTRAKE_MARKET_MODE: "on-demand",
  SYNTRAKE_MARKET_VISIBILITY: "authenticated", SYNTRAKE_MARKET_PERSISTENCE: "disabled",
  SYNTRAKE_TWELVE_DATA_API_KEY: "fake_test_0123456789abcdefghijklmnopqrstuvwxyz",
};
function transportWith(counters: { searches: number; prices: number }) {
  return async (url: string, options: RequestInit): Promise<Response> => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://api.twelvedata.com");
    assert.equal(options.headers && (options.headers as Record<string, string>).Authorization,
      "apikey " + env.SYNTRAKE_TWELVE_DATA_API_KEY);
    const term = parsed.searchParams.get("symbol");
    if (parsed.pathname === "/symbol_search") {
      counters.searches++;
      assert.ok(term);
      const rows = term === "Microsoft" ? [
        {symbol:"MSFT",instrument_name:"Microsoft Corporation",exchange:"Nasdaq Global Select Market",mic_code:"XNGS",exchange_timezone:"America/New_York",currency:"USD",instrument_type:"Common Stock",country:"United States"},
        {symbol:"MSFT",instrument_name:"Microsoft Corporation",exchange:"NASDAQ",mic_code:"XNAS",exchange_timezone:"America/New_York",currency:"USD",instrument_type:"Common Stock",country:"United States"},
      ] : [
        {symbol:"TSLA",instrument_name:"Tesla Inc",exchange:"NASDAQ",mic_code:"XNGS",exchange_timezone:"America/New_York",currency:"USD",instrument_type:"Common Stock",country:"United States"},
      ];
      return Response.json({status:"ok",data:rows});
    }
    if (parsed.pathname === "/time_series") {
      counters.prices++;
      assert.equal(parsed.searchParams.get("interval"), "1day");
      assert.equal(parsed.searchParams.get("outputsize"), "2");
      assert.equal(parsed.searchParams.get("adjust"), "none");
      return Response.json({status:"ok",meta:{
        symbol: term, interval:"1day", currency:"USD", exchange_timezone:"America/New_York",
        type:"Common Stock", mic_code:parsed.searchParams.get("mic_code"),
      },values:[{datetime:"2026-11-06",open:"100",high:"105",low:"99",close:"104",volume:"125000"}]});
    }
    throw new Error("UNEXPECTED_API_ENDPOINT");
  };
}

test("name discovery supports many candidates, explicit selection, provider quote, then cache", async () => {
  const counters={searches:0,prices:0};
  const market=createDynamicMarketGateway({
    env, transport:transportWith(counters),
    clock:()=>new Date("2026-11-09T12:00:00Z"),
  });
  const candidates=await market.discover("Microsoft");
  assert.equal(candidates.length,2);
  assert.equal(counters.searches,1);
  assert.equal(counters.prices,0);
  assert.equal(candidates[0].name,"Microsoft Corporation");
  assert.equal(candidates[0].symbol,"MSFT");
  assert.equal(candidates[0].mic,"XNGS");
  const first=await market.quoteToken(candidates[0].token);
  assert.equal(first.status,"AVAILABLE");
  assert.equal(first.price,"104");
  assert.equal(first.marketDate,"2026-11-06");
  assert.equal(first.priceType,"DAILY_CLOSE");
  assert.equal(first.provider,"TWELVE_DATA");
  assert.equal(first.source,"PROVIDER");
  assert.equal(counters.prices,1);
  const second=await market.quoteToken(candidates[0].token);
  assert.equal(second.source,"MEMORY_CACHE");
  assert.equal(second.providerCalls,0);
  assert.equal(counters.prices,1);
});

test("no hard-coded stock universe; another company resolves from provider response", async()=>{
  const counters={searches:0,prices:0};
  const market=createDynamicMarketGateway({
    env, transport:transportWith(counters), clock:()=>new Date("2026-11-09T12:00:00Z"),
  });
  const hits=await market.discover("Tesla");
  assert.equal(hits[0].symbol,"TSLA");
  const quote=await market.quoteToken(hits[0].token);
  assert.equal(quote.symbol,"TSLA");
  assert.equal(counters.prices,1);
});

test("tampered selection cannot trigger a Twelve Data price request", async()=>{
  const counters={searches:0,prices:0};
  const market=createDynamicMarketGateway({
    env, transport:transportWith(counters), clock:()=>new Date("2026-11-09T12:00:00Z"),
  });
  const hits=await market.discover("Microsoft");
  const token=hits[0].token;
  await assert.rejects(market.quoteToken(token.slice(0,-1)+(token.endsWith("A")?"B":"A")));
  assert.equal(counters.prices,0);
});

test("disabled mode, SHA mismatch and persistence enablement refuse discovery before any request", async()=>{
  const counters={searches:0,prices:0};
  for(const change of [{SYNTRAKE_MARKET_MODE:"disabled"},{SYNTRAKE_MARKET_APPROVED_SHA:"0".repeat(40)},{SYNTRAKE_MARKET_PERSISTENCE:"enabled"}]){
    const market=createDynamicMarketGateway({env:{...env,...change},transport:transportWith(counters)});
    await assert.rejects(market.discover("Microsoft"));
  }
  assert.equal(counters.searches,0);
});


test("daily quote excludes current local date, fails closed for stale and future candles", async () => {
  const instrument = { kind: "EQUITY" as const, symbol: "MSFT", mic: "XNAS", currency: "USD", name: "Microsoft" };
  const now = new Date("2026-11-09T15:00:00Z");
  const bar = (datetime: string, close: string) => ({ datetime, open: close, high: close, low: close, close, volume: "1" });
  const core = (values: ReturnType<typeof bar>[]) => createDynamicMarketGateway({ env, clock: () => now,
    transport: async () => Response.json({ status: "ok", meta: { symbol: "MSFT", interval: "1day", currency: "USD", exchange_timezone: "America/New_York", type: "Common Stock", mic_code: "XNAS" }, values }) });
  const closed = await core([bar("2026-11-09", "120"), bar("2026-11-06", "100")]).readInstrument(instrument);
  assert.equal(closed.price, "100");
  assert.equal(closed.marketDate, "2026-11-06");
  await assert.rejects(core([bar("2026-11-09", "120")]).readInstrument(instrument), /PROVIDER_UNAVAILABLE/);
  await assert.rejects(core([bar("2026-11-04", "100")]).readInstrument(instrument), /PROVIDER_UNAVAILABLE/);
  await assert.rejects(core([bar("2026-11-10", "120"), bar("2026-11-06", "100")]).readInstrument(instrument), /INVALID_PROVIDER_RESPONSE/);
});


test("repeated and concurrent discovery shares a bounded short-lived result without extra provider credits", async () => {
  const counters = { searches: 0, prices: 0 };
  let timestamp = Date.parse("2026-11-09T12:00:00Z");
  const market = createDynamicMarketGateway({ env, transport: transportWith(counters), clock: () => new Date(timestamp) });
  const [a,b] = await Promise.all([market.discover("Microsoft"), market.discover("Microsoft")]);
  assert.deepEqual(a,b);
  assert.equal(counters.searches,1);
  assert.deepEqual(await market.discover("Microsoft"),a);
  assert.equal(counters.searches,1);
  timestamp += 60_001;
  await market.discover("Microsoft");
  assert.equal(counters.searches,2);
});

test("FX requests a bounded prior UTC window, never accepts future/current/out-of-range dates", async () => {
  const instrument = { kind:"FX" as const, symbol:"USD/EUR", mic:null, currency:"EUR", name:"USD/EUR" };
  const now = new Date("2026-12-04T20:20:00Z");
  const bar = (datetime: string, close: string) => ({datetime,open:close,high:close,low:close,close});
  let calls = 0;
  const core = (values: ReturnType<typeof bar>[]) => createDynamicMarketGateway({
    env, clock:()=>now, transport:async url=>{
      calls++;
      const params = new URL(url).searchParams;
      assert.equal(params.get("symbol"), "USD/EUR");
      assert.equal(params.get("start_date"), "2026-11-30");
      assert.equal(params.get("end_date"), "2026-12-03");
      assert.equal(params.get("outputsize"), "4");
      return Response.json({status:"ok",meta:{symbol:"USD/EUR",interval:"1day",type:"Physical Currency"},values});
    },
  });
  const result = await core([bar("2026-12-03","0.85"),bar("2026-12-02","0.84")]).readInstrument(instrument);
  assert.equal(result.marketDate,"2026-12-03");
  assert.equal(result.price,"0.85");
  assert.equal(calls,1);
  for (const date of ["2026-12-05","2026-12-04","2026-11-29"]) {
    await assert.rejects(core([bar(date,"0.85")]).readInstrument(instrument),/INVALID_PROVIDER_RESPONSE/);
  }
  assert.equal(calls,4);
});

test("Preview identity review requires exact branch and SHA; compares ticker and ISIN without exporting prices",async()=>{
 const reviewEnv={...env,VERCEL_GIT_COMMIT_REF:"fix/investing-consolidation-20261206",SYNTRAKE_MARKET_IDENTITY_REVIEW_SHA:SHA};
 let calls=0;
 const transport=async(url:string)=>{
   calls++;const q=new URL(url).searchParams;
   assert.equal(q.get("mic_code"),"XNGS");assert.equal(q.get("adjust"),"none");
   assert.equal(q.get("start_date"),"2026-12-02");assert.equal(q.get("end_date"),"2026-12-05");
   const symbol=q.get("symbol")??(q.get("isin")==="US0378331005"?"AAPL":"MSFT");
   assert.notEqual(q.has("symbol"),q.has("isin"));
   return Response.json({status:"ok",meta:{symbol,interval:"1day",currency:"USD",exchange_timezone:"America/New_York",type:"Common Stock",mic_code:"XNGS"},
      values:[{datetime:"2026-12-04",open:"75",high:"76",low:"74",close:"75",volume:"10"}]});
 };
 // Fixed regression cases only. The provider adapter accepts any eligible pair.
 const targets=[{symbol:"AAPL",isin:"US0378331005",mic:"XNGS"},{symbol:"MSFT",isin:"US5949181045",mic:"XNGS"}] as const;
 const opts={targets,env:reviewEnv,checkoutSha:SHA,clock:()=>new Date("2026-12-06T15:00:00.000Z"),transport};
 await assert.rejects(reviewTwelveDataPilotIdentity({...opts,env:{...reviewEnv,VERCEL_ENV:"production"}}),/DISABLED/);
 await assert.rejects(reviewTwelveDataPilotIdentity({...opts,env:{...reviewEnv,SYNTRAKE_MARKET_IDENTITY_REVIEW_SHA:"a".repeat(40)}}),/DISABLED/);
 assert.equal(calls,0);
 const result=await reviewTwelveDataPilotIdentity(opts);assert.equal(calls,4);assert.equal(result.length,2);
 for(const r of result){assert.equal(r.status,"CORROBORATED_FOR_REVIEW");assert.equal(r.valuationReady,false);assert.equal("price" in r,false);}
 const mismatch=await reviewTwelveDataPilotIdentity({...opts,transport:async(url)=>{const res=await transport(url);const body=await res.json();if(new URL(url).searchParams.has("isin"))body.values[0].close="74";return Response.json(body);}});
 assert.ok(mismatch.every(r=>r.status==="UNAVAILABLE"));
});


test("NYSE candidate review is metadata only and rejects wrong venues, current dates and unapproved calls",async()=>{
 const {inspectCandidateClose}=await import("../dynamicMarketGateway");
 let calls=0;
 const provider=(mic:string,date:string)=>async(url:string)=>{
   calls++;
   assert.equal(new URL(url).searchParams.get("symbol"),"EXAMPLE");
   assert.equal(new URL(url).searchParams.get("mic_code"),"XNYS");
   return Response.json({status:"ok",meta:{symbol:"EXAMPLE",interval:"1day",currency:"USD",
     exchange_timezone:"America/New_York",type:"Common Stock",mic_code:mic},
     values:[{datetime:date,open:"10",high:"12",low:"9",close:"11",volume:"20"}]});
 };
 const opts={ticker:"EXAMPLE",mic:"XNYS" as const,env,checkoutSha:SHA,clock:()=>new Date("2026-12-04T20:00:00Z"),
   transport:provider("XNYS","2026-12-03")};
 assert.equal((await inspectCandidateClose({...opts,checkoutSha:"bad"})).status,"UNAVAILABLE");
 assert.equal((await inspectCandidateClose({...opts,env:{...env,VERCEL_ENV:"production"}})).status,"UNAVAILABLE");
 assert.equal(calls,0);
 const result=await inspectCandidateClose(opts);
 assert.equal(result.status,"OBSERVED_FOR_REVIEW");assert.equal(result.canonicalIdentity,null);
 assert.equal("price" in result,false);assert.equal(result.valuationReady,false);
 assert.equal((await inspectCandidateClose({...opts,transport:provider("XNGS","2026-12-03")})).status,"UNAVAILABLE");
 assert.equal((await inspectCandidateClose({...opts,transport:provider("XNYS","2026-12-04")})).status,"UNAVAILABLE");
});
