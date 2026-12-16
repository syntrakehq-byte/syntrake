import { createHash, createHmac, timingSafeEqual } from "node:crypto";
type SharedMarketCache = Readonly<{
  read(key: string, kind: "DAILY_QUOTE" | "DAILY_HISTORY"): Promise<unknown | null>;
  write(key: string, kind: "DAILY_QUOTE" | "DAILY_HISTORY", value: unknown): Promise<void>;
}>;
import { CatalogConnectorError } from "./catalogConnector";
import { createTwelveDataCatalogConnector } from "./twelveDataCatalog";
import type { CatalogCandidate } from "./instrumentDiscovery";
import { requirePersonalMarketReady } from "./personalMarketGate";
import { instrumentIdentity, canonicalIdentity, resolveProviderAlias, MarketDataError, type InstrumentIdentity, type InstrumentKind } from "./identity";
import { resolveSecIssuerForListing } from "./secIssuerIdentity";
import type { CanonicalIdentity } from "./canonicalIdentityResolver";
import { fetchPersonalReleaseDailySeries, type DailySeries } from "./twelveData";

type Env = Readonly<Record<string, string | undefined>>;
type Transport = (url: string, init: RequestInit) => Promise<Response>;
type SeriesFetcher = typeof fetchPersonalReleaseDailySeries;
type Selected = Readonly<{
  symbol: string; mic: string | null; currency: string;
  kind: InstrumentKind; name: string; expires: number;
}>;
export type DynamicMarketCandidate = Readonly<{
  name: string; symbol: string; mic: string | null; currency: string;
  kind: InstrumentKind; token: string;
}>;
export type DynamicMarketQuote = Readonly<{
  status: "AVAILABLE"; symbol: string; name: string; mic: string | null;
  currency: string; kind: InstrumentKind; price: string; marketDate: string;
  observedAt: string; provider: "TWELVE_DATA"; interval: "1day";
  priceType: "DAILY_CLOSE"; exchangeTimezone?: string; source: "PROVIDER" | "MEMORY_CACHE" | "SHARED_CACHE";
  providerCalls: 0 | 1;
}>;

export type DynamicMarketHistory = Readonly<{
  status: "AVAILABLE";
  symbol: string; name: string; mic: string | null;
  currency: string; kind: InstrumentKind;
  interval: "1day"; adjustment: "none";
  startDate: string; endDate: string; observedAt: string;
  candles: readonly Readonly<{
    marketDate: string; open: string; high: string; low: string;
    close: string; volume: string | null;
  }>[];
  provider: "TWELVE_DATA";
  source: "PROVIDER" | "MEMORY_CACHE" | "SHARED_CACHE";
  providerCalls: number;
}>;

function sharedKey(kind: "DAILY_QUOTE" | "DAILY_HISTORY", identity: InstrumentIdentity, policy: string, start = "", end = ""): string {
  return createHash("sha256").update(JSON.stringify([
    "TWELVE_DATA", kind, identity.key, policy, "1day", "none", start, end,
  ])).digest("hex");
}

function compatibleQuote(raw: unknown, instrument: InstrumentIdentity, now: number): raw is DynamicMarketQuote {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const q = raw as Partial<DynamicMarketQuote>;
  if (typeof q.exchangeTimezone !== "string" || typeof q.marketDate !== "string") return false;
  try {
    if (!recentCompletedDate(q.marketDate, localMarketDate(now, q.exchangeTimezone))) return false;
  } catch { return false; }
  return q.status === "AVAILABLE" && q.provider === "TWELVE_DATA" &&
    q.priceType === "DAILY_CLOSE" && q.interval === "1day" &&
    q.kind === instrument.kind && q.symbol === instrument.symbol &&
    q.mic === instrument.mic && q.currency === instrument.currency &&
    typeof q.price === "string" && /^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/.test(q.price) &&
    typeof q.marketDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(q.marketDate) &&
    typeof q.observedAt === "string" && Number.isFinite(Date.parse(q.observedAt));
}

