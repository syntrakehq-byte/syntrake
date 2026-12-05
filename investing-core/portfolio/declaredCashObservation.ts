import { currencyMinorDigits, type CurrencyCode } from "../domain/money";
import type { DynamicMarketQuote } from "../../market-data-core/dynamicMarketGateway";
import { validMarketDate } from "../../market-data-core/identity";
import { convertDirectedFxMinor } from "../../market-data-core/exactDirectedFx";

type Balance = Readonly<{ currency: CurrencyCode; minor: bigint }>;
const DAY = 86_400_000;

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
      new Date(quote.observedAt).toISOString() !== quote.observedAt || Date.parse(quote.observedAt) > at || quote.marketDate > quote.observedAt.slice(0, 10) ||
      !/^(?:0|[1-9][0-9]{0,19})(?:\.[0-9]{1,18})?$/.test(quote.price)) {
    return { status: "UNAVAILABLE", estimatedMinor: null } as const;
  }
  if (Date.parse(cutoff.slice(0,10)) - Date.parse(quote.marketDate) > 4 * DAY) {
    return { status: "STALE", estimatedMinor: null } as const;
  }
  if (!/[1-9]/.test(quote.price)) return { status: "UNAVAILABLE", estimatedMinor: null } as const;
  let estimated:bigint;
  try { estimated=convertDirectedFxMinor(balance.minor,currencyMinorDigits[balance.currency],currencyMinorDigits[base],quote.price); }
  catch { return { status:"UNAVAILABLE",estimatedMinor:null } as const; }
  return { status: "INDICATIVE", estimatedMinor: estimated.toString(),
    provider: quote.provider, observedAt: quote.observedAt, marketDate: quote.marketDate } as const;
}
