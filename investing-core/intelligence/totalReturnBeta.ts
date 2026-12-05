import {createHash} from "node:crypto";
import {z} from "zod";
import {reconstructReviewedTotalReturn} from "../../market-data-core/totalReturnSeries";

type Series=Parameters<typeof reconstructReviewedTotalReturn>[0];
const time=z.iso.datetime({precision:3}),day=z.iso.date(),id=z.string().min(1).max(128);
const listing=z.object({instrumentId:z.uuid(),listingId:z.uuid(),currency:z.literal("USD"),validFrom:day,validTo:day.nullable()}).strict();
const schema=z.object({asOf:time,observedAt:time,startDate:day,endDate:day,
 asset:listing,benchmark:listing,benchmarkSuitabilityReviewId:id,
 approvedRightsPolicyIds:z.array(id).min(1).max(100),
 minimumPairedReturns:z.number().int().min(120).max(999),
 annualizationSessions:z.number().int().min(200).max(300),
 maximumHalfSampleBetaDifferenceMillionths:z.number().int().min(1).max(5000000),
 minimumBenchmarkAnnualizedVolatilityBps:z.number().int().min(1).max(10000)
}).strict();
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,capmBeta:null,reviewedBeta:null});
const days=(a:string,b:string)=>(Date.parse(a)-Date.parse(b))/86400000;
const mean=(x:number[])=>x.reduce((s,v)=>s+v,0)/x.length;
const round=(v:number)=>Number(v.toFixed(8));
function regress(asset:number[],market:number[]){
 const n=asset.length,mx=mean(market),my=mean(asset);
 const xx=market.reduce((s,v)=>s+(v-mx)**2,0),yy=asset.reduce((s,v)=>s+(v-my)**2,0);
 const xy=asset.reduce((s,v,i)=>s+(v-my)*(market[i]-mx),0);
 if(n<3||xx/(n-1)<=1e-16||yy/(n-1)<=1e-16)return null;
 const beta=xy/xx,intercept=my-beta*mx;
 const residuals=asset.map((y,i)=>y-intercept-beta*market[i]);
 const sse=residuals.reduce((s,x)=>s+x*x,0);
 const rSquared=1-sse/yy;
 if(![beta,intercept,sse,rSquared].every(Number.isFinite)||rSquared< -1e-10||rSquared>1+1e-10)return null;
 return {beta,intercept,benchmarkVariance:xx/(n-1),assetVariance:yy/(n-1),
   rSquared:Math.max(0,Math.min(1,rSquared)),residualVariance:sse/(n-2)};
}
/** Conditional OLS sensitivity to an explicitly reviewed benchmark using
 * reconstructed GROSS total returns, same USD listing dates and sessions.
 * Not a CAPM excess-return regression: no risk-free daily series subtracted.
 * Half-sample stability is descriptive, not a significance test or validation
 * of future beta. Trusted producer must authenticate coverage and benchmark.
 * No imputation, winsorization, automatic WACC input or trading authority. */