function compatibleHistory(raw: unknown, instrument: InstrumentIdentity, start: string, end: string): raw is DynamicMarketHistory {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const h = raw as Partial<DynamicMarketHistory>;
  if (h.status !== "AVAILABLE" || h.provider !== "TWELVE_DATA" ||
      h.kind !== instrument.kind || h.symbol !== instrument.symbol ||
      h.mic !== instrument.mic || h.currency !== instrument.currency ||
      h.interval !== "1day" || h.adjustment !== "none" ||
      h.startDate !== start || h.endDate !== end ||
      typeof h.observedAt !== "string" || !Number.isFinite(Date.parse(h.observedAt)) ||
      !Array.isArray(h.candles) || h.candles.length === 0 || h.candles.length > 2000) return false;
  let prev = "";
  for (const bar of h.candles) {
    if (!bar || typeof bar.marketDate !== "string" || bar.marketDate < start ||
        bar.marketDate > end || bar.marketDate <= prev ||
        !["open","high","low","close"].every(field =>
          typeof bar[field as keyof typeof bar] === "string" &&
          /^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/.test(bar[field as keyof typeof bar] as string))) return false;
    prev = bar.marketDate;
  }
  return true;
}

// Conservative daily-only policy: without a licensed exchange session calendar,
// do not claim that a same-local-date candle is final, even after normal close.
const MAX_DAILY_CLOSE_AGE_DAYS = 4;
function localMarketDate(now: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now));
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return part("year") + "-" + part("month") + "-" + part("day");
}
function recentCompletedDate(marketDate: string, localDate: string): boolean {
  const age = (Date.parse(localDate + "T00:00:00Z") - Date.parse(marketDate + "T00:00:00Z")) / 86400000;
  return Number.isInteger(age) && age >= 1 && age <= MAX_DAILY_CLOSE_AGE_DAYS;
}

const TOKEN_TTL_MS = 10 * 60_000;
const QUOTE_TTL_MS = 60_000;
const MAX_CACHE_SIZE = 128;
const TOKEN_LIMIT = 800;

function keyForPersonal(env: Env): { key: string; sha: string } {
  const sha = env.VERCEL_GIT_COMMIT_SHA ?? "";
  return { key: requirePersonalMarketReady(env, sha), sha };
}
function validSearchTerm(query: unknown): string {
  if (typeof query !== "string") throw new MarketDataError("INVALID_REQUEST");
  const term = query.trim();
  if (term.length < 2 || term.length > 64 || !/^[\p{L}\p{N} .&'/_-]+$/u.test(term)) {
    throw new MarketDataError("INVALID_REQUEST");
  }
  return term;
}
function fromProvider(row: CatalogCandidate): Omit<Selected, "expires"> | null {
  const listing = row.listing;
  if (!listing || !row.descriptiveName || !row.descriptiveAssetClass) return null;
  try {
    instrumentIdentity({
      kind: row.descriptiveAssetClass, symbol: listing.ticker,
      mic: listing.mic, currency: listing.tradingCurrency,
    });
  } catch { return null; }
  return {
    symbol: listing.ticker, mic: listing.mic, currency: listing.tradingCurrency,
    kind: row.descriptiveAssetClass, name: row.descriptiveName,
  };
}
function mac(payload: string, key: string, sha: string): string {
  return createHmac("sha256", key).update("syntrake-market-v1:" + sha + ":" + payload).digest("base64url");
}
function createSelection(item: Selected, key: string, sha: string): string {
  const payload = Buffer.from(JSON.stringify(item), "utf8").toString("base64url");
  return payload + "." + mac(payload, key, sha);
}
function readSelection(token: unknown, key: string, sha: string, now: number): Selected {
  if (typeof token !== "string" || token.length > TOKEN_LIMIT || token.length < 60) {
    throw new MarketDataError("INVALID_REQUEST");
  }
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) ||
      !/^[A-Za-z0-9_-]{43}$/.test(parts[1])) throw new MarketDataError("INVALID_REQUEST");
  const expected = Buffer.from(mac(parts[0], key, sha));
  const actual = Buffer.from(parts[1]);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new MarketDataError("INVALID_REQUEST");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); }
  catch { throw new MarketDataError("INVALID_REQUEST"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new MarketDataError("INVALID_REQUEST");
  }
  const item = parsed as Record<string, unknown>;
  if (typeof item.expires !== "number" || !Number.isSafeInteger(item.expires) ||
      item.expires <= now || item.expires > now + TOKEN_TTL_MS ||
      typeof item.name !== "string" || item.name.length > 160 || !item.name.trim()) {
    throw new MarketDataError("INVALID_REQUEST");
  }
  try {
    instrumentIdentity({
      kind: item.kind, symbol: item.symbol, mic: item.mic, currency: item.currency,
    });
  } catch { throw new MarketDataError("INVALID_REQUEST"); }
  return item as Selected;
}

