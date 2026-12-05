import {createHash} from "node:crypto";
import {z} from "zod";
import {validateEnvelope} from "../../market-data-core/contracts";

const day=z.iso.date(),time=z.iso.datetime({precision:3}),id=z.string().min(1).max(128);
const decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,17})(?:[.][0-9]{1,12})?$/).refine(x=>/[1-9]/.test(x));
const listingSchema=z.object({listingId:id,instrumentId:id,symbol:z.string().min(1).max(20),mic:z.string().regex(/^[A-Z0-9]{4}$/),
 currency:z.string().regex(/^[A-Z]{3}$/),kind:z.enum(["EQUITY","ETF"]),validFrom:day,validTo:day.nullable()}).strict();
const historySchema=z.object({listingId:id,instrumentId:id,symbol:z.string().min(1).max(20),mic:z.string().regex(/^[A-Z0-9]{4}$/),
 currency:z.string().regex(/^[A-Z]{3}$/),kind:z.enum(["EQUITY","ETF"]),interval:z.literal("1day"),adjustment:z.literal("none"),
 startDate:day,endDate:day,observedAt:time,provider:z.literal("TWELVE_DATA"),
 candles:z.array(z.object({marketDate:day,close:decimal}).strict()).min(2).max(2000)}).strict();
type History=z.infer<typeof historySchema>;
type Listing=z.infer<typeof listingSchema>;
const context=z.object({asOf:time,observedAt:time,approvedRightsPolicyIds:z.array(id).min(1),
 asset:listingSchema,benchmark:listingSchema,startDate:day,endDate:day,
 minimumPairedReturns:z.number().int().min(60).max(1000),annualizationSessions:z.number().int().min(200).max(300)}).strict();
type Context=z.infer<typeof context>;
function accept(raw:unknown,l:Listing,c:Context){
 try{
 const e=validateEnvelope(raw,(v):v is History=>historySchema.safeParse(v).success);
 if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length!==0||!e.rights.display||
 !c.approvedRightsPolicyIds.includes(e.rights.policyId)||(e.rights.retentionUntil!==null&&e.rights.retentionUntil<=c.observedAt)||
 e.firstSeenAt>e.asKnownAt||e.asKnownAt>c.asOf||e.ingestedAt>c.asOf||e.publishedAt!==undefined||
 !e.sourceRefs.every(s=>s.provider==="TWELVE_DATA"))return null;
 const v=e.value;
 if(v.observedAt>e.asKnownAt||Date.parse(c.asOf)-Date.parse(v.observedAt)>300000||
 v.listingId!==l.listingId||v.instrumentId!==l.instrumentId||v.symbol!==l.symbol||v.mic!==l.mic||v.currency!==l.currency||v.kind!==l.kind||
 v.startDate!==c.startDate||v.endDate!==c.endDate||v.startDate<l.validFrom||(l.validTo!==null&&v.endDate>=l.validTo))return null;
 let prev="";
 for(const b of v.candles){if(b.marketDate<=prev||b.marketDate<v.startDate||b.marketDate>v.endDate||
 b.marketDate>=v.observedAt.slice(0,10)||!Number.isFinite(Number(b.close)))return null;prev=b.marketDate;}
 return e;
 }catch{return null;}
}
const unavailable=(reason:"INVALID_CONTEXT"|"HISTORY_UNAVAILABLE"|"DATE_ALIGNMENT_REQUIRED"|"INSUFFICIENT_SAMPLE"|"POSSIBLE_CORPORATE_ACTION_OR_DATA_ERROR"|"DEGENERATE_VARIANCE")=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,metrics:null,capmBeta:null});
const mean=(a:number[])=>a.reduce((s,v)=>s+v,0)/a.length;
const round=(v:number)=>Number(v.toFixed(8));
const dayDiff=(a:string,b:string)=>(Date.parse(a)-Date.parse(b))/86400000;
/** Unadjusted current-revision close-price diagnostics only.
 * Inputs must originate from a trusted Market Core reader and reviewed identity.
 * No synthetic session filling or intersection that creates unequal return intervals.
 * No point-in-time backtest, dividend/split correction, or CAPM authorization. */
