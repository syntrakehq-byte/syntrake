import { createGlobalNewsRegistry, type GlobalNewsRegistryEntry } from "./globalNewsRegistry";

// Publisher-declared endpoints are not proof of ingestion or a licence.
type Candidate = Readonly<{ sourceId: string; publisher: string; category: GlobalNewsRegistryEntry["category"]; geo: string; endpoint: string; directory: string; allowedArticleHosts: readonly string[] }>;
export const NEWS_EXPANSION_CATALOG_V1: readonly Candidate[] = Object.freeze([
  {
    "sourceId": "us-edgar-financial-filings",
    "publisher": "SEC EDGAR financial filings",
    "category": "REGULATOR",
    "geo": "US",
    "endpoint": "https://www.sec.gov/Archives/edgar/usgaap.rss.xml",
    "directory": "https://www.sec.gov/data-research/structured-data/structured-disclosure-rss-feeds",
    "allowedArticleHosts": [
      "www.sec.gov",
      "sec.gov"
    ]
  },
  {
    "sourceId": "us-edgar-fund-filings",
    "publisher": "SEC EDGAR fund filings",
    "category": "REGULATOR",
    "geo": "US",
    "endpoint": "https://www.sec.gov/Archives/edgar/xbrl-rr.rss.xml",
    "directory": "https://www.sec.gov/data-research/structured-data/structured-disclosure-rss-feeds",
    "allowedArticleHosts": [
      "www.sec.gov",
      "sec.gov"
    ]
  },
  {
    "sourceId": "us-eia-energy",
    "publisher": "EIA Today in Energy",
    "category": "GOVERNMENT",
    "geo": "US",
    "endpoint": "https://www.eia.gov/rss/todayinenergy.xml",
    "directory": "https://www.eia.gov/tools/rssfeeds/",
    "allowedArticleHosts": [
      "www.eia.gov"
    ]
  },
  {
    "sourceId": "us-eia-press",
    "publisher": "EIA press releases",
    "category": "GOVERNMENT",
    "geo": "US",
    "endpoint": "https://www.eia.gov/rss/press_rss.xml",
    "directory": "https://www.eia.gov/tools/rssfeeds/",
    "allowedArticleHosts": [
      "www.eia.gov"
    ]
  },
  {
    "sourceId": "us-ftc-competition",
    "publisher": "FTC competition",
    "category": "REGULATOR",
    "geo": "US",
    "endpoint": "https://www.ftc.gov/feeds/press-release-competition.xml",
    "directory": "https://www.ftc.gov/news-events/stay-connected/ftc-rss-feeds",
    "allowedArticleHosts": [
      "www.ftc.gov"
    ]
  },
  {
    "sourceId": "us-ftc-consumer",
    "publisher": "FTC consumer protection",
    "category": "REGULATOR",
    "geo": "US",
    "endpoint": "https://www.ftc.gov/feeds/press-release-consumer-protection.xml",
    "directory": "https://www.ftc.gov/news-events/stay-connected/ftc-rss-feeds",
    "allowedArticleHosts": [
      "www.ftc.gov"
    ]
  },
  {
    "sourceId": "us-ftc-hsr",
    "publisher": "FTC merger early termination notices",
    "category": "REGULATOR",
    "geo": "US",
    "endpoint": "https://www.ftc.gov/feeds/hsr-early-termination-notices.xml",
    "directory": "https://www.ftc.gov/news-events/stay-connected/ftc-rss-feeds",
    "allowedArticleHosts": [
      "www.ftc.gov"
    ]
  },
  {
    "sourceId": "jp-boj-news",
    "publisher": "Bank of Japan",
    "category": "CENTRAL_BANK",
    "geo": "JP",
    "endpoint": "https://www.boj.or.jp/en/rss/whatsnew.xml",
    "directory": "https://www.boj.or.jp/en/whatsnew/index.htm",
    "allowedArticleHosts": [
      "www.boj.or.jp"
    ]
  },
  {
    "sourceId": "eu-ecb-blog",
    "publisher": "ECB blog",
    "category": "CENTRAL_BANK",
    "geo": "EU",
    "endpoint": "https://www.ecb.europa.eu/rss/blog.html",
    "directory": "https://www.ecb.europa.eu/home/html/rss.es.html",
    "allowedArticleHosts": [
      "www.ecb.europa.eu"
    ]
  },
  {
    "sourceId": "eu-ecb-operations",
    "publisher": "ECB market operations",
    "category": "CENTRAL_BANK",
    "geo": "EU",
    "endpoint": "https://www.ecb.europa.eu/rss/operations.html",
    "directory": "https://www.ecb.europa.eu/home/html/rss.es.html",
    "allowedArticleHosts": [
      "www.ecb.europa.eu"
    ]
  },
  {
    "sourceId": "us-fed-speeches",
    "publisher": "Federal Reserve speeches and testimony",
    "category": "CENTRAL_BANK",
    "geo": "US",
    "endpoint": "https://www.federalreserve.gov/feeds/speeches_and_testimony.xml",
    "directory": "https://www.federalreserve.gov/feeds/feeds.htm",
    "allowedArticleHosts": [
      "www.federalreserve.gov"
    ]
  },
  {
    "sourceId": "eu-eurostat-updates",
    "publisher": "Eurostat statistical releases",
    "category": "GOVERNMENT",
    "geo": "EU",
    "endpoint": "https://ec.europa.eu/eurostat/api/dissemination/catalogue/rss/en/statistics-update.rss",
    "directory": "https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-getting-started/catalogue-api",
    "allowedArticleHosts": [
      "ec.europa.eu"
    ]
  },
  {
    "sourceId": "ww-bis-statistics",
    "publisher": "BIS statistical releases",
    "category": "CENTRAL_BANK",
    "geo": "WW",
    "endpoint": "https://data.bis.org/feed.xml",
    "directory": "https://data.bis.org/help/tools",
    "allowedArticleHosts": [
      "data.bis.org",
      "www.bis.org",
      "bis.org"
    ]
  },
  {
    "sourceId": "au-apple-newsroom",
    "publisher": "Apple Newsroom Australia",
    "category": "CORPORATE",
    "geo": "AU",
    "endpoint": "https://www.apple.com/au/newsroom/rss-feed.rss",
    "directory": "https://www.apple.com/au/rss/",
    "allowedArticleHosts": [
      "www.apple.com"
    ]
  },
  {
    "sourceId": "us-nvidia-press",
    "publisher": "NVIDIA press releases",
    "category": "CORPORATE",
    "geo": "US",
    "endpoint": "https://nvidianews.nvidia.com/cats/press_release.xml",
    "directory": "https://investor.nvidia.com/investor-resources/rss/default.aspx",
    "allowedArticleHosts": [
      "nvidianews.nvidia.com",
      "investor.nvidia.com",
      "www.nvidia.com"
    ]
  },
  {
    "sourceId": "eu-toyota-newsroom",
    "publisher": "Toyota Europe newsroom",
    "category": "CORPORATE",
    "geo": "EU",
    "endpoint": "https://newsroom.toyota.eu/feed/en",
    "directory": "https://newsroom.toyota.eu/?h=1",
    "allowedArticleHosts": [
      "newsroom.toyota.eu"
    ]
  },
  {
    "sourceId": "us-amd-ir",
    "publisher": "AMD investor relations",
    "category": "CORPORATE",
    "geo": "US",
    "endpoint": "https://ir.amd.com/news-events/press-releases/rss",
    "directory": "https://ir.amd.com/news-events/press-releases",
    "allowedArticleHosts": [
      "ir.amd.com",
      "www.amd.com"
    ]
  },
  {
    "sourceId": "us-coca-cola-ir",
    "publisher": "Coca-Cola investor relations",
    "category": "CORPORATE",
    "geo": "US",
    "endpoint": "https://investors.coca-colacompany.com/news-events/press-releases/rss",
    "directory": "https://investors.coca-colacompany.com/news-events/press-releases",
    "allowedArticleHosts": [
      "investors.coca-colacompany.com",
      "www.coca-colacompany.com"
    ]
  },
  {
    "sourceId": "us-boeing-ir",
    "publisher": "Boeing investor relations",
    "category": "CORPORATE",
    "geo": "US",
    "endpoint": "https://investors.boeing.com/rss/pressrelease.aspx",
    "directory": "https://investors.boeing.com/investors/rss-feeds/default.aspx",
    "allowedArticleHosts": [
      "investors.boeing.com",
      "boeing.mediaroom.com",
      "www.boeing.com"
    ]
  },
  {
    "sourceId": "us-usda-nass",
    "publisher": "USDA agricultural statistics news",
    "category": "GOVERNMENT",
    "geo": "US",
    "endpoint": "https://www.nass.usda.gov/rss/news.xml",
    "directory": "https://data.nass.usda.gov/Newsroom/Syndication/News/index.php",
    "allowedArticleHosts": [
      "www.nass.usda.gov",
      "data.nass.usda.gov",
      "nass.usda.gov"
    ]
  }
]);
export const NEWS_EXPANSION_CANDIDATES_V1 = createGlobalNewsRegistry(NEWS_EXPANSION_CATALOG_V1.map(row => ({
  registryVersion: "1.0", sourceId: row.sourceId, publisherId: row.sourceId,
  publisher: row.publisher, category: row.category, geoScope: [row.geo],
  sourceType: "RSS_2", endpoint: row.endpoint, allowedArticleHosts: row.allowedArticleHosts,
  rightsPolicyId: "additional-source-metadata-reviewed-v1",
  updatePolicy: { minIntervalSeconds: 900, maxItemsPerCycle: 200 },
  storagePolicy: { content: "METADATA_ONLY", retentionDays: 30, presentation: "RESTRICTED" },
  status: "DISABLED", checkpointScope: row.sourceId + ":expansion:v1",
}))).entries;

/** Operator approval requires real transport/parser/persistence receipts and
 * publisher rights review. Never accept arbitrary URLs or wildcard approval. */
export function resolveApprovedNewsExpansionV1(raw: string | undefined): readonly GlobalNewsRegistryEntry[] {
  if (!raw?.trim()) return [];
  const ids = raw.split(",").map(value => value.trim());
  if (new Set(ids).size !== ids.length || ids.some(id => !NEWS_EXPANSION_CANDIDATES_V1.some(row => row.sourceId === id))) throw new Error("NEWS_EXPANSION_APPROVAL_INVALID");
  return createGlobalNewsRegistry(NEWS_EXPANSION_CANDIDATES_V1.filter(row => ids.includes(row.sourceId)).map(row => ({ ...row, status: "ACTIVE" }))).entries;
}