/** Read-only provider discovery with no hard-coded universe or Supabase pre-registration. */
export function createDynamicMarketGateway(input: Readonly<{
  env: Env;
  transport?: Transport;
  fetchSeries?: SeriesFetcher;
  sharedCache?: SharedMarketCache;
  clock?: () => Date;
}>) {
  const discoveries = new Map<string, { value: readonly DynamicMarketCandidate[]; until: number }>();
  const discoveryInflight = new Map<string, Promise<readonly DynamicMarketCandidate[]>>();
  const cache = new Map<string, { quote: DynamicMarketQuote; until: number }>();
  const inflight = new Map<string, Promise<DynamicMarketQuote>>();
  const historyCache = new Map<string, { value: DynamicMarketHistory; until: number }>();
  const historyInflight = new Map<string, Promise<DynamicMarketHistory>>();
  const now = () => (input.clock ?? (() => new Date()))().getTime();

  async function discover(search: string): Promise<readonly DynamicMarketCandidate[]> {
    const term = validSearchTerm(search);
    const { key, sha } = keyForPersonal(input.env);
    const cacheKey = sha + ":" + term;
    const cached = discoveries.get(cacheKey);
    if (cached && cached.until > now()) return cached.value;
    const pending = discoveryInflight.get(cacheKey);
    if (pending) return pending;
    const operation = fetchDiscovery(term, key, sha).then(value => {
      if (discoveries.size >= MAX_CACHE_SIZE) discoveries.delete(discoveries.keys().next().value!);
      discoveries.set(cacheKey, { value, until: now() + QUOTE_TTL_MS });
      return value;
    });
    discoveryInflight.set(cacheKey, operation);
    try { return await operation; }
    finally { if (discoveryInflight.get(cacheKey) === operation) discoveryInflight.delete(cacheKey); }
  }

  async function fetchDiscovery(term: string, key: string, sha: string): Promise<readonly DynamicMarketCandidate[]> {
    const source = {
      providerKey: "TWELVE_DATA",
      snapshotId: "on-demand-" + sha.slice(0, 12), snapshotVersion: "1",
      observedAt: new Date(now()).toISOString(),
      licensePolicyId: "market-authenticated-readthrough", storageAllowed: false, sharingAllowed: false,
    };
    const connector = createTwelveDataCatalogConnector({
      env: input.env, source,
      transport: input.transport ?? ((url, init) => fetch(url, {
        ...init, signal: AbortSignal.timeout(5500),
      })),
      apiKeyEnv: "SYNTRAKE_TWELVE_DATA_API_KEY",
      readOnly: true, broadSearch: true,
    });
    const matches = await connector.search({ name: term });
    const seen = new Set<string>();
    const output: DynamicMarketCandidate[] = [];
    for (const raw of matches.candidates) {
      const item = fromProvider(raw);
      if (!item) continue;
      const identity = [item.kind, item.symbol, item.mic, item.currency].join("|");
      if (seen.has(identity)) continue;
      seen.add(identity);
      output.push({
        ...item,
        token: createSelection({ ...item, expires: now() + TOKEN_TTL_MS }, key, sha),
      });
      if (output.length >= 20) break;
    }
    return Object.freeze(output.map(item => Object.freeze(item)));
  }

  /**
   * Consumer-neutral Market Core read. The Investing server can call this
   * directly using a previously selected verified instrument identity.
   * No browser, portfolio writes, workers or scheduler are involved.
   */
  async function readInstrument(selected: Omit<Selected, "expires">): Promise<DynamicMarketQuote> {
    const { sha } = keyForPersonal(input.env);
    let instrument: InstrumentIdentity;
    try {
      instrument = instrumentIdentity({
        kind: selected.kind, symbol: selected.symbol,
        mic: selected.mic, currency: selected.currency,
      });
    } catch { throw new MarketDataError("INVALID_REQUEST"); }
    const cacheKey = instrument.key;
    const timestamp = now();
    const existing = cache.get(cacheKey);
    if (!input.sharedCache && existing && existing.until > timestamp && compatibleQuote(existing.quote, instrument, timestamp)) {
      return { ...existing.quote, source: "MEMORY_CACHE", providerCalls: 0 };
    }
    const storageKey = sharedKey("DAILY_QUOTE", instrument, input.env.SYNTRAKE_MARKET_CACHE_POLICY ?? "short-lived-internal-30s");
    if (input.sharedCache) {
      const shared = await input.sharedCache.read(storageKey, "DAILY_QUOTE");
      if (compatibleQuote(shared, instrument, timestamp)) {
        const hit: DynamicMarketQuote = {
          ...shared, name: selected.name, source: "SHARED_CACHE", providerCalls: 0,
        };
        return hit;
      }
    }
    let pending = inflight.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        // FX daily bars use UTC. A provider may label its active session with
        // tomorrow's date: explicitly request only prior UTC dates instead of
        // asking for the latest two observations. Keep the existing age bound.
        const fxDate = Date.parse(localMarketDate(now(), "UTC") + "T00:00:00Z");
        const fxRange = instrument.kind === "FX" ? {
          startDate: new Date(fxDate - MAX_DAILY_CLOSE_AGE_DAYS * 86400000).toISOString().slice(0, 10),
          endDate: new Date(fxDate - 86400000).toISOString().slice(0, 10),
        } : undefined;
        const series: DailySeries = await (input.fetchSeries ?? fetchPersonalReleaseDailySeries)({
          env: input.env, instrument, outputSize: fxRange ? MAX_DAILY_CLOSE_AGE_DAYS : 2, checkoutSha: sha,
          ...fxRange,
          ...(input.transport ? { transport: input.transport } : {}),
          ...(input.clock ? { clock: input.clock } : {}),
          rights: { policyId: "market-authenticated-readthrough", display: true, retentionUntil: null },
        });
        if (series.provider !== "TWELVE_DATA" || series.instrument.key !== instrument.key) {
          throw new MarketDataError("INVALID_PROVIDER_RESPONSE");
        }
        const localDate = localMarketDate(now(), series.exchangeTimezone);
        if (series.candles.some(bar => bar.marketDate > localDate ||
            (fxRange && (bar.marketDate < fxRange.startDate || bar.marketDate > fxRange.endDate)))) {
          throw new MarketDataError("INVALID_PROVIDER_RESPONSE");
        }
        const candle = [...series.candles].reverse().find(bar => recentCompletedDate(bar.marketDate, localDate));
        if (!candle) throw new MarketDataError("PROVIDER_UNAVAILABLE", null, null, "DAILY_CLOSE_NOT_RECENT_OR_COMPLETE");
        const value: DynamicMarketQuote = {
          status: "AVAILABLE", symbol: selected.symbol, name: selected.name,
          mic: selected.mic, currency: selected.currency, kind: selected.kind,
          price: candle.close, marketDate: candle.marketDate,
          observedAt: series.observedAtUtc, provider: "TWELVE_DATA",
          interval: "1day", priceType: "DAILY_CLOSE", exchangeTimezone: series.exchangeTimezone,
          source: "PROVIDER", providerCalls: 1,
        };
        if (input.sharedCache) await input.sharedCache.write(storageKey, "DAILY_QUOTE", value);
        if (cache.size >= MAX_CACHE_SIZE) cache.delete(cache.keys().next().value!);
        if (!input.sharedCache) cache.set(cacheKey, { quote: value, until: now() + QUOTE_TTL_MS });
        return value;
      })();
      inflight.set(cacheKey, pending);
      const operation = pending;
      void operation.finally(() => {
        if (inflight.get(cacheKey) === operation) inflight.delete(cacheKey);
      }).catch(() => {});
    }
    return await pending;
  }

  /**
   * Date-bounded daily history, using the same Twelve Data validation boundary.
   * Works for any selected equity, ETF or FX pair supported by the provider.
   * The response is AS OBSERVED NOW, not reconstructed PIT market knowledge.
   */
  async function readHistory(
    selected: Omit<Selected, "expires">, startDate: string, endDate: string,
  ): Promise<DynamicMarketHistory> {
    const { sha } = keyForPersonal(input.env);
    const date = (value: string): boolean => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(value + "T00:00:00Z");
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    };
    if (!date(startDate) || !date(endDate) || startDate > endDate ||
        Date.parse(endDate + "T00:00:00Z") - Date.parse(startDate + "T00:00:00Z") > 5 * 366 * 86400000 ||
        endDate > new Date(now()).toISOString().slice(0, 10)) {
      throw new MarketDataError("INVALID_REQUEST");
    }
    let instrument: InstrumentIdentity;
    try {
      instrument = instrumentIdentity({
        kind: selected.kind, symbol: selected.symbol,
        mic: selected.mic, currency: selected.currency,
      });
    } catch { throw new MarketDataError("INVALID_REQUEST"); }
    const cacheKey = instrument.key + ":" + startDate + ":" + endDate;
    const current = historyCache.get(cacheKey);
    if (!input.sharedCache && current && current.until > now()) return {
      ...current.value, source: "MEMORY_CACHE", providerCalls: 0,
    };
    const storageKey = sharedKey("DAILY_HISTORY", instrument,
      input.env.SYNTRAKE_MARKET_CACHE_POLICY ?? "short-lived-internal-30s", startDate, endDate);
    if (input.sharedCache) {
      const shared = await input.sharedCache.read(storageKey, "DAILY_HISTORY");
      if (compatibleHistory(shared, instrument, startDate, endDate)) {
        const hit: DynamicMarketHistory = {
          ...shared, name: selected.name, source: "SHARED_CACHE", providerCalls: 0,
        };
        return hit;
      }
    }
    let operation = historyInflight.get(cacheKey);
    if (!operation) {
      operation = (async () => {
        const candles: DynamicMarketHistory["candles"][number][] = [];
        const oneDay = 86400000;
        const endMs = Date.parse(endDate + "T00:00:00Z");
        let cursor = Date.parse(startDate + "T00:00:00Z");
        let providerCalls = 0;
        let observedAt = "";
        while (cursor <= endMs) {
          // Max 366 calendar days per call; never exceed a parser's 1000 bars.
          const chunkEndMs = Math.min(cursor + 365 * oneDay, endMs);
          const first = new Date(cursor).toISOString().slice(0, 10);
          const last = new Date(chunkEndMs).toISOString().slice(0, 10);
          const series = await (input.fetchSeries ?? fetchPersonalReleaseDailySeries)({
            env: input.env, instrument, outputSize: 1000, checkoutSha: sha,
            startDate: first, endDate: last,
            ...(input.transport ? { transport: input.transport } : {}),
            ...(input.clock ? { clock: input.clock } : {}),
            rights: { policyId: "market-authenticated-readthrough", display: true, retentionUntil: null },
          });
          providerCalls++;
          if (series.provider !== "TWELVE_DATA" || series.instrument.key !== instrument.key ||
              series.candles.length === 0) throw new MarketDataError("INVALID_PROVIDER_RESPONSE");
          for (const candle of series.candles) {
            if (candle.marketDate < first || candle.marketDate > last ||
                candle.marketDate < startDate || candle.marketDate > endDate ||
                (candles.length > 0 && candle.marketDate <= candles[candles.length - 1].marketDate)) {
              throw new MarketDataError("INVALID_PROVIDER_RESPONSE");
            }
            candles.push(candle);
          }
          observedAt = series.observedAtUtc;
          cursor = chunkEndMs + oneDay;
          if (providerCalls > 6) throw new MarketDataError("INVALID_REQUEST");
        }
        if (candles.length === 0) throw new MarketDataError("INVALID_PROVIDER_RESPONSE");
        const value: DynamicMarketHistory = Object.freeze({
          status: "AVAILABLE", symbol: selected.symbol, name: selected.name,
          mic: selected.mic, currency: selected.currency, kind: selected.kind,
          interval: "1day", adjustment: "none",
          startDate, endDate, observedAt,
          candles: Object.freeze(candles), provider: "TWELVE_DATA",
          source: "PROVIDER", providerCalls,
        });
        if (input.sharedCache) await input.sharedCache.write(storageKey, "DAILY_HISTORY", value);
        if (historyCache.size >= MAX_CACHE_SIZE) historyCache.delete(historyCache.keys().next().value!);
        if (!input.sharedCache) historyCache.set(cacheKey, { value, until: now() + QUOTE_TTL_MS });
        return value;
      })();
      historyInflight.set(cacheKey, operation);
      const pending = operation;
      void pending.finally(() => {
        if (historyInflight.get(cacheKey) === pending) historyInflight.delete(cacheKey);
      }).catch(() => {});
    }
    return await operation;
  }

  async function historyToken(token: unknown, startDate: string, endDate: string): Promise<DynamicMarketHistory> {
    const { key, sha } = keyForPersonal(input.env);
    return readHistory(readSelection(token, key, sha, now()), startDate, endDate);
  }

  async function quoteToken(token: unknown): Promise<DynamicMarketQuote> {
    const { key, sha } = keyForPersonal(input.env);
    const selected = readSelection(token, key, sha, now());
    return readInstrument(selected);
  }

  return { discover, quoteToken, readInstrument, readHistory, historyToken };
}

