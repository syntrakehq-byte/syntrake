import {createHash} from "node:crypto";
import {z} from "zod";
import {annualFactsSchema} from "../../market-data-core/annualStatement";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {calculateAnnualMetrics} from "./fundamentalAnalysis";

const time=z.iso.datetime({precision:3});
const revision=z.string().regex(/^sha256:[a-f0-9]{64}$/);
const input=z.object({cik:z.string().regex(/^[0-9]{10}$/).refine(x=>x!=="0000000000"),
 accession:z.string().regex(/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/),observedAt:time,filingAcceptedAt:time,
 rightsPolicyId:z.literal(SEC_ANNUAL_POLICY),sourceUri:z.string(),
 annualHistory:z.array(z.object({facts:annualFactsSchema,revisionId:revision}).strict()).min(1).max(3)});
const ratioToBps=(s:string)=>{const neg=s.startsWith("-"),[w,f]=s.replace(/^-/,"").split(".");
 const n=BigInt(w)*1000000n+BigInt(f);const v=(n+50n)/100n;return (neg?-v:v);};
function summarize(values:{value:string;revisionIds:string[]}[]){
 if(!values.length)return null;
 const ordered=values.map(x=>ratioToBps(x.value)).sort((a,b)=>a<b?-1:a>b?1:0);
 const count=BigInt(ordered.length),total=ordered.reduce((a,b)=>a+b,0n);
 // Mean rounded to the nearest basis point, ties away from zero.
 const abs=total<0n?-total:total;
 const mean=((2n*abs+count)/(2n*count))*(total<0n?-1n:1n);
 return {sampleSize:values.length,minBps:ordered[0].toString(),meanBps:mean.toString(),maxBps:ordered[ordered.length-1].toString(),observations:values};
}
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
/** Descriptive anchors from actual same-filing annual comparatives, not an
 * empirical forecast or a probability interval. No use in historical backtests.
 * Caller must provide trusted SEC adapter output; hashes establish consistency
 * of the supplied payload, not authenticity. WACC/tax/reinvestment stay absent. */
export function deriveHistoricalAssumptionAnchors(raw:unknown,asOf:string,approvedRightsPolicyIds:readonly string[]){
 const cutoff=time.safeParse(asOf),parsed=input.safeParse(raw);
 if(!cutoff.success||!parsed.success)return unavailable("EVIDENCE_INVALID");
 const e=parsed.data;
 if(!approvedRightsPolicyIds.includes(e.rightsPolicyId))return unavailable("RIGHTS_UNAPPROVED");
 const age=Date.parse(asOf)-Date.parse(e.observedAt);
 const expected="https://www.sec.gov/Archives/edgar/data/"+String(Number(e.cik))+"/"+e.accession.replaceAll("-","")+"/"+e.accession+"-index.htm";
 if(age<0||age>300000||e.filingAcceptedAt>e.observedAt||e.sourceUri!==expected)return unavailable("EVIDENCE_INVALID_OR_STALE");
 const first=e.annualHistory[0].facts;
 const days=(Date.parse(asOf.slice(0,10))-Date.parse(first.periodEnd))/86400000;
 if(days<0||days>450||first.periodEnd>e.filingAcceptedAt.slice(0,10))return unavailable("EVIDENCE_INVALID_OR_STALE");
 for(let i=0;i<e.annualHistory.length;i++){
   const h=e.annualHistory[i],v=h.facts;
   if(h.revisionId!=="sha256:"+createHash("sha256").update(JSON.stringify([e.cik,e.accession,v])).digest("hex")||
      v.accountingBasis!==first.accountingBasis||v.reportingCurrency!==first.reportingCurrency||
      (i>0&&Date.parse(e.annualHistory[i-1].facts.periodStart)-Date.parse(v.periodEnd)!==86400000))
      return unavailable("HISTORY_INCONSISTENT");
 }
 const growth:{value:string;revisionIds:string[]}[]=[],margin:typeof growth=[];
 for(let i=0;i<e.annualHistory.length;i++){
   const h=e.annualHistory[i],prior=e.annualHistory[i+1];
   const metrics=calculateAnnualMetrics(h.facts,prior?.facts??null);
   if(metrics.operatingMargin.value!==null)margin.push({value:metrics.operatingMargin.value,revisionIds:[h.revisionId]});
   if(prior&&metrics.revenueGrowth.value!==null)growth.push({value:metrics.revenueGrowth.value,revisionIds:[h.revisionId,prior.revisionId]});
 }
 return {status:"PARTIAL" as const,authority:"NONE" as const,scope:"DESCRIPTIVE_HISTORICAL_ANCHORS" as const,cik:e.cik,
   accession:e.accession,observedAt:e.observedAt,sourceUri:e.sourceUri,currency:first.reportingCurrency,
   annualPeriods:e.annualHistory.length,revisionIds:e.annualHistory.map(x=>x.revisionId),
   revenueGrowth:summarize(growth),operatingMargin:summarize(margin),
   forecastAssumptions:null,sectorCalibration:null,macroCalibration:null,waccBps:null,effectiveOperatingTaxBps:null,
   netReinvestmentBpsOfRevenue:null,terminalGrowthBps:null,
   limitations:["SMALL_SAMPLE","CURRENT_FILING_COMPARATIVES_NOT_POINT_IN_TIME_HISTORY","OBSERVED_RANGE_NOT_FORECAST","NO_REPRESENTATIVE_SECTOR_SAMPLE","MACRO_AND_CAPITAL_COST_EVIDENCE_REQUIRED","OPERATING_TAX_AND_REINVESTMENT_EVIDENCE_REQUIRED"]};
}
