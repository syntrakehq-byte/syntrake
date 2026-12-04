import assert from "node:assert/strict";
import { isPortfolioObservationReady, makeImportPool } from "../investing-core/server/importPreviewRuntime";
import { assertPreviewImportCatalogReady } from "../investing-core/server/verifyPreviewImportCatalog";
import { createDynamicMarketGateway } from "../market-data-core/dynamicMarketGateway";
import { isPersonalMarketReady } from "../market-data-core/personalMarketGate";
import { readMarketDataForCoreConsumer } from "../market-data-core/consumerMarketService";
import { MarketDataError } from "../market-data-core/identity";
import { observeDeclaredCash } from "../investing-core/portfolio/declaredCashObservation";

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
  const core = createDynamicMarketGateway({ env });
  const batch = await readMarketDataForCoreConsumer({
    consumer: "INVESTING", interval: "1day",
    instruments: [{ kind: "FX", symbol: "USD/EUR", currency: "EUR", mic: null, name: "USD/EUR" }],
  }, {
    async readInstrument(instrument) {
      try { return await core.readInstrument(instrument); }
      catch (error) {
        console.error("IC1_PREVIEW_MARKET_READ_FAILED", error instanceof MarketDataError ? error.code : "UNCLASSIFIED");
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

}
main().catch((error: unknown) => {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  console.error("IC1_PREVIEW_DB_CHECK_FAILED", stage, /^[A-Z0-9_]{3,48}$/.test(code) ? code : "UNCLASSIFIED");
  process.exitCode = 1;
});
