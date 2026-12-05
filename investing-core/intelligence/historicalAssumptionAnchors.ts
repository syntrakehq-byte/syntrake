import {createHash} from "node:crypto";
import {z} from "zod";
import {annualFactsSchema} from "../../market-data-core/annualStatement";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {calculateAnnualMetrics} from "./fundamentalAnalysis";
import {operatingHistoryRowSchema,operatingFactsRevision,OPERATING_FACT_TAGS} from "../../market-data-core/secOperatingFacts";

const time=z.iso.datetime({precision:3});
const revision=z.string().regex(/^sha256:[a-f0-9]{64}$/);
const input=z.object({cik:z.string().regex(/^[0-9]{10}$/).refine(x=>x!=="0000000000"),
 accession:z.string().regex(/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/),observedAt:time,filingAcceptedAt:time,
 rightsPolicyId:z.literal(SEC_ANNUAL_POLICY),sourceUri:z.string(),
 annualHistory:z.array(z.object({facts:annualFactsSchema,revisionId:revision}).strict()).min(1).max(3),
 operatingHistory:z.array(operatingHistoryRowSchema).min(1).max(3).optional()});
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
 const tax:typeof growth=[],capex:typeof growth=[],da:typeof growth=[],capexLessDa:typeof growth=[];
 const tradeBalance:typeof growth=[],tradeChange:typeof growth=[],partialReinvestment:typeof growth=[];
 const workingCapitalPeriods:{periodEnd:string;annualRevisionId:string;operatingRevisionId:string;reportedTradeComponentsBalance:string|null;accountsReceivable:string|null;inventory:string|null;accountsPayable:string|null;changeFromPrior:string|null;partialReinvestment:string|null}[]=[];
 const formatAmount=(n:bigint)=>{const a=n<0n?-n:n;return (n<0n?"-":"")+(a/1000000n).toString()+"."+(a%1000000n).toString().padStart(6,"0");};
 const ratio=(n:bigint,d:bigint):string|null=>{
  if(d<=0n)return null;
  const abs=n<0n?-n:n,scaled=(2n*abs*1000000n+d)/(2n*d);
  return (n<0n&&scaled!==0n?"-":"")+(scaled/1000000n).toString()+"."+(scaled%1000000n).toString().padStart(6,"0");
 };
 const atoms=(s:string)=>{const [w,f=""]=s.replace(/^-/,"").split(".");return (BigInt(w)*1000000n+BigInt(f.padEnd(6,"0")))*(s.startsWith("-")?-1n:1n);};
 const add=(target:typeof growth,n:bigint|null,d:bigint|null,revisionIds:string[])=>{
  if(n===null||d===null)return;
  const v=ratio(n,d);if(v!==null)target.push({value:v,revisionIds});
 };
 if(e.operatingHistory){
  if(e.operatingHistory.length!==e.annualHistory.length)return unavailable("OPERATING_HISTORY_INCONSISTENT");
  for(let i=0;i<e.operatingHistory.length;i++){
   const h=e.annualHistory[i],o=e.operatingHistory[i],f=o.facts;
   if(f.annualRevisionId!==h.revisionId||f.periodStart!==h.facts.periodStart||f.periodEnd!==h.facts.periodEnd||
     o.revisionId!==operatingFactsRevision(e.cik,e.accession,f)||
     (f.depreciationDepletionAmortization.status==="AVAILABLE"&&BigInt(f.depreciationDepletionAmortization.value)<0n))
     return unavailable("OPERATING_HISTORY_INCONSISTENT");
   const revs=[h.revisionId,o.revisionId],revenue=h.facts.revenue===null?null:atoms(h.facts.revenue);
   const ppe=h.facts.capexOutflow===null?null:atoms(h.facts.capexOutflow);
   const taxExpense=f.incomeTaxExpense.value===null?null:atoms(f.incomeTaxExpense.value);
   const pretax=f.pretaxIncome.value===null?null:atoms(f.pretaxIncome.value);
   const depreciation=f.depreciationDepletionAmortization.value===null?null:atoms(f.depreciationDepletionAmortization.value);
   add(tax,taxExpense,pretax,revs);
   add(capex,ppe,revenue,[h.revisionId]);
   add(da,depreciation,revenue,revs);
   add(capexLessDa,ppe===null||depreciation===null?null:ppe-depreciation,revenue,revs);
   const w=f.workingCapital;
   if(w&&Object.values(w).some(x=>x.value!==null&&BigInt(x.value)<0n))return unavailable("OPERATING_HISTORY_INCONSISTENT");
   const balance=(w?.accountsReceivable.value!=null&&w.inventory.value!==null&&w.accountsPayable.value!==null)?atoms(w.accountsReceivable.value)+atoms(w.inventory.value)-atoms(w.accountsPayable.value):null;
   add(tradeBalance,balance,revenue,revs);
   workingCapitalPeriods.push({periodEnd:h.facts.periodEnd,annualRevisionId:h.revisionId,operatingRevisionId:o.revisionId,reportedTradeComponentsBalance:balance===null?null:formatAmount(balance),accountsReceivable:w?.accountsReceivable.value??null,inventory:w?.inventory.value??null,accountsPayable:w?.accountsPayable.value??null,changeFromPrior:null,partialReinvestment:null});
  }
 }
 // Only adjacent fiscal periods from the same original filing. Negative changes
 // are valid; no zero imputation, cash/debt/tax adjustments or claim of completeness.
 for(let i=0;i+1<workingCapitalPeriods.length;i++){
  const a=workingCapitalPeriods[i],b=workingCapitalPeriods[i+1],h=e.annualHistory[i];
  if(a.reportedTradeComponentsBalance===null||b.reportedTradeComponentsBalance===null)continue;
  const delta=atoms(a.reportedTradeComponentsBalance)-atoms(b.reportedTradeComponentsBalance);
  const revs=[a.annualRevisionId,a.operatingRevisionId,b.annualRevisionId,b.operatingRevisionId];
  const revenue=h.facts.revenue===null?null:atoms(h.facts.revenue);
  a.changeFromPrior=formatAmount(delta);add(tradeChange,delta,revenue,revs);
  const dep=e.operatingHistory?.[i].facts.depreciationDepletionAmortization.value;
  if(h.facts.capexOutflow!==null&&dep!=null){const partial=atoms(h.facts.capexOutflow)-atoms(dep)+delta;a.partialReinvestment=formatAmount(partial);add(partialReinvestment,partial,revenue,revs);}
 }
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
   operatingInputs:{scope:"REPORTED_ACCOUNTING_RATIOS_ONLY" as const,sourceTags:OPERATING_FACT_TAGS,
     reportedIncomeTaxExpenseToPretaxIncome:summarize(tax),reportedPpeCapexToRevenue:summarize(capex),
     reportedDepreciationDepletionAmortizationToRevenue:summarize(da),reportedPpeCapexLessDdaToRevenue:summarize(capexLessDa),
     reportedTradeComponents:{scope:"AR_PLUS_INVENTORY_MINUS_AP_ONLY" as const,periods:workingCapitalPeriods,
       balanceToRevenue:summarize(tradeBalance),changeToRevenue:summarize(tradeChange),ppeCapexLessDdaPlusTradeChangeToRevenue:summarize(partialReinvestment),
       limitations:["NOT_TOTAL_OPERATING_WORKING_CAPITAL","BALANCE_CHANGE_NOT_CASH_FLOW_RECONCILIATION","EXCLUDES_OTHER_ASSETS_LIABILITIES_ACQUISITIONS_FX_AND_NONCASH_EFFECTS","PARTIAL_REINVESTMENT_NOT_FCFF"]},
     operatingWorkingCapitalChange:null,effectiveOperatingTaxBps:null,netReinvestmentBpsOfRevenue:null,
     limitations:["ACCOUNTING_TAX_NOT_OPERATING_TAX","TAX_RATIO_ONLY_FOR_POSITIVE_PRETAX_INCOME","PPE_CAPEX_LESS_REPORTED_DDA_NOT_TOTAL_REINVESTMENT","NO_IMPLICIT_WORKING_CAPITAL_OR_OTHER_INVESTMENT","NO_FORECAST_AUTHORITY"]},
   forecastAssumptions:null,sectorCalibration:null,macroCalibration:null,waccBps:null,effectiveOperatingTaxBps:null,
   netReinvestmentBpsOfRevenue:null,terminalGrowthBps:null,
   limitations:["SMALL_SAMPLE","CURRENT_FILING_COMPARATIVES_NOT_POINT_IN_TIME_HISTORY","OBSERVED_RANGE_NOT_FORECAST","NO_REPRESENTATIVE_SECTOR_SAMPLE","MACRO_AND_CAPITAL_COST_EVIDENCE_REQUIRED","OPERATING_TAX_AND_REINVESTMENT_EVIDENCE_REQUIRED"]};
}
