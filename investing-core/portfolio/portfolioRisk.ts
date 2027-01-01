import {createHash} from "node:crypto";
import {z} from "zod";
import {constructConditionalPortfolio,portfolioResearchPolicySchema} from "./portfolioConstruction";
import {reconstructReviewedTotalReturn} from "../../market-data-core/totalReturnSeries";

type Construction=Parameters<typeof constructConditionalPortfolio>[0];
type HistoryInput=Parameters<typeof reconstructReviewedTotalReturn>[0];
const time=z.iso.datetime({precision:3});
const date=z.iso.date();
const id=z.string().min(1).max(128);
const bps=z.number().int().min(0).max(10000);
const contextSchema=z.object({
 asOf:time,observedAt:time,startDate:date,endDate:date,
 annualizationSessions:z.number().int().min(200).max(300),
 minimumPairedReturns:z.number().int().min(60).max(999),
 approvedRightsPolicyIds:z.array(id).min(1).max(100),
 riskReviewEvidenceId:id,
 cashModel:z.literal("ZERO_RETURN_CASH_ASSUMPTION"),
 maxAnnualizedVolatilityBps:bps,maxHistoricalDrawdownBps:bps
}).strict();
const dayDiff=(a:string,b:string)=>(Date.parse(a)-Date.parse(b))/86400000;
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,metrics:null,executionEligibility:"UNAVAILABLE" as const});
const mean=(a:number[])=>a.reduce((s,x)=>s+x,0)/a.length;
const round=(v:number)=>Number(v.toFixed(12));
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
/** Conditional, historical gross-return diagnostics for fixed target weights.
 * Recompute the portfolio and reconstruct each asset through Market Core.
 * The reviewed coverage and rights must originate at a trusted server boundary.
 * No inferred corporate actions, forward fill, FX conversion, or pairwise deletion.
 * The daily constant-weight portfolio is a mathematical rebalancing assumption,
 * not realized account performance, net returns, a forecast or execution approval. */