export function analyzeUnadjustedPriceRisk(input:{assetHistory:unknown;benchmarkHistory:unknown;context:unknown}){
 const parsed=context.safeParse(input.context);if(!parsed.success)return unavailable("INVALID_CONTEXT");
 const c=parsed.data;
 if(c.asOf>c.observedAt||c.startDate>=c.endDate||c.endDate>=c.asOf.slice(0,10)||
 dayDiff(c.endDate,c.startDate)>730||dayDiff(c.asOf.slice(0,10),c.endDate)>7||
 c.asset.currency!==c.benchmark.currency||c.asset.instrumentId===c.benchmark.instrumentId||
 c.asset.listingId===c.benchmark.listingId)return unavailable("INVALID_CONTEXT");
 const a=accept(input.assetHistory,c.asset,c),b=accept(input.benchmarkHistory,c.benchmark,c);
 if(!a||!b)return unavailable("HISTORY_UNAVAILABLE");
 const x=a.value.candles,y=b.value.candles;
 if(x.length!==y.length||x.some((v,i)=>v.marketDate!==y[i].marketDate)||
 dayDiff(x[0].marketDate,c.startDate)>7||dayDiff(c.endDate,x[x.length-1].marketDate)>7||
 x.some((v,i)=>i>0&&dayDiff(v.marketDate,x[i-1].marketDate)>7))return unavailable("DATE_ALIGNMENT_REQUIRED");
 if(x.length-1<c.minimumPairedReturns)return unavailable("INSUFFICIENT_SAMPLE");
 const returns=(v:typeof x)=>v.slice(1).map((p,i)=>Number(p.close)/Number(v[i].close)-1);
 const ar=returns(x),br=returns(y);
 // A large discontinuity may be a genuine crash or a split; without corporate
 // action evidence we cannot tell. Refuse rather than remove or winsorize it.
 if([...ar,...br].some(v=>!Number.isFinite(v)||Math.abs(v)>=0.35))return unavailable("POSSIBLE_CORPORATE_ACTION_OR_DATA_ERROR");
 const am=mean(ar),bm=mean(br),n=ar.length;
 const av=ar.reduce((s,v)=>s+(v-am)**2,0)/(n-1),bv=br.reduce((s,v)=>s+(v-bm)**2,0)/(n-1);
 const cov=ar.reduce((s,v,i)=>s+(v-am)*(br[i]-bm),0)/(n-1);
 if(av<=1e-16||bv<=1e-16)return unavailable("DEGENERATE_VARIANCE");
 const corr=cov/Math.sqrt(av*bv);
 if(!Number.isFinite(corr)||Math.abs(corr)>1+1e-10)return unavailable("DEGENERATE_VARIANCE");
 let peak=Number(x[0].close),drawdown=0;
 for(const bar of x){const price=Number(bar.close);peak=Math.max(peak,price);drawdown=Math.max(drawdown,1-price/peak);}
 const metrics={assetAnnualizedPriceVolatility:round(Math.sqrt(av*c.annualizationSessions)),
 benchmarkAnnualizedPriceVolatility:round(Math.sqrt(bv*c.annualizationSessions)),priceReturnCorrelation:round(Math.max(-1,Math.min(1,corr))),
 unadjustedPriceBeta:round(cov/bv),maximumUnadjustedPriceDrawdown:round(drawdown),
 assetPeriodPriceReturn:round(Number(x[x.length-1].close)/Number(x[0].close)-1)};
 return {status:"AVAILABLE" as const,authority:"NONE" as const,scope:"UNADJUSTED_CLOSE_PRICE_DIAGNOSTICS" as const,
 asOf:c.asOf,currency:c.asset.currency,assetListingId:c.asset.listingId,benchmarkListingId:c.benchmark.listingId,
 pairedReturns:n,startDate:x[0].marketDate,endDate:x[x.length-1].marketDate,annualizationSessions:c.annualizationSessions,
 sourceRevisions:[a.revisionId,b.revisionId],calculationRevisionId:"sha256:"+createHash("sha256").update(JSON.stringify([c,a.revisionId,b.revisionId,metrics])).digest("hex"),
 metrics,capmBeta:null,limitations:["UNADJUSTED_PRICES_NOT_TOTAL_RETURNS","NO_CERTIFIED_CORPORATE_ACTION_COVERAGE","SESSION_COMPLETENESS_NOT_CERTIFIED",
 "BENCHMARK_SUITABILITY_NOT_CERTIFIED","CURRENT_REVISION_NOT_HISTORICAL_PIT","NO_CAPM_OR_PORTFOLIO_AUTHORITY"]};
}