export function classifyDynamicMarketError(error: unknown): { status: number; error: string } {
  if (error instanceof MarketDataError) {
    if (error.code === "DISABLED") return { status: 423, error: "MARKET_CORE_DISABLED" };
    if (error.code === "RATE_LIMITED") return { status: 429, error: "RATE_LIMITED" };
    if (error.code === "INVALID_REQUEST" || error.code === "INVALID_INSTRUMENT") {
      return { status: 400, error: "INVALID_MARKET_REQUEST" };
    }
    if (error.code === "PROVIDER_REJECTED") return { status: 502, error: "PROVIDER_REJECTED" };
    if (error.code === "INVALID_PROVIDER_RESPONSE") return { status: 502, error: "INVALID_PROVIDER_RESPONSE" };
    if (error.code === "PROVIDER_UNAVAILABLE") return { status: 503, error: "PROVIDER_UNAVAILABLE" };
    return { status: 503, error: "MARKET_CORE_UNAVAILABLE" };
  }
  if (error instanceof CatalogConnectorError) {
    if (error.code === "RATE_LIMITED") return { status: 429, error: "RATE_LIMITED" };
    if (error.code === "INVALID_REQUEST") return { status: 400, error: "INVALID_MARKET_REQUEST" };
    if (error.code === "PROVIDER_REJECTED") return { status: 502, error: "PROVIDER_REJECTED" };
    if (error.code === "INVALID_PROVIDER_RESPONSE") return { status: 502, error: "INVALID_PROVIDER_RESPONSE" };
    if (error.code === "PROVIDER_UNAVAILABLE") return { status: 503, error: "PROVIDER_UNAVAILABLE" };
    if (error.code === "LICENSE_BLOCKED") return { status: 423, error: "LICENSE_BLOCKED" };
    if (error.code === "NO_RESULTS") return { status: 404, error: "UNAVAILABLE" };
  }
  return { status: 503, error: "MARKET_CORE_UNAVAILABLE" };
}