export function analyzeConditionalTotalReturnBeta(input:{asset:Series;benchmark:Series;context:unknown}){
 const parsed=schema.safeParse(input.context);if(!parsed.success)return fail("INVALID_CONTEXT");
 const c=parsed.data;
 if(c.asOf>c.observedAt||c.startDate>=c.endDate||c.endDate>=c.asOf.slice(0,10)||
 days(c.endDate,c.startDate)>1460||days(c.asOf.slice(0,10),c.endDate)>7||
 c.asset.instrumentId===c.benchmark.instrumentId||c.asset.listingId===c.benchmark.listingId||
 [c.asset,c.benchmark].some(x=>x.validFrom>c.startDate||(x.validTo!==null&&x.validTo<=c.endDate)))return fail("INVALID_CONTEXT");
 const get=(s:Series,l:z.infer<typeof listing>)=>{
  if(s.history.request.startDate!==c.startDate||s.history.request.endDate!==c.endDate)return null;
  const ctx=typeof s.context==="object"&&s.context!==null?s.context:{};
  const r=reconstructReviewedTotalReturn({...s,context:{...ctx,asOf:c.asOf,observedAt:c.observedAt,approvedRightsPolicyIds:c.approvedRightsPolicyIds}});
  return r.status==="AVAILABLE"&&r.instrumentId===l.instrumentId&&r.listingId===l.listingId&&r.currency===l.currency?r:null;
 };
 const a=get(input.asset,c.asset),b=get(input.benchmark,c.benchmark);
 if(!a||!b)return fail("TOTAL_RETURN_EVIDENCE_UNAVAILABLE");
 const dates=a.points.map(x=>x.marketDate);
 if(dates.length!==b.points.length||dates.some((d,i)=>d!==b.points[i].marketDate)||
 dates[0]<c.startDate||dates.at(-1)!>c.endDate||days(dates[0],c.startDate)>7||
 days(c.endDate,dates.at(-1)!)>7||dates.some((d,i)=>i>0&&days(d,dates[i-1])>7))return fail("EXACT_SESSION_ALIGNMENT_REQUIRED");
 if(dates.length-1<c.minimumPairedReturns)return fail("INSUFFICIENT_SAMPLE");
 const returns=(r:typeof a)=>r.points.slice(1).map(x=>Number(x.grossFactor)-1);
 const x=returns(a),y=returns(b);
 if([...x,...y].some(v=>!Number.isFinite(v)||v<=-1||Math.abs(v)>10))return fail("RETURN_NUMERIC_RANGE");
 const split=Math.floor(x.length/2),all=regress(x,y),early=regress(x.slice(0,split),y.slice(0,split)),late=regress(x.slice(split),y.slice(split));
 if(!all||!early||!late)return fail("DEGENERATE_VARIANCE");
 const vol=(r:typeof all)=>Math.sqrt(r.benchmarkVariance*c.annualizationSessions);
 if([all,early,late].some(r=>vol(r)*10000<c.minimumBenchmarkAnnualizedVolatilityBps))return fail("BENCHMARK_VARIATION_INSUFFICIENT");
 const delta=Math.abs(early.beta-late.beta);
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,
 method:"OLS_GROSS_TOTAL_RETURN_SENSITIVITY_V1" as const,asOf:c.asOf,currency:"USD" as const,
 asset:c.asset,benchmark:c.benchmark,benchmarkSuitabilityReviewId:c.benchmarkSuitabilityReviewId,
 startDate:dates[0],endDate:dates.at(-1)!,pairedReturns:x.length,annualizationSessions:c.annualizationSessions,
 sourceRevisions:{asset:a.revisionId,benchmark:b.revisionId},
 metrics:{grossTotalReturnBeta:round(all.beta),dailyIntercept:round(all.intercept),rSquared:round(all.rSquared),
   assetAnnualizedVolatility:round(Math.sqrt(all.assetVariance*c.annualizationSessions)),
   benchmarkAnnualizedVolatility:round(vol(all)),annualizedResidualVolatility:round(Math.sqrt(all.residualVariance*c.annualizationSessions)),
   firstHalfBeta:round(early.beta),secondHalfBeta:round(late.beta),absoluteHalfSampleBetaDifference:round(delta),
   firstHalfReturns:split,secondHalfReturns:x.length-split},
 stability:{status:delta*1000000<=c.maximumHalfSampleBetaDifferenceMillionths?"WITHIN_RESEARCH_LIMIT" as const:"OUTSIDE_RESEARCH_LIMIT" as const,
 maximumHalfSampleBetaDifferenceMillionths:c.maximumHalfSampleBetaDifferenceMillionths},
 capmBeta:null,reviewedBeta:null,limitations:["GROSS_TOTAL_RETURN_NOT_EXCESS_RETURN_REGRESSION","BENCHMARK_PROXY_NOT_MARKET_PORTFOLIO","HALF_SAMPLE_STABILITY_NOT_STATISTICAL_VALIDATION","CURRENT_REVISIONS_NOT_HISTORICAL_PIT","NO_AUTOMATIC_WACC_OR_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify([c,result])).digest("hex")};
}
