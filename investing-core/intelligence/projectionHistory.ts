import {annualProjectionDriverSchema,type AnnualProjectionDriver} from "../../market-data-core/annualStatement";
import {z} from "zod";
const history=z.object({scope:z.literal("SEC_CURRENT_FILING_COMPARATIVES"),authority:z.literal("NONE"),observedAt:z.iso.datetime({precision:3}),
 accession:z.string().regex(/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/),revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/),periods:z.array(annualProjectionDriverSchema).min(1).max(3)}).strict();
const S=1000000n,B=10000n;
function atoms(x:string|null){if(x===null)return null;const [w,f=""]=x.replace(/^-/,"").split(".");return (BigInt(w)*S+BigInt(f.padEnd(6,"0")))*(x.startsWith("-")?-1n:1n);}
function ratio(n:bigint|null,d:bigint|null){if(n===null||d===null||d<=0n)return null;const a=n<0n?-n:n;const v=((2n*a*B+d)/(2n*d))*(n<0n?-1n:1n);return v<=BigInt(Number.MAX_SAFE_INTEGER)&&v>=BigInt(Number.MIN_SAFE_INTEGER)?Number(v):null;}
function diff(a:bigint|null,b:bigint|null){return a===null||b===null?null:a-b;}
const wc=(p:AnnualProjectionDriver)=>diff(atoms(p.currentAssets),atoms(p.currentLiabilities));
/** Historical descriptive anchors. Reported effective taxes, D&A, and net
 * current assets are NOT automatically operating tax, operating D&A or
 * operating working capital. Never infer WACC, beta or terminal growth. */
export function analyzeProjectionHistory(raw:unknown,asOf:string){
 const d=history.safeParse(raw),cut=z.iso.datetime({precision:3}).safeParse(asOf);
 if(!d.success||!cut.success||d.data.observedAt>asOf)return {status:"UNAVAILABLE" as const,authority:"NONE" as const,periods:[]};
 const h=d.data,periods=h.periods;
 const age=(Date.parse(asOf.slice(0,10))-Date.parse(periods[0].periodEnd))/86400000;
 if(age<0||age>450||periods.some((p,i)=>p.periodEnd>asOf.slice(0,10)||(i>0&&Date.parse(periods[i-1].periodStart)-Date.parse(p.periodEnd)!==86400000)))
   return {status:"UNAVAILABLE" as const,authority:"NONE" as const,periods:[]};
 const result=periods.map((p,i)=>{
   const prior=periods[i+1],revenue=atoms(p.revenue),priorRevenue=prior?atoms(prior.revenue):null;
   return {periodEnd:p.periodEnd,revenue:p.revenue,operatingIncome:p.operatingIncome,
     revenueGrowthBps:ratio(diff(revenue,priorRevenue),priorRevenue),
     operatingMarginBps:ratio(atoms(p.operatingIncome),revenue),
     reportedEffectiveTaxBps:ratio(atoms(p.incomeTaxExpense),atoms(p.pretaxIncome)),
     reportedDaToRevenueBps:ratio(atoms(p.reportedDepreciationAndAmortization),revenue),
     noteDepreciationToRevenueBps:ratio(atoms(p.noteDepreciation),revenue),
     noteIntangibleAmortizationToRevenueBps:ratio(atoms(p.noteIntangibleAmortization),revenue),
     capexToRevenueBps:ratio(atoms(p.capexOutflow),revenue),
     operatingCashFlowMarginBps:ratio(atoms(p.operatingCashFlow),revenue),
     netCurrentAssetsToRevenueBps:ratio(wc(p),revenue)};
 });
 return {status:"RESEARCH_ONLY" as const,authority:"NONE" as const,accession:h.accession,observedAt:h.observedAt,sourceRevisionId:h.revisionId,
   periods:result,forecastAssumptions:null,unresolved:["OPERATING_TAX_REVIEW","OPERATING_DA_REVIEW","OPERATING_WORKING_CAPITAL_REVIEW","MARKET_CAPITAL_WEIGHTS","RISK_FREE_RATE","EQUITY_RISK_PREMIUM","BETA","DEBT_SPREAD","TERMINAL_GROWTH"]};
}