export function assessConditionalPortfolioRisk(input:{
 construction:Construction;series:readonly HistoryInput[];context:unknown;candidateWeights?:unknown
}){
 const parsed=contextSchema.safeParse(input.context);
 if(!parsed.success)return unavailable("RISK_CONTEXT_INVALID");
 const c=parsed.data;
 if(c.asOf>c.observedAt||c.startDate>=c.endDate||c.endDate>=c.asOf.slice(0,10)||
 dayDiff(c.endDate,c.startDate)>1460||dayDiff(c.asOf.slice(0,10),c.endDate)>7)return unavailable("RISK_WINDOW_INVALID");
 const clock=z.object({observedAt:time}).safeParse(input.construction.context);
 if(!clock.success||clock.data.observedAt!==c.observedAt)return unavailable("RISK_OBSERVATION_CLOCK_MISMATCH");
 const portfolio=constructConditionalPortfolio(input.construction,input.candidateWeights);
 if(portfolio.status!=="CONDITIONAL_RESEARCH")return unavailable("PORTFOLIO_UNAVAILABLE");
 if(portfolio.asOf!==c.asOf||portfolio.weights.length>50||input.series.length!==portfolio.weights.length)return unavailable("PORTFOLIO_OR_COVERAGE_MISMATCH");
 const reconstructed=input.series.map(s=>{
  // The trusted risk context supplies the allowed policies independently;
  // individual series cannot expand them.
  const ctx=typeof s.context==="object"&&s.context!==null?s.context:{};
  return reconstructReviewedTotalReturn({...s,context:{...ctx,asOf:c.asOf,observedAt:c.observedAt,approvedRightsPolicyIds:c.approvedRightsPolicyIds}});
 });
 if(reconstructed.some(r=>r.status!=="AVAILABLE"))return unavailable("TOTAL_RETURN_EVIDENCE_UNAVAILABLE");
 const series=portfolio.weights.map(w=>reconstructed.find(r=>r.status==="AVAILABLE"&&r.instrumentId===w.instrumentId&&r.listingId===w.listingId));
 if(series.some(r=>!r||r.status!=="AVAILABLE"||r.currency!==portfolio.baseCurrency))return unavailable("IDENTITY_OR_CURRENCY_MISMATCH");
 const aligned=series.map(r=>{if(!r||r.status!=="AVAILABLE")throw Error("UNAVAILABLE");return r;});
 const dates=aligned[0].points.map(p=>p.marketDate);
 if(dates.length-1<c.minimumPairedReturns||dates[0]<c.startDate||dates[dates.length-1]>c.endDate||
 dayDiff(c.asOf.slice(0,10),dates[dates.length-1])>7||dayDiff(dates[0],c.startDate)>7||dayDiff(c.endDate,dates[dates.length-1])>7||
 dates.some((d,i)=>i>0&&dayDiff(d,dates[i-1])>7))return unavailable("INSUFFICIENT_OR_STALE_SESSIONS");
 if(aligned.some(r=>r.points.length!==dates.length||r.points.some((p,i)=>p.marketDate!==dates[i])))return unavailable("EXACT_SESSION_ALIGNMENT_REQUIRED");
 if(input.series.some(s=>s.history.request.startDate!==c.startDate||s.history.request.endDate!==c.endDate))return unavailable("REQUEST_WINDOW_MISMATCH");
 const returns=aligned.map(r=>r.points.slice(1).map(p=>Number(p.grossFactor)-1));
 if(returns.some(row=>row.some(r=>!Number.isFinite(r)||r<=-1||Math.abs(r)>10)))return unavailable("RETURN_NUMERIC_RANGE");
 const n=dates.length-1,means=returns.map(mean),centered=returns.map((row,i)=>row.map(r=>r-means[i]));
 const covariance=centered.map(a=>centered.map(b=>a.reduce((s,v,t)=>s+v*b[t],0)/(n-1)*c.annualizationSessions));
 if(covariance.some((row,i)=>!Number.isFinite(row[i])||row[i]<=1e-16||row.some(v=>!Number.isFinite(v))))return unavailable("DEGENERATE_COVARIANCE");
 const weights=portfolio.weights.map(w=>w.weightBps/10000);
 const sigmaW=covariance.map(row=>row.reduce((s,v,j)=>s+v*weights[j],0));
 const variance=weights.reduce((s,w,i)=>s+w*sigmaW[i],0);
 if(!Number.isFinite(variance)||variance<=1e-16)return unavailable("DEGENERATE_PORTFOLIO_VARIANCE");
 const volatility=Math.sqrt(variance);
 let value=1,peak=1,drawdown=0;
 for(let t=0;t<n;t++){
  const r=returns.reduce((s,row,i)=>s+row[t]*weights[i],0);
  value*=1+r;if(!Number.isFinite(value)||value<=0)return unavailable("PORTFOLIO_NUMERIC_RANGE");
  peak=Math.max(peak,value);drawdown=Math.max(drawdown,1-value/peak);
 }
 // A second path holds the initial allocation without portfolio-level
 // rebalancing. Each asset's reviewed total-return index reinvests its own
 // gross distributions; the explicit zero-return cash sleeve stays fixed.
 // Compare daily sampled closing values, not actual holdings or intraday risk.
 const policy=portfolioResearchPolicySchema.safeParse(input.construction.policy);
 if(!policy.success)return unavailable("RISK_POLICY_UNAVAILABLE");
 const p=policy.data,cash=portfolio.cashWeightBps/10000;
 const initialIndices=aligned.map(s=>Number(s.points[0].totalReturnIndex));
 if(initialIndices.some(x=>!Number.isFinite(x)||x<=0))return unavailable("BUY_AND_HOLD_NUMERIC_RANGE");
 let heldValue=1,heldPeak=1,heldDrawdown=0;
 const heldReturns:number[]=[],weightDrift=new Map<string,{code:string;scope:string;firstDate:string;lastDate:string}>();
 const record=(code:string,scope:string,date:string)=>{
  const key=code+":"+scope,prev=weightDrift.get(key);
  weightDrift.set(key,prev?{...prev,lastDate:date}:{code,scope,firstDate:date,lastDate:date});
 };
 const maxWeights=weights.map(w=>w*10000),minWeights=[...maxWeights];
 for(let t=1;t<dates.length;t++){
  const sleeves=aligned.map((s,i)=>weights[i]*Number(s.points[t].totalReturnIndex)/initialIndices[i]);
  const next=cash+sleeves.reduce((sum,v)=>sum+v,0);
  if(sleeves.some(v=>!Number.isFinite(v)||v<=0)||!Number.isFinite(next)||next<=0)return unavailable("BUY_AND_HOLD_NUMERIC_RANGE");
  const daily=next/heldValue-1;
  if(!Number.isFinite(daily)||daily<=-1)return unavailable("BUY_AND_HOLD_NUMERIC_RANGE");
  heldReturns.push(daily);heldValue=next;heldPeak=Math.max(heldPeak,next);heldDrawdown=Math.max(heldDrawdown,1-next/heldPeak);
  const classWeights=new Map<string,number>([["CASH",cash/next*10000]]);
  const issuerWeights=new Map<string,number>();
  for(let i=0;i<portfolio.weights.length;i++){
   const row=portfolio.weights[i],weight=sleeves[i]/next*10000;
   maxWeights[i]=Math.max(maxWeights[i],weight);minWeights[i]=Math.min(minWeights[i],weight);
   classWeights.set(row.assetClass,(classWeights.get(row.assetClass)??0)+weight);
   if(row.kind==="EQUITY")issuerWeights.set(row.issuerId,(issuerWeights.get(row.issuerId)??0)+weight);
   // Numerical tolerance only: 1e-8 basis point, not a financial buffer.
   if(weight>p.maxSingleInstrumentBps+1e-8)record("INSTRUMENT_WEIGHT_DRIFT",row.instrumentId,dates[t]);
   if(row.kind==="ETF"&&weight>p.maxSingleFundBps+1e-8)record("FUND_WEIGHT_DRIFT",row.instrumentId,dates[t]);
  }
  for(const [issuer,weight] of issuerWeights)if(weight>p.maxDirectIssuerBps+1e-8)record("DIRECT_ISSUER_WEIGHT_DRIFT",issuer,dates[t]);
  for(const l of p.classLimits){const w=classWeights.get(l.assetClass)??0;if(w<l.minBps-1e-8||w>l.maxBps+1e-8)record("ASSET_CLASS_WEIGHT_DRIFT",l.assetClass,dates[t]);}
 }
 const heldMean=mean(heldReturns),heldVariance=heldReturns.reduce((sum,r)=>sum+(r-heldMean)**2,0)/(n-1)*c.annualizationSessions;
 const heldVolatility=Math.sqrt(heldVariance);
 if(!Number.isFinite(heldVolatility)||!Number.isFinite(heldDrawdown))return unavailable("BUY_AND_HOLD_NUMERIC_RANGE");
 const buyAndHold={method:"INITIAL_WEIGHTS_NO_PORTFOLIO_REBALANCE_GROSS_ASSET_REINVESTMENT" as const,
  annualizedHistoricalVolatility:round(heldVolatility),maximumHistoricalDrawdown:round(heldDrawdown),historicalGrossReturn:round(heldValue-1),
  weightRanges:portfolio.weights.map((w,i)=>({instrumentId:w.instrumentId,minWeightBps:round(minWeights[i]),maxWeightBps:round(maxWeights[i])})),
  weightDriftFindings:[...weightDrift.values()].sort((a,b)=>a.code.localeCompare(b.code)||a.scope.localeCompare(b.scope)),
  limitations:["ALTERNATIVE_HISTORICAL_PATH_NOT_ACTUAL_HOLDINGS","GROSS_DISTRIBUTIONS_REINVESTED_WITHIN_ASSET","CASH_ZERO_RETURN_ASSUMPTION","CLOSING_OBSERVATIONS_ONLY"]};
 const weightedStandaloneVol=weights.reduce((s,w,i)=>s+w*Math.sqrt(covariance[i][i]),0);
 const concentration=(portfolio.cashWeightBps/10000)**2+weights.reduce((s,w)=>s+w*w,0);
 const contributions=portfolio.weights.map((w,i)=>({instrumentId:w.instrumentId,listingId:w.listingId,weightBps:w.weightBps,
  standaloneAnnualizedVolatility:round(Math.sqrt(covariance[i][i])),
  varianceContribution:round(weights[i]*sigmaW[i]),
  shareOfPortfolioVariance:round(weights[i]*sigmaW[i]/variance),
  totalReturnRevisionId:aligned[i].revisionId}));
 // Initial direct equity exposures only. Each scenario independently wipes out
 // one issuer, with cash, other securities and ETF units held unchanged.
 const directIssuerStress={
  scenario:"ISOLATED_DIRECT_EQUITY_TOTAL_LOSS" as const,
  losses:portfolio.directIssuerWeights.map(w=>({issuerId:w.issuerId,lossBps:w.weightBps})),
  worstLossBps:portfolio.directIssuerWeights.length?Math.max(...portfolio.directIssuerWeights.map(w=>w.weightBps)):null,
  indirectExposure:"UNVERIFIED" as const,probability:null,
 };
 const breaches:string[]=[];
 if(volatility*10000>c.maxAnnualizedVolatilityBps)breaches.push("HISTORICAL_VOLATILITY_LIMIT");
 if(drawdown*10000>c.maxHistoricalDrawdownBps)breaches.push("HISTORICAL_DRAWDOWN_LIMIT");
 if(heldVolatility*10000>c.maxAnnualizedVolatilityBps)breaches.push("BUY_AND_HOLD_HISTORICAL_VOLATILITY_LIMIT");
 if(heldDrawdown*10000>c.maxHistoricalDrawdownBps)breaches.push("BUY_AND_HOLD_HISTORICAL_DRAWDOWN_LIMIT");
 const robustHistoricalRisk={annualizedHistoricalVolatility:round(Math.max(volatility,heldVolatility)),maximumHistoricalDrawdown:round(Math.max(drawdown,heldDrawdown))};
 const metrics={annualizedHistoricalVolatility:round(volatility),annualizedHistoricalVariance:round(variance),
 maximumHistoricalDrawdown:round(drawdown),historicalConstantWeightGrossReturn:round(value-1),
 diversificationRatio:round(weightedStandaloneVol/volatility),instrumentWeightHHI:round(concentration),
 effectiveWeightCountIncludingCash:round(1/concentration),contributions,
 annualizedSampleCovariance:covariance.map(row=>row.map(round)),buyAndHold,robustHistoricalRisk};
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,method:"ALIGNED_GROSS_TOTAL_RETURN_DUAL_PATH_RISK_V2" as const,
 accountId:portfolio.accountId,mandateRevisionId:portfolio.mandateRevisionId,portfolioRevisionId:portfolio.revisionId,
 directIssuerStress,riskContextDigest:hash({...c,approvedRightsPolicyIds:[...new Set(c.approvedRightsPolicyIds)].sort()}),
 riskReviewEvidenceId:c.riskReviewEvidenceId,asOf:c.asOf,currency:portfolio.baseCurrency,
 startDate:dates[0],endDate:dates[dates.length-1],pairedReturns:n,annualizationSessions:c.annualizationSessions,
 cashWeightBps:portfolio.cashWeightBps,cashModel:c.cashModel,metrics,breaches,
 historicalLimitAssessment:breaches.length?"BREACH" as const:"NO_OBSERVED_BREACH" as const,
 expectedReturn:null,forwardRisk:null,approvedCovarianceForOptimization:null,executionEligibility:"UNAVAILABLE" as const,
 limitations:["CONDITIONAL_REVIEWED_INPUTS_NOT_AUTHENTICATED_BY_SCHEMA","HISTORICAL_GROSS_NOT_NET_RETURNS","CONSTANT_WEIGHT_AND_INITIAL_WEIGHT_PATHS_ONLY","DRIFT_FINDINGS_NOT_ACTUAL_MANDATE_BREACHES",
 "SAME_CURRENCY_AND_EXACT_SESSION_ALIGNMENT_REQUIRED","CASH_ZERO_RETURN_ASSUMPTION","ETF_LOOKTHROUGH_UNVERIFIED","NO_FORWARD_RISK_CERTIFICATION","NO_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:hash(result)};
}
