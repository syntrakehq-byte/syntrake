// Recovered from the G2-B directed FX implementation in PR #77 / #85.
import { MarketDataError } from "./identity";
function fail(): never { throw new MarketDataError("INVALID_PROVIDER_RESPONSE"); }
function amountParts(value: unknown, positiveOnly: boolean): { digits: bigint; scale: number } {
  if (typeof value !== "string" || value.length > 96 ||
      !/^-?(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(value)) fail();
  const neg = value.startsWith("-");
  const abs = neg ? value.slice(1) : value;
  const [whole, fraction = ""] = abs.split(".");
  const digits = BigInt(whole + fraction) * (neg ? -1n : 1n);
  if (positiveOnly && digits <= 0n) fail();
  return { digits, scale: fraction.length };
}
export function multiplyDirectedFxExactly(amount: string, rate: string): string {
  const a = amountParts(amount, false);
  const r = amountParts(rate, true);
  const product = a.digits * r.digits;
  const negative = product < 0n;
  const absolute = (negative ? -product : product).toString();
  const scale = a.scale + r.scale;
  if (scale === 0) return product.toString();
  const padded = absolute.padStart(scale + 1, "0");
  const fractional = padded.slice(-scale).replace(/0+$/, "");
  const whole = padded.slice(0, -scale);
  return (negative ? "-" : "") + whole + (fractional ? "." + fractional : "");
}

/** Convert a nonnegative amount in minor units to major units without
 * binary floating point; round once on conversion to target minor units.
 * The caller must validate identity, direction, timestamp and rights.
 */
export function convertDirectedFxMinor(amount:bigint,fromDigits:number,toDigits:number,rate:string):bigint {
 if(amount<0n||!Number.isInteger(fromDigits)||!Number.isInteger(toDigits)||fromDigits<0||fromDigits>6||toDigits<0||toDigits>6)fail();
 const sourceScale=10n**BigInt(fromDigits);
 const major=(amount/sourceScale).toString()+(fromDigits?"."+(amount%sourceScale).toString().padStart(fromDigits,"0"):"");
 const converted=multiplyDirectedFxExactly(major,rate);
 const [whole,fraction=""]=converted.split(".");
 const numerator=BigInt(whole+fraction)*10n**BigInt(toDigits);
 const denominator=10n**BigInt(fraction.length);
 return (2n*numerator+denominator)/(2n*denominator);
}