/** Current-time canonical daily-price research. Reuses the existing gated Market
 * provider adapter and completed-local-date policy. It never promotes a
 * descriptive quote to canonical evidence or removes upstream quality flags.
 * No storage, scheduling, portfolio writes or valuation authority. */
export async function readCanonicalSecDailyClose(input:Readonly<{
  candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedPolicyIds:readonly string[];
  asOf:string;env:Env;checkoutSha:string;transport?:Transport;clock?:()=>Date;
}>){
  const unavailable=(reason:"IDENTITY_UNRESOLVED"|"RIGHTS_UNAPPROVED"|"QUOTE_UNAVAILABLE")=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
  const policyId="market-authenticated-readthrough";
  if(!input.approvedPolicyIds.includes(policyId)||!input.approvedPolicyIds.includes(input.candidate.source.licensePolicyId))return unavailable("RIGHTS_UNAPPROVED");
  try{
    const r=resolveSecIssuerForListing({candidate:input.candidate,registry:input.registry,asOf:input.asOf,approvedRightsPolicyIds:input.approvedPolicyIds});
    if(r.status!=="AVAILABLE")return unavailable("IDENTITY_UNRESOLVED");
    const i=r.identity,l=i.listing,ref=input.candidate.providerReference,day=input.asOf.slice(0,10);
    if(ref.providerKey!=="TWELVE_DATA"||ref.scope!=="LISTING"||l.validity.validFrom===null||l.mic===null)return unavailable("IDENTITY_UNRESOLVED");
    const knownAliases=input.registry.flatMap(x=>x.aliases.filter(a=>a.providerKey==="TWELVE_DATA"&&a.providerReference===ref.providerReference&&a.listingRef===x.listingRef&&Number.isFinite(Date.parse(a.observedAt))&&Date.parse(a.observedAt)<=Date.parse(input.asOf))
      .map(a=>({provider:a.providerKey,providerReference:a.providerReference,listingId:x.listingRef,instrumentId:x.instrumentRef,...a.validity})));
    const alias=resolveProviderAlias("TWELVE_DATA",ref.providerReference,day,knownAliases);
    if(alias.status!=="EXACT"||alias.listingId!==i.listingRef||alias.instrumentId!==i.instrumentRef)return unavailable("IDENTITY_UNRESOLVED");
    const instrument=canonicalIdentity({instrument:{issuerId:i.issuerRef,instrumentId:i.instrumentRef,kind:"EQUITY",denominationCurrency:i.denominationCurrency},
      listing:{listingId:i.listingRef,instrumentId:i.instrumentRef,mic:l.mic,tradingCurrency:l.tradingCurrency,ticker:l.ticker,validFrom:l.validity.validFrom,validTo:l.validity.validTo}});
    const clock=input.clock??(()=>new Date());
    const before=clock().getTime();
    if(!Number.isFinite(before)||before<Date.parse(input.asOf)||before-Date.parse(input.asOf)>300000)return unavailable("QUOTE_UNAVAILABLE");
    const series=await fetchPersonalReleaseDailySeries({env:input.env,checkoutSha:input.checkoutSha,instrument,sourceAlias:alias,asOf:day,outputSize:2,
      rights:{policyId,display:true,retentionUntil:null},clock,...(input.transport?{transport:input.transport}:{})});
    const observed=Date.parse(series.observedAtUtc);
    if(observed<before||observed-Date.parse(input.asOf)>300000||series.envelope.status!=="AVAILABLE")return unavailable("QUOTE_UNAVAILABLE");
    const final=resolveSecIssuerForListing({candidate:input.candidate,registry:input.registry,asOf:series.observedAtUtc,approvedRightsPolicyIds:input.approvedPolicyIds});
    if(final.status!=="AVAILABLE"||final.listingId!==r.listingId||final.instrumentId!==r.instrumentId||final.mapping.cik!==r.mapping.cik)return unavailable("IDENTITY_UNRESOLVED");
    const localDate=localMarketDate(observed,series.exchangeTimezone);
    if(series.candles.some(b=>b.marketDate>localDate))return unavailable("QUOTE_UNAVAILABLE");
    const bar=[...series.candles].reverse().find(b=>recentCompletedDate(b.marketDate,localDate));
    if(!bar||bar.marketDate<l.validity.validFrom||(l.validity.validTo!==null&&bar.marketDate>=l.validity.validTo))return unavailable("QUOTE_UNAVAILABLE");
    const datedAlias=resolveProviderAlias("TWELVE_DATA",ref.providerReference,bar.marketDate,knownAliases);
    if(datedAlias.status!=="EXACT"||datedAlias.listingId!==i.listingRef||datedAlias.instrumentId!==i.instrumentRef)return unavailable("IDENTITY_UNRESOLVED");
    const listingEvidence=i.identifiers.filter(e=>final.evidenceIds.includes(e.evidenceId)&&e.scope==="LISTING"&&e.listingRef===i.listingRef&&e.instrumentRef===i.instrumentRef&&
      (e.validity.validFrom===null||e.validity.validFrom<=bar.marketDate)&&(e.validity.validTo===null||bar.marketDate<e.validity.validTo));
    if(!listingEvidence.length)return unavailable("IDENTITY_UNRESOLVED");
    if(listingEvidence.length!==1)return unavailable("IDENTITY_UNRESOLVED");
    // Preserve the original envelope timestamps, quality flags and rights.
    // Observation time cannot attest a missing source publication time.
    const quoteEvidence={...series.envelope,marketDate:bar.marketDate,
      revisionId:"sha256:"+createHash("sha256").update(JSON.stringify([
       "LISTING_DAILY_CLOSE_V1",series.envelope.revisionId,i.listingRef,bar.marketDate,listingEvidence[0].evidenceId
      ])).digest("hex"),
      value:{issuerId:i.issuerRef,instrumentId:i.instrumentRef,listingId:i.listingRef,
        symbol:l.ticker,mic:l.mic,currency:l.tradingCurrency,price:bar.close,priceType:"DAILY_CLOSE" as const,
        marketDate:bar.marketDate,observedAt:series.observedAtUtc,identityEvidenceId:listingEvidence[0].evidenceId}};
    return {status:"AVAILABLE" as const,authority:"NONE" as const,valuationReady:false as const,quoteEvidence,
      issuerId:i.issuerRef,issuerCik:r.mapping.cik,instrumentId:i.instrumentRef,listingId:i.listingRef,
      symbol:l.ticker,mic:l.mic,currency:l.tradingCurrency,price:bar.close,priceType:"DAILY_CLOSE" as const,
      marketDate:bar.marketDate,observedAt:series.observedAtUtc,exchangeTimezone:series.exchangeTimezone,
      identityEvidenceIds:listingEvidence.map(e=>e.evidenceId).sort(),sourceRefs:series.envelope.sourceRefs,
      sourceRevisionId:series.envelope.revisionId,quality:series.envelope.quality,rights:series.envelope.rights,
      // Preserve LATENCY_NOT_VERIFIED; the equity boundary still refuses flagged evidence.
      valuationBlocker:"MARKET_QUALITY_REVIEW_REQUIRED" as const};
  }catch{return unavailable("QUOTE_UNAVAILABLE");}
}


