import { NEWS_EXPANSION_CANDIDATES_V1 } from "../news-core/globalNewsExpansionCatalog";
import { fetchAndParseRegisteredSource } from "../news-core/globalNewsCollector";

// Read-only live transport/parser probe: no database writes or secrets.
async function main() {
  let pass = 0;
  for (let offset = 0; offset < NEWS_EXPANSION_CANDIDATES_V1.length; offset += 3) {
    await Promise.all(NEWS_EXPANSION_CANDIDATES_V1.slice(offset, offset + 3).map(async source => {
      try {
        const items = await fetchAndParseRegisteredSource(source, AbortSignal.timeout(22000));
        const status = items.length > 0 ? "PASS_FETCH" : "EMPTY_UNPROVEN";
        if (items.length) pass++;
        console.log("NEWS_EXPANSION_PROBE " + JSON.stringify({ sourceId: source.sourceId, status, items: items.length }));
      } catch (error) {
        const raw = error instanceof Error ? error.message : "";
        console.log("NEWS_EXPANSION_PROBE " + JSON.stringify({ sourceId: source.sourceId, status: "FAIL", error: /^(GLOBAL_NEWS|NEWS_SOURCE|NEWS_FEED)_[A-Z0-9_]{3,100}$/.test(raw) ? raw : "TRANSPORT_OR_PARSER_FAILED" }));
      }
    }));
  }
  console.log("NEWS_EXPANSION_TOTAL " + JSON.stringify({ candidates: NEWS_EXPANSION_CANDIDATES_V1.length, passFetch: pass, notProven: NEWS_EXPANSION_CANDIDATES_V1.length - pass }));
}
main().catch(() => { console.error("NEWS_EXPANSION_PROBE_FAILED"); process.exitCode = 1; });
