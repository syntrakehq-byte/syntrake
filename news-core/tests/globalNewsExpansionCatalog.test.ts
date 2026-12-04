import assert from "node:assert/strict";
import test from "node:test";
import { NEWS_EXPANSION_CATALOG_V1, NEWS_EXPANSION_CANDIDATES_V1, resolveApprovedNewsExpansionV1 } from "../globalNewsExpansionCatalog";
import { NEWS_OFFICIAL_PLUS_DAILY_NEWS_V1, resolveDailyNewsSourcesV1, resolveGlobalNewsWorkerSources } from "../globalNewsOfficialSources";
import { globalItemsToNewsBatch } from "../globalNewsPersistence";
import { parseRssNewsFeed } from "../globalNewsXml";

test("20 distinct disabled candidates; default remains ten", () => {
  assert.equal(NEWS_EXPANSION_CANDIDATES_V1.length, 20);
  assert.equal(new Set(NEWS_EXPANSION_CANDIDATES_V1.map(row => row.endpoint)).size, 20);
  assert.ok(NEWS_EXPANSION_CANDIDATES_V1.every(row => row.status === "DISABLED" && row.storagePolicy.content === "METADATA_ONLY"));
  assert.ok(NEWS_EXPANSION_CATALOG_V1.every(row => new URL(row.directory).protocol === "https:"));
  assert.deepEqual(resolveDailyNewsSourcesV1(), NEWS_OFFICIAL_PLUS_DAILY_NEWS_V1);
  assert.equal(resolveDailyNewsSourcesV1(NEWS_EXPANSION_CANDIDATES_V1.map(row => row.sourceId).join(",")).length, 30);
});
test("approval shared across site and worker; unknown, wildcard or duplicate rejected", () => {
  const ids = "us-edgar-financial-filings,us-amd-ir";
  const approved = resolveApprovedNewsExpansionV1(ids);
  assert.equal(approved.length, 2);
  assert.ok(approved.every(row => row.status === "ACTIVE" && row.storagePolicy.presentation === "RESTRICTED"));
  assert.deepEqual(resolveGlobalNewsWorkerSources({ profile: "official-plus-daily-news-v1", approvedSourceIds: ids }), resolveDailyNewsSourcesV1(ids));
  for (const raw of ["*", "us-edgar-financial-filings,us-edgar-financial-filings", "https://example.com/feed", "unknown", "us-amd-ir,"]) assert.throws(() => resolveApprovedNewsExpansionV1(raw), /NEWS_EXPANSION_APPROVAL_INVALID/);
});
test("corporate candidate uses existing parser and persistence; body not stored", () => {
  const [source] = resolveApprovedNewsExpansionV1("us-amd-ir");
  const xml = '<rss version="2.0"><channel><item><guid>test-1</guid><title>Quarterly results</title><link>https://ir.amd.com/news-events/test</link><description>unlicensed full text must not persist</description><pubDate>Wed, 02 Dec 2026 15:00:00 GMT</pubDate></item></channel></rss>';
  const items = parseRssNewsFeed(source, xml, "2026-12-03T00:00:00Z");
  const batch = globalItemsToNewsBatch(source, items);
  assert.equal(batch.publications.length, 1);
  assert.equal(batch.publications[0].contentExcerpt, null);
  assert.equal(batch.publications[0].title, "Quarterly results");
  assert.throws(() => parseRssNewsFeed(source, xml.replace("ir.amd.com", "example.com"), "2026-12-03T00:00:00Z"), /GLOBAL_NEWS_ITEM_INVALID/);
});