/** Diagnostics for a screened issuer without a reviewed provider alias.
 * No quote envelope, registry promotion, raw price, or valuation authority. */
export async function inspectCandidateClose(input:{
  ticker:string;mic:"XNGS"|"XNYS";env:Env;checkoutSha:string;transport?:Transport;clock?:()=>Date;
}){
 const blocked={authority:"NONE" as const,valuationReady:false as const,canonicalIdentity:null};
 if(input.env.VERCEL_ENV!=="preview"||!["XNYS","XNGS"].includes(input.mic)||
    !/^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(input.ticker))return {...blocked,status:"UNAVAILABLE" as const};
 try{
  const instrument=instrumentIdentity({kind:"EQUITY",symbol:input.ticker,mic:input.mic,currency:"USD"});
  const clock=input.clock??(()=>new Date()),before=clock().getTime();
  const series=await fetchPersonalReleaseDailySeries({instrument,env:input.env,checkoutSha:input.checkoutSha,
    outputSize:2,clock,...(input.transport?{transport:input.transport}:{})});
  const observed=Date.parse(series.observedAtUtc);
  if(!Number.isFinite(before)||observed<before||observed-before>300000||series.exchangeTimezone!=="America/New_York"||
    series.envelope.status!=="AVAILABLE")return {...blocked,status:"UNAVAILABLE" as const};
  const day=localMarketDate(observed,series.exchangeTimezone);
  const close=[...series.candles].reverse().find(c=>recentCompletedDate(c.marketDate,day));
  if(!close||series.candles.some(c=>c.marketDate>day))return {...blocked,status:"UNAVAILABLE" as const};
  return {...blocked,status:"OBSERVED_FOR_REVIEW" as const,marketDate:close.marketDate,
    observedAt:series.observedAtUtc,flags:series.envelope.quality.flags};
 }catch{return {...blocked,status:"UNAVAILABLE" as const};}
}
