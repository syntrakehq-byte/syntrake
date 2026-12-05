import assert from "node:assert/strict";
import test from "node:test";
import { observeDeclaredCash } from "../portfolio/declaredCashObservation";
import type { DynamicMarketQuote } from "../../market-data-core/dynamicMarketGateway";
const cutoff = "2026-11-28T12:00:00.000Z";
const line = { currency: "JPY", minor: 100n } as const;
const quote: DynamicMarketQuote = { status: "AVAILABLE", price: "0.00555", kind: "FX", currency: "EUR",
  mic: null, symbol: "JPY/EUR", name: "JPY/EUR", interval: "1day", priceType: "DAILY_CLOSE",
  provider: "TWELVE_DATA", observedAt: cutoff, marketDate: "2026-11-27", providerCalls: 1, source: "PROVIDER" };
test("A08 base currency preserves exact declared units", () => {
  assert.equal(observeDeclaredCash({currency:"KWD",minor:9007199254740993123n},"KWD",cutoff).estimatedMinor,"9007199254740993123");
});
test("A06 indicative directed daily FX rounds once in base minor units", () => {
  assert.equal(observeDeclaredCash(line,"EUR",cutoff,quote).estimatedMinor,"56");
});
test("A03/A04/A05 unavailable, inverted, future, stale and unusable rates", () => {
  for (const value of [null, {...quote,symbol:"EUR/JPY"}, {...quote,price:"0"},
    {...quote,observedAt:"2026-11-29T00:00:00Z"}, {...quote,marketDate:"2026-11-29"},
    {...quote,marketDate:"2026-11-19"}, {...quote,price:"NaN"}]) {
    assert.equal(observeDeclaredCash(line,"EUR",cutoff,value).estimatedMinor,null);
  }
});

import {convertDirectedFxMinor,multiplyDirectedFxExactly} from "../../market-data-core/exactDirectedFx";
test("recovered G2-B exact directed FX arithmetic shares the live cash observation rounding",()=>{
 assert.equal(multiplyDirectedFxExactly("12.34","0.875"),"10.7975");
 assert.equal(multiplyDirectedFxExactly("-12.34","0.875"),"-10.7975");
 assert.equal(convertDirectedFxMinor(1234n,2,2,"0.875"),1080n);
 assert.equal(convertDirectedFxMinor(1n,2,2,"0.5"),1n);
 assert.equal(convertDirectedFxMinor(1n,2,2,"0.499999999999"),0n);
 assert.equal(convertDirectedFxMinor(100n,0,2,"0.0065"),65n);
 assert.equal(convertDirectedFxMinor(1234n,3,2,"2"),247n);
 assert.equal(convertDirectedFxMinor(0n,2,2,"1"),0n);
 assert.equal(convertDirectedFxMinor(900719925474099300n,2,2,"1.000000000000000001"),900719925474099301n);
 for(const rate of ["0","-1","NaN","1e-3"])assert.throws(()=>convertDirectedFxMinor(100n,2,2,rate));
});
