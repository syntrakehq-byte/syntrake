import { currencyMinorDigits, type CurrencyCode } from "../domain/money";
import type { DynamicMarketQuote } from "../../market-data-core/dynamicMarketGateway";
import { validMarketDate } from "../../market-data-core/identity";

type Balance = Readonly<{ currency: CurrencyCode; minor: bigint }>;
const DAY = 86_400_000;
const MAX_OBSERVATION_AGE_MS = 300_000;

/** Conservative calendar-day bound until Market supplies a session calendar.
 * Rates are foreign/base, always multiplied. Round once, half up, in base minor units.
 * This estimates a declared line only. The caller may not use it as buying power. */
export function observeDeclaredCash(balance: Balance, base: CurrencyCode, cutoff: string, quote?: DynamicMarketQuote | null) {
  const at = Date.parse(cutoff);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== cutoff || balance.minor < 0n) throw new Error("OBSERVATION_INPUT_INVALID");
  if (balance.currency === base) return { status: "BASE_CURRENCY", estimatedMinor: balance.minor.toString() } as const;
  if (!quote || quote.status !== "AVAILABLE" || quote.kind !== "FX" || quote.mic !== null ||
      quote.symbol !== balance.currency + "/" + base || quote.currency !== base ||
      quote.provider !== "TWELVE_DATA" || quote.interval !== "1day" || quote.priceType !== "DAILY_CLOSE" ||
      !validMarketDate(quote.marketDate) || !Number.isFinite(Date.parse(quote.observedAt)) ||
      new Date(quote.observedAt).toISOString() !== quote.observedAt || Date.parse(quote.observedAt) > at || quote.marketDate >= quote.observedAt.slice(0, 10) ||
      !/^(?:0|[1-9][0-9]{0,19})(?:\.[0-9]{1,18})?$/.test(quote.price)) {
    return { status: "UNAVAILABLE", estimatedMinor: null } as const;
  }
  if (at - Date.parse(quote.observedAt) > MAX_OBSERVATION_AGE_MS ||
      Date.parse(cutoff.slice(0,10)) - Date.parse(quote.marketDate) > 4 * DAY) {
    return { status: "STALE", estimatedMinor: null } as const;
  }
  const [whole, fraction = ""] = quote.price.split(".");
  const rate = BigInt(whole + fraction);
  if (rate === 0n) return { status: "UNAVAILABLE", estimatedMinor: null } as const;
  const numerator = balance.minor * rate * 10n ** BigInt(currencyMinorDigits[base]);
  const denominator = 10n ** BigInt(currencyMinorDigits[balance.currency] + fraction.length);
  return { status: "INDICATIVE", estimatedMinor: ((2n*numerator + denominator)/(2n*denominator)).toString(),
    provider: quote.provider, observedAt: quote.observedAt, marketDate: quote.marketDate } as const;
}
