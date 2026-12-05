import assert from "node:assert/strict";
import { isPortfolioObservationReady, makeImportPool } from "../investing-core/server/importPreviewRuntime";
import { assertPreviewImportCatalogReady } from "../investing-core/server/verifyPreviewImportCatalog";
import { createDynamicMarketGateway } from "../market-data-core/dynamicMarketGateway";
import { isPersonalMarketReady } from "../market-data-core/personalMarketGate";
import { readMarketDataForCoreConsumer } from "../market-data-core/consumerMarketService";
import { MarketDataError } from "../market-data-core/identity";
import { observeDeclaredCash } from "../investing-core/portfolio/declaredCashObservation";
import {readIntegratedPublicResearch} from "../investing-core/server/integratedResearchPreview";

import { readInvestingNewsV1, readEngineNewsEvidenceV1 } from "../news-core/engineNewsReader";

let stage = "config";
async function main() {
  const env = process.env;
  if (env.VERCEL_ENV !== "preview" || !env.INVESTING_OBSERVATION_APPROVED_SHA ||
      env.INVESTING_OBSERVATION_APPROVED_SHA !== env.VERCEL_GIT_COMMIT_SHA) return;
  assert.ok(isPortfolioObservationReady(env), "IC1_PREVIEW_CONFIG_INCOMPLETE");
  const pool = makeImportPool(env);
  try {
    stage = "connection";
    const { rows } = await pool.query(
      "select session_user as login, current_user as active");
    stage = "identity";
    assert.equal(rows.length, 1);
    assert.equal(rows[0].login, "investing_import_preview_login");
    assert.equal(rows[0].active, rows[0].login);
    stage = "catalog";
    await assertPreviewImportCatalogReady(pool);
    stage = "receipt-rights";
    const db = await pool.connect();
    try {
      await db.query("begin read only");
      await db.query("set local role investing_import_writer");
      const rights = await db.query(
        "select has_table_privilege(current_user,'investing.observation_receipts','INSERT') as append," +
        " has_table_privilege(current_user,'investing.observation_receipts','UPDATE,DELETE') as rewrite," +
        " has_table_privilege(current_user,'investing.ledger_entries','INSERT,UPDATE,DELETE') as book");
      assert.deepEqual(rights.rows, [{append:true,rewrite:false,book:false}]);
      await db.query("select snapshot_id from investing.observation_receipts limit 0");
    } finally { await db.query("rollback").finally(() => db.release()); }
    console.log("IC1_PREVIEW_TLS_LOGIN_CATALOG_PASS", env.VERCEL_GIT_COMMIT_SHA);
  } finally { await pool.end(); }

  // Probe the same provider/consumer/decimal conversion path as the owned receipt.
  // Synthetic 1 USD is an arithmetic fixture only: never write a user receipt.
  stage = "market-config";
  console.log("IC1_PREVIEW_MARKET_CONFIG", {
    approvedShaMatches: env.SYNTRAKE_MARKET_APPROVED_SHA === env.VERCEL_GIT_COMMIT_SHA,
    providerKeyPresent: Boolean(env.SYNTRAKE_TWELVE_DATA_API_KEY),
    ready: isPersonalMarketReady(env),
  });
  assert.ok(isPersonalMarketReady(env), "IC1_PREVIEW_MARKET_GATE_NOT_READY");
  stage = "market-fx";
  const core = createDynamicMarketGateway({ env, transport: async (url, init) => {
    const response = await fetch(url, init);
    // Inspect only the bounded, non-secret shape of this single fixed FX request.
    // No raw provider text, prices, URLs, headers or credentials in build logs.
    try {
      const reader = response.clone().body?.getReader();
      if (reader) {
        const decoder = new TextDecoder();
        let size = 0, raw = "";
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > 512000) { void reader.cancel(); throw new Error("OVERSIZE"); }
            raw += decoder.decode(chunk.value, {stream:true});
          }
          raw += decoder.decode();
        } finally { reader.releaseLock(); }
        const body = JSON.parse(raw);
        const meta = body?.meta;
        const values = Array.isArray(body?.values) ? body.values : [];
        const shape = (v: unknown) => v == null ? "missing" : typeof v;
        const decimal = (v: unknown) => typeof v === "string" && /^(?:0|[1-9][0-9]{0,17})(?:[.][0-9]{1,12})?$/.test(v);
        const safeDate = (v: unknown) => typeof v === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v) ? v : "INVALID";
        const boundsValid = (v: Record<string,unknown>) => {
          if (!["open","high","low","close"].every(k=>decimal(v?.[k]))) return false;
          const amount = (x: unknown) => {const [w,f=""] = String(x).split(".");return BigInt(w)*1000000000000n+BigInt(f.padEnd(12,"0"));};
          const [o,h,l,c] = ["open","high","low","close"].map(k=>amount(v[k]));
          return l>0n && o>=l && o<=h && c>=l && c<=h;
        };
        console.log("IC1_PREVIEW_FX_RESPONSE_SHAPE", {
          http:response.status, ok:body?.status === "ok",
          symbolMatches:meta?.symbol === "USD/EUR", intervalMatches:meta?.interval === "1day",
          currency:meta?.currency == null ? "missing" : meta.currency === "USD" ? "base" : meta.currency === "EUR" ? "quote" : "other",
          type:meta?.type === "Physical Currency" ? "physical" : meta?.type === "Forex" ? "forex" : shape(meta?.type),
          timezone:meta?.exchange_timezone == null ? "missing" : typeof meta.exchange_timezone === "string" && ["UTC","Etc/UTC","America/New_York"].includes(meta.exchange_timezone) ? meta.exchange_timezone : "other",
          count:values.length, bars:values.slice(0,2).map((v: Record<string,unknown>)=>({
            date:safeDate(v?.datetime), ohlcStrings:["open","high","low","close"].every(k=>decimal(v?.[k])),
            boundsValid:boundsValid(v), fields:["open","high","low","close"].map(k=>({type:shape(v?.[k]), valid:decimal(v?.[k])})),
            dateType:shape(v?.datetime), volume:shape(v?.volume),
          })),
        });
      }
    } catch { console.log("IC1_PREVIEW_FX_RESPONSE_SHAPE_UNAVAILABLE"); }
    return response;
  } });
  const batch = await readMarketDataForCoreConsumer({
    consumer: "INVESTING", interval: "1day",
    instruments: [{ kind: "FX", symbol: "USD/EUR", currency: "EUR", mic: null, name: "USD/EUR" }],
  }, {
    async readInstrument(instrument) {
      try { return await core.readInstrument(instrument); }
      catch (error) {
        console.error("IC1_PREVIEW_MARKET_READ_FAILED", error instanceof MarketDataError ? error.code : "UNCLASSIFIED",
          error instanceof MarketDataError && /^(FX_META_(BODY|SYMBOL|INTERVAL|CURRENCY|TIMEZONE|TYPE)|DAILY_CLOSE_NOT_RECENT_OR_COMPLETE)$/.test(error.transportDiagnostic ?? "") ? error.transportDiagnostic : null);
        throw error;
      }
    },
  });
  assert.equal(batch.status, "AVAILABLE", "IC1_PREVIEW_MARKET_FX_UNAVAILABLE");
  const quote = batch.results[0]?.data;
  assert.ok(quote && quote.provider === "TWELVE_DATA", "IC1_PREVIEW_MARKET_PROVIDER_UNPROVEN");
  const conversion = observeDeclaredCash({currency:"USD",minor:100n}, "EUR", new Date().toISOString(), quote);
  assert.equal(conversion.status, "INDICATIVE", "IC1_PREVIEW_FX_CONVERSION_UNAVAILABLE");
  console.log("IC1_PREVIEW_FX_PASS", { provider: quote.provider, marketDate: quote.marketDate, conversion: conversion.status });

  stage = "news";
  const asOf = new Date().toISOString();
  const page = await readInvestingNewsV1({ asOf, publications: { limit: 20 }, events: { limit: 20 } });
  assert.equal(page.publications.consumer, "INVESTING");
  assert.equal(page.events.consumer, "INVESTING");
  assert.equal(page.asOf, asOf);
  assert.equal(page.publications.news.status, "AVAILABLE");
  assert.equal(page.events.news.status, "AVAILABLE");
  assert.ok(page.publications.news.data.length);
  const event = page.events.news.data[0];
  assert.ok(event && "factEventId" in event && typeof event.factEventId === "string");
  stage = "news-evidence";
  const evidence = await readEngineNewsEvidenceV1("INVESTING", { eventId: event.factEventId, asOf });
  assert.equal(evidence.status, "AVAILABLE");
  assert.ok(evidence.data.length);
  console.log("IC1_PREVIEW_NEWS_EVIDENCE_PASS", { sha: env.VERCEL_GIT_COMMIT_SHA, asOf,
    publications: page.publications.news.data.length, facts: page.events.news.data.length,
    evidenceRows: evidence.data.length, paginationComplete: page.paginationComplete });

  // Same public research path as the authenticated Preview. Do not log prices,
  // vendor payloads, identifiers for private holdings, or credentials. A missing
  // exact venue/quote remains an explicit partial result, not a build success claim.
  stage="public-quote-evidence";
  const researchCore=createDynamicMarketGateway({env});
  const research=await readIntegratedPublicResearch(researchCore,researchCore);
  const rows=research.issuers?.map(r=>({ticker:r.ticker,identity:r.identityCorroboration?.status??"UNAVAILABLE",quote:r.indicativeQuote?.status??"UNAVAILABLE",reason:r.indicativeQuote?.reason??null,marketDate:r.indicativeQuote?.quote?.marketDate??null}))??[];
  console.log("IC13_PREVIEW_PUBLIC_QUOTE_EVIDENCE",JSON.stringify({rows,available:rows.filter(r=>r.quote==="INDICATIVE_RESEARCH_QUOTE").length,authority:"NONE"}));
  console.log("IC15_PREVIEW_HISTORY_COVERAGE",JSON.stringify(research.issuers?.map(r=>({ticker:r.ticker,diagnostic:r.historyDiagnostics}))??[]));
  // One bounded general-discovery batch on the next approved Preview only.
  // No repeated background crawl, no raw prices logged or persisted.
  stage="generic-discovery-quote";
  const discovery=await readIntegratedPublicResearch(researchCore,undefined,{mode:"DISCOVERY"});
  const general=discovery.issuers?.map(r=>({ticker:r.ticker,financials:r.status,thesis:r.thesis?.status??null,
   quote:r.indicativeQuote?.status??"UNAVAILABLE",reason:r.indicativeQuote?.reason??null,
   identityBasis:r.indicativeQuote?.status==="INDICATIVE_RESEARCH_QUOTE"?r.indicativeQuote.identityBasis:null,marketDate:r.indicativeQuote?.quote?.marketDate??null}))??[];
  console.log("GENERIC_DISCOVERY_MARKET_RECEIPT",JSON.stringify({universe:discovery.discovery.universeCount,rows:general,authority:"NONE"}));

}
main().catch((error: unknown) => {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  console.error("IC1_PREVIEW_DB_CHECK_FAILED", stage, /^[A-Z0-9_]{3,48}$/.test(code) ? code : "UNCLASSIFIED");
  process.exitCode = 1;
});
