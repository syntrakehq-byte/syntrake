import assert from "node:assert/strict";
import { readNewsN5ForSite } from "../news-core/siteNewsN5";
import { resolveDailyNewsSourcesV1 } from "../news-core/globalNewsOfficialSources";
import { readInvestingNewsV1, readTradingNewsV1, readEngineNewsEvidenceV1, readEngineNewsHealthV1 } from "../news-core/engineNewsReader";
import { refreshPersistedSiteNews } from "../news-core/siteNewsManualRefresh";
import { createDynamicMarketGateway, type DynamicMarketCandidate, type DynamicMarketHistory } from "../market-data-core/dynamicMarketGateway";
import { handleMachineMarketCore } from "../market-data-core/machineMarketCore";
import { isPersonalMarketReady } from "../market-data-core/personalMarketGate";
import type { MarketConsumerInstrument, MarketConsumerQuotesResponse } from "../market-data-core/consumerMarketService";

// A real provider smoke through the same authenticated machine handler. No
// Clerk session is synthesized; this is a build-stage service-boundary check.
async function verifyMarketAcceptance(): Promise<void> {
  const env = process.env;
  assert.ok(isPersonalMarketReady(env), "MARKET_PRODUCTION_GATE_NOT_READY");
  const token = env.SYNTRAKE_MARKET_INTERNAL_TOKEN;
  assert.ok(token && env.SYNTRAKE_MARKET_INTERNAL_MODE === "enabled", "MARKET_PRODUCTION_MACHINE_GATE_NOT_READY");
  const core = createDynamicMarketGateway({ env });
  const invoke = (body: object, authorized = true) => handleMachineMarketCore(new Request("https://syntrake.invalid/api/internal/market-core", {
    method: "POST", headers: { "content-type": "application/json", ...(authorized ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body),
  }), env, core);
  assert.equal((await invoke({ operation: "discover", query: "MSFT" }, false)).status, 404, "MARKET_PRODUCTION_UNAUTHORIZED_NOT_REJECTED");
  const instruments: MarketConsumerInstrument[] = [];
  for (const [symbol, kind, currency, mics] of [
    ["MSFT", "EQUITY", "USD", ["XNGS", "XNAS"]],
    ["SPY", "ETF", "USD", ["ARCX", "XNYS"]],
    ["USD/EUR", "FX", "EUR", [null]],
  ] as const) {
    const response = await invoke({ operation: "discover", query: symbol });
    assert.equal(response.status, 200, "MARKET_PRODUCTION_DISCOVERY_UNAVAILABLE");
    const result = await response.json() as { candidates?: readonly DynamicMarketCandidate[] };
    const candidate = result.candidates?.find(row => row.symbol === symbol && row.kind === kind && row.currency === currency && (mics as readonly (string | null)[]).includes(row.mic));
    assert.ok(candidate, "MARKET_PRODUCTION_INSTRUMENT_UNRESOLVED");
    instruments.push({ kind: candidate.kind, symbol: candidate.symbol, mic: candidate.mic, currency: candidate.currency, name: candidate.name });
  }
  const response = await invoke({ operation: "quotes", consumer: "INVESTING", interval: "1day", instruments });
  assert.equal(response.status, 200, "MARKET_PRODUCTION_QUOTES_HTTP_UNAVAILABLE");
  const quotes = await response.json() as MarketConsumerQuotesResponse;
  assert.equal(quotes.status, "AVAILABLE", "MARKET_PRODUCTION_QUOTES_UNAVAILABLE");
  assert.equal(quotes.results.length, 3, "MARKET_PRODUCTION_QUOTES_INCOMPLETE");
  assert.ok(quotes.results.every(row => row.data?.provider === "TWELVE_DATA" && row.data.priceType === "DAILY_CLOSE"), "MARKET_PRODUCTION_PROVIDER_UNPROVEN");
  const endDate = quotes.results[0].data!.marketDate;
  const startDate = new Date(Date.parse(endDate + "T00:00:00Z") - 7 * 86400000).toISOString().slice(0, 10);
  const historyResponse = await invoke({ operation: "history", instrument: instruments[0], startDate, endDate });
  assert.equal(historyResponse.status, 200, "MARKET_PRODUCTION_HISTORY_HTTP_UNAVAILABLE");
  const history = await historyResponse.json() as DynamicMarketHistory;
  assert.ok(history.status === "AVAILABLE" && history.provider === "TWELVE_DATA" && history.candles.length > 0, "MARKET_PRODUCTION_HISTORY_UNAVAILABLE");
  console.log("MARKET_PRODUCTION_ACCEPTANCE_PASS", { instruments: instruments.length, marketDates: quotes.results.map(row => row.data!.marketDate), historyBars: history.candles.length });
}


// Read-only deployment gate on configured N5 builds. Production bootstrap
// requires an explicit exact-SHA pin; ordinary builds never collect or write.
// This invokes the restricted server collection service, not Clerk.
async function main(): Promise<void> {
  const production = process.env.VERCEL_ENV === "production";
  if ((!production && process.env.VERCEL_ENV !== "preview") || process.env.NEWS_SITE_READ_MODE !== "N5") return;
  const productionPin = process.env.NEWS_PRODUCTION_ACCEPTANCE_SHA;
  const productionAcceptance = Boolean(production && productionPin && /^[a-f0-9]{40}$/.test(productionPin) && productionPin === process.env.VERCEL_GIT_COMMIT_SHA);
  const sourceIds = resolveDailyNewsSourcesV1(process.env.NEWS_ADDITIONAL_SOURCE_IDS).map(source => source.sourceId);
  if (productionAcceptance) {
    await verifyMarketAcceptance();
    const ids = (process.env.NEWS_MANUAL_REFRESH_USER_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean);
    assert.equal(ids.length, 1, "NEWS_PRODUCTION_OPERATOR_ALLOWLIST_REQUIRED");
    for (let pass = 0; pass < 4; pass++) {
      const result = await refreshPersistedSiteNews(ids[0]);
      assert.notEqual(result.status, "UNAVAILABLE", "NEWS_PRODUCTION_COLLECTION_UNAVAILABLE");
      console.log("NEWS_PRODUCTION_COLLECTION_RECEIPT", { pass, status: result.status, sources: result.sources });
      const health = await readEngineNewsHealthV1("INVESTING");
      if (sourceIds.every(id => health.sources.some(source => source.source_id === id && source.effective_health === "HEALTHY"))) break;
    }
    const result = await refreshPersistedSiteNews(ids[0], "PRODUCTION_FACTUAL_ACCEPTANCE");
    assert.notEqual(result.status, "UNAVAILABLE", "NEWS_PRODUCTION_FACTUAL_ACCEPTANCE_UNAVAILABLE");
    console.log("NEWS_PRODUCTION_FACTUAL_ACCEPTANCE", { status: result.status });
  }
  const rows = await readNewsN5ForSite({
    connectionString: process.env.NEWS_READER_DATABASE_URL ?? "",
    tlsCaPem: process.env.NEWS_READER_CA_PEM ?? "",
    sourceIds,
  });
  assert.ok(rows.length, "NEWS_PREVIEW_N5_EMPTY");
  console.log("NEWS_PREVIEW_N5_READ_PASS", { publications: rows.length, sourcesWithResults: new Set(rows.map(row => row.sourceId)).size });

  const secPin = process.env.NEWS_SEC_PREVIEW_TEST_SHA;
  if (!production && secPin && /^[a-f0-9]{40}$/.test(secPin) &&
      secPin === process.env.VERCEL_GIT_COMMIT_SHA &&
      secPin === process.env.SYNTRAKE_REGISTRY_READER_APPROVED_SHA &&
      process.env.VERCEL_GIT_COMMIT_REF === "fix/investing-consolidation-20261206" &&
      process.env.SYNTRAKE_REGISTRY_PREVIEW_PROJECT_REF === "gehlmcjctcfdbtzlyswm") {
    const ids = (process.env.NEWS_MANUAL_REFRESH_USER_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean);
    assert.equal(ids.length, 1, "NEWS_PREVIEW_OPERATOR_ALLOWLIST_REQUIRED");
    const result = await refreshPersistedSiteNews(ids[0], "SITE", true);
    const sec = result.sources.find(source => source.sourceId === "sec-edgar");
    console.log("NEWS_SEC_PREVIEW_RECEIPT", JSON.stringify(sec ?? {status:result.status}));
    const readback=await readInvestingNewsV1({asOf:new Date().toISOString(),publications:{sort:"RECENT",limit:10,filters:{sourceIds:["sec-edgar"]}},events:{limit:1}});
    const filings=readback.publications.news.data.filter(p=>p.sourceId==="sec-edgar");
    console.log("NEWS_SEC_INVESTING_READBACK",filings.length);
    assert.ok(filings.length>0,"NEWS_SEC_INVESTING_READ_UNPROVEN");
    assert.ok(sec && sec.status !== "ERROR" && sec.status !== "DEADLINE", "NEWS_SEC_COLLECTION_UNPROVEN");
  }
  const pin = process.env.NEWS_PREVIEW_ACCEPTANCE_REFRESH_SHA;
  if (!production && pin && /^[a-f0-9]{40}$/.test(pin) && pin === process.env.VERCEL_GIT_COMMIT_SHA) {
    const ids = (process.env.NEWS_MANUAL_REFRESH_USER_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean);
    assert.equal(ids.length, 1, "NEWS_PREVIEW_OPERATOR_ALLOWLIST_REQUIRED");
    const result = await refreshPersistedSiteNews(ids[0], "PREVIEW_FACTUAL_ACCEPTANCE");
    console.log("NEWS_PREVIEW_FACTUAL_ACCEPTANCE_RESULT", { status: result.status });
    assert.notEqual(result.status, "UNAVAILABLE", "NEWS_PREVIEW_FACTUAL_ACCEPTANCE_UNAVAILABLE");
  }
  const asOf = new Date().toISOString();
  const input = { asOf, publications: { sort: "RECENT" as const, limit: 100, filters: { sourceIds } }, events: { limit: 100 } };
  const investing = await readInvestingNewsV1(input);
  const trading = await readTradingNewsV1(input);
  for (const [consumer, result] of [["INVESTING", investing], ["TRADING", trading]] as const) {
    assert.equal(result.status, "AVAILABLE", "NEWS_PREVIEW_CONSUMER_UNAVAILABLE");
    assert.ok(result.publications.news.data.length, "NEWS_PREVIEW_CONSUMER_PUBLICATIONS_EMPTY");
    assert.ok(result.events.news.data.length, "NEWS_PREVIEW_CONSUMER_FACTS_EMPTY");
    assert.ok(result.events.news.data.some(row => "category" in row && row.category === "CENTRAL_BANK_DECISION"), "NEWS_PREVIEW_RATE_EVIDENCE_MISSING");
    const event = result.events.news.data[0] as Record<string, unknown>;
    assert.equal(typeof event.factEventId, "string", "NEWS_PREVIEW_FACT_ID_MISSING");
    const evidence = await readEngineNewsEvidenceV1(consumer, { asOf, eventId: String(event.factEventId) });
    assert.equal(evidence.status, "AVAILABLE", "NEWS_PREVIEW_EVIDENCE_UNAVAILABLE");
    assert.ok(evidence.data.length, "NEWS_PREVIEW_EVIDENCE_EMPTY");
    const health = await readEngineNewsHealthV1(consumer);
    assert.ok(sourceIds.every(id => health.sources.some(source => source.source_id === id)), "NEWS_PREVIEW_SOURCE_HEALTH_MISSING");
    if (production) assert.ok(sourceIds.every(id => health.sources.some(source => source.source_id === id && source.health === "HEALTHY" && source.last_success_at)), "NEWS_PRODUCTION_SOURCE_COLLECTION_NOT_PROVEN");
    if (productionAcceptance) assert.ok(sourceIds.every(id => health.sources.some(source => source.source_id === id && source.effective_health === "HEALTHY")), "NEWS_PRODUCTION_FRESH_COLLECTION_NOT_PROVEN");
    console.log("NEWS_PREVIEW_CONSUMER_PASS", { consumer, publications: result.publications.news.data.length, facts: result.events.news.data.length, evidence: evidence.data.length, sources: health.sources.length });
  }
  assert.deepEqual(investing.publications.news.data, trading.publications.news.data, "NEWS_PREVIEW_CONSUMER_PUBLICATION_DIVERGENCE");
  assert.deepEqual(investing.events.news.data, trading.events.news.data, "NEWS_PREVIEW_CONSUMER_FACT_DIVERGENCE");
  console.log("NEWS_PREVIEW_CONSUMER_PARITY_PASS");
  if (productionAcceptance) {
    // Per-source receipts cannot be inferred from a global first page.
    for (const sourceId of sourceIds) {
      const sample = await readInvestingNewsV1({ asOf, publications: { sort: "RECENT", limit: 1, filters: { sourceIds: [sourceId] } }, events: { limit: 1 } });
      assert.ok(sample.status === "AVAILABLE" && sample.publications.news.data.length === 1 && sample.publications.news.data[0].sourceId === sourceId, "NEWS_PRODUCTION_SOURCE_READBACK_UNPROVEN");
      console.log("NEWS_PRODUCTION_SOURCE_READBACK_PASS", { sourceId });
    }
  }
}
main().catch((error: unknown) => {
  // Log only a controlled error code, not a stack, connection URL or raw payload.
  const message = error instanceof Error ? error.message : "";
  const code = /^(NEWS|MARKET)_[A-Z0-9_]+$/.test(message) ? message : "NEWS_PREVIEW_READ_FAILED";
  console.error(code);
  process.exitCode = 1;
});
