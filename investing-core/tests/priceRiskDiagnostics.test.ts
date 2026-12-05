import test from "node:test";
import assert from "node:assert/strict";
import {analyzeUnadjustedPriceRisk} from "../intelligence/priceRiskDiagnostics";
const asOf="2026-12-05T12:00:00.000Z",policy="fixture-policy";
const asset={listingId:"asset-listing",instrumentId:"asset",symbol:"AAA",mic:"XNAS",currency:"USD",kind:"EQUITY",validFrom:"2020-01-01",validTo:null};
const benchmark={...asset,listingId:"bench-listing",instrumentId:"benchmark",symbol:"BBB",kind:"ETF"};
const dates:string[]=[];
for(let d=new Date("2026-08-01T00:00:00Z");d.toISOString().slice(0,10)<="2026-12-04";d.setUTCDate(d.getUTCDate()+1)){
 if(d.getUTCDay()!==0&&d.getUTCDay()!==6)dates.push(d.toISOString().slice(0,10));
}
const context={asOf,observedAt:asOf,approvedRightsPolicyIds:[policy],asset,benchmark,startDate:"2026-08-01",endDate:"2026-12-04",minimumPairedReturns:60,annualizationSessions:252};
function evidence(listing:typeof asset,multiple:number){
 let close=100;
 const candles=dates.map((marketDate,i)=>{if(i>0)close*=1+(i%2===0?-0.005:0.01)*multiple;return {marketDate,close:close.toFixed(10)};});
 const {validFrom,validTo,...identity}=listing;void validFrom;void validTo;
 return {status:"AVAILABLE",revisionId:listing.listingId,schemaVersion:"1.0",firstSeenAt:asOf,ingestedAt:asOf,asKnownAt:asOf,
 sourceRefs:[{provider:"TWELVE_DATA",originalSourceId:listing.listingId,requestId:null,sourceDocumentUri:null}],
 quality:{coverage:"FULL",flags:[]},rights:{policyId:policy,display:true,retentionUntil:null},
 value:{...identity,interval:"1day",adjustment:"none",startDate:context.startDate,endDate:context.endDate,observedAt:asOf,provider:"TWELVE_DATA",candles}};
}
const a=evidence(asset,2),b=evidence(benchmark,1),input={assetHistory:a,benchmarkHistory:b,context};
test("aligned nonadjusted price paths give price beta and correlation without CAPM authority",()=>{
 const r=analyzeUnadjustedPriceRisk(input);assert.equal(r.status,"AVAILABLE");if(r.status!=="AVAILABLE")return;
 assert.equal(r.metrics.unadjustedPriceBeta,2);assert.equal(r.metrics.priceReturnCorrelation,1);
 assert.ok(Math.abs(r.metrics.assetAnnualizedPriceVolatility-2*r.metrics.benchmarkAnnualizedPriceVolatility)<1e-7);
 assert.equal(r.metrics.maximumUnadjustedPriceDrawdown,0.01);
 assert.equal(r.capmBeta,null);assert.equal(r.pairedReturns,dates.length-1);
});
test("rejects mismatched identity, future or unauthorized evidence, gap and split-like jump",()=>{
 for(const changed of [{...a,value:{...a.value,mic:"XNYS"}},{...a,value:{...a.value,adjustment:"all"}},
 {...a,rights:{...a.rights,retentionUntil:asOf}},{...a,value:{...a.value,observedAt:"2026-12-05T12:01:00.000Z"}},
 {...a,value:{...a.value,candles:a.value.candles.filter((_,i)=>i!==10)}},
 {...a,value:{...a.value,candles:a.value.candles.map((c,i)=>i===10?{...c,close:"1"}:c)}}]){
 assert.equal(analyzeUnadjustedPriceRisk({...input,assetHistory:changed}).status,"UNAVAILABLE");
 }
 assert.equal(analyzeUnadjustedPriceRisk({...input,context:{...context,minimumPairedReturns:1000}}).status,"UNAVAILABLE");
 assert.equal(analyzeUnadjustedPriceRisk({...input,context:{...context,approvedRightsPolicyIds:["wrong"]}}).status,"UNAVAILABLE");
});
