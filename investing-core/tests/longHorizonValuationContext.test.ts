import test from "node:test";
import assert from "node:assert/strict";
import {parseSpfLongHorizon,readSpfLongHorizon,SPF_POLICY} from "../../market-data-core/spfLongHorizon";
import {describeLongHorizonValuationContext} from "../intelligence/longHorizonValuationContext";
const at="2026-12-05T15:00:00.000Z";
const html='<h1>First Quarter 2026 Survey of Professional Forecasters</h1><p>06 Mar &rsquo;26</p><p>Over the next 10 years, 2026 to 2035, the forecasters predict headline CPI inflation will be an annual-average rate of 2.30 percent. The corresponding estimate for 10-year annual-average PCE inflation is 2.20 percent.</p><table><tr><th>First Quarter 2025</th><th>Current Survey</th></tr><tr><td>Real GDP Growth</td><td>2.10</td><td>2.10</td></tr><tr><td>Stock Returns (S&amp;P 500)</td><td>7.00</td><td>7.00</td></tr><tr><td>Rate on 10-Year Treasury Bonds</td><td>4.00</td><td>4.00</td></tr><tr><td>Bill Returns (3-Month)</td><td>3.17</td><td>3.00</td></tr></table>';
test("Q1 survey parses exact horizon and medians without promoting ERP or terminal growth",()=>{
 const r=parseSpfLongHorizon(html,2026,at);
 assert.equal(r.releaseDate,"2026-03-06");assert.equal(r.realGdpBps,210);assert.equal(r.stockReturnBps,700);
 const x=describeLongHorizonValuationContext(r,[],at,[SPF_POLICY]);assert.equal(x.status,"PARTIAL");
 if(x.status!=="PARTIAL")return;
 assert.equal(x.realGrowthPlusCpiIllustrativeBps,445);assert.equal(x.surveyStockMinusBillBps,400);assert.equal(x.waccBps,null);assert.equal(x.equityRiskPremiumBps,null);assert.equal(x.terminalGrowthBps,null);
 assert.equal(describeLongHorizonValuationContext({...r,stockReturnBps:1},[],at,[SPF_POLICY]).status,"UNAVAILABLE");
 assert.equal(describeLongHorizonValuationContext(r,[],at,[]).status,"UNAVAILABLE");
 assert.throws(()=>parseSpfLongHorizon(html.replace("2035","2036"),2026,at));
 assert.throws(()=>parseSpfLongHorizon(html+html,2026,at));
});
test("no provider request without explicit research rights; bounded fixed source",async()=>{
 let calls=0;
 const options={clock:()=>new Date(at),transport:async(url:RequestInfo|URL)=>{calls++;assert.equal(url,"https://www.philadelphiafed.org/surveys-and-data/real-time-data-research/spf-q1-2026");return new Response(html);}};
 assert.equal(await readSpfLongHorizon({...options,approvedRightsPolicyIds:[]}),null);assert.equal(calls,0);
 assert.ok(await readSpfLongHorizon({...options,approvedRightsPolicyIds:[SPF_POLICY]}));assert.equal(calls,1);
});
