import {z} from "zod";
import {createHash} from "node:crypto";
import {ANNUAL_CAPITAL_TAGS,type AnnualCapitalTag} from "../../market-data-core/secAnnualCapitalResearch";
import {annualFactsSchema,type AnnualFacts} from "../../market-data-core/annualStatement";
import {assessIndustryMetricApplicability} from "./industryMetricApplicability";
import {isCurrentAnnualPeriod} from "./fundamentalAnalysis";
const time=z.iso.datetime({precision:3}),day=z.iso.date();
const fact=z.object({tag:z.enum(ANNUAL_CAPITAL_TAGS),status:z.enum(["AVAILABLE","MISSING","CONFLICT","INVALID"]),value:z.string().regex(/^-?(?:0|[1-9][0-9]{0,23})$/).nullable()}).strict();
const balance=z.object({date:day,facts:z.array(fact).length(ANNUAL_CAPITAL_TAGS.length)}).strict();
const schema=z.object({scope:z.literal("SEC_ANNUAL_CAPITAL_RESEARCH_V1"),authority:z.literal("NONE"),cik:z.string().regex(/^[0-9]{10}$/),
 accession:z.string().regex(/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/),observedAt:time,periodStart:day,periodEnd:day,revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/),opening:balance,closing:balance}).strict();
type Balance=z.infer<typeof balance>;
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,authority:"NONE" as const,reason,revisionId:null,metrics:null,reviewedRoic:null,reviewedEbitda:null,comprehensiveDebt:null});
/** Descriptive annual capital analysis. A reported aggregate is not an
 * independently verified comprehensive interest-bearing-debt bridge.
 * ROCE is operating income / average (assets - current liabilities), NOT ROIC.
 * No tax assumption, no zero imputation, no valuation authority. */
export function analyzeReportedAnnualCapital(annual:AnnualFacts,raw:unknown,industry:unknown,context:{cik:string;accession:string;asOf:string}){
 const p=schema.safeParse(raw),a=annualFactsSchema.safeParse(annual);
 if(!p.success||!a.success||!time.safeParse(context.asOf).success)return unavailable("CAPITAL_RESEARCH_SCHEMA_INVALID");
 const e=p.data,s=a.data,at=Date.parse(context.asOf),obs=Date.parse(e.observedAt);
 if(e.cik!==context.cik||e.accession!==context.accession||obs>at||at-obs>300000||e.periodStart!==s.periodStart||e.periodEnd!==s.periodEnd||
  e.closing.date!==s.periodEnd||Date.parse(s.periodStart)-Date.parse(e.opening.date)!==86400000||
  s.reportingCurrency!=="USD"||s.accountingBasis!=="US_GAAP"||!isCurrentAnnualPeriod(s.periodEnd,context.asOf))return unavailable("CAPITAL_RESEARCH_LINEAGE_INVALID");
 for(const b of [e.opening,e.closing]){
  if(new Set(b.facts.map(f=>f.tag)).size!==ANNUAL_CAPITAL_TAGS.length||b.facts.some(f=>(f.status==="AVAILABLE")!==(f.value!==null)||(f.value?.startsWith("-")&&f.tag!=="StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest")))return unavailable("CAPITAL_RESEARCH_FACT_INVALID");
 }
 const hash="sha256:"+createHash("sha256").update(JSON.stringify([e.scope,e.cik,e.accession,e.periodStart,e.periodEnd,e.opening,e.closing])).digest("hex");
 if(hash!==e.revisionId)return unavailable("CAPITAL_RESEARCH_REVISION_MISMATCH");
 const get=(b:Balance,t:AnnualCapitalTag)=>{const f=b.facts.find(x=>x.tag===t);return f?.status==="AVAILABLE"&&f.value!==null?BigInt(f.value):null;};
 const add=(a:bigint|null,b:bigint|null)=>a===null||b===null?null:a+b;
 const sub=(a:bigint|null,b:bigint|null)=>a===null||b===null?null:a-b;
 const str=(v:bigint|null)=>v===null?null:v.toString();
 const ratio=(n:bigint|null,d:bigint|null)=>{
  if(n===null||d===null||d<=0n)return null;
  const abs=n<0n?-n:n,v=(abs*2000000n+d)/(2n*d);
  return (n<0n?"-":"")+(v/1000000n)+"."+(v%1000000n).toString().padStart(6,"0");
 };
 const signed=(v:string|null)=>v!==null&&/^-?[0-9]+$/.test(v)?BigInt(v):null;
 if(str(get(e.closing,"LiabilitiesCurrent"))!==s.currentLiabilities||str(get(e.closing,"CashAndCashEquivalentsAtCarryingValue"))!==s.cashAndEquivalents)return unavailable("CAPITAL_RESEARCH_BASE_CONTRADICTION");
 const balanceMetrics=(b:Balance)=>{
  const assets=get(b,"Assets"),liab=get(b,"Liabilities"),equity=get(b,"StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest");
  const equation=assets===null||liab===null||equity===null?"UNAVAILABLE":assets===liab+equity?"MATCH":"CONFLICT";
  const cap=sub(assets,get(b,"LiabilitiesCurrent"));
  const debt=get(b,"DebtLongtermAndShorttermCombinedAmount"),term=get(b,"LongTermDebt");
  const termSplit=add(get(b,"LongTermDebtCurrent"),get(b,"LongTermDebtNoncurrent"));
  // Reported term subtotal is an alternative basis, never added to combined debt.
  const combinedLeases=add(get(b,"LongTermDebtAndFinanceLeaseObligationsCurrent"),get(b,"LongTermDebtAndFinanceLeaseObligationsNoncurrent"));
  const financeLeases=add(get(b,"FinanceLeaseLiabilityCurrent"),get(b,"FinanceLeaseLiabilityNoncurrent"));
  const operatingLeases=add(get(b,"OperatingLeaseLiabilityCurrent"),get(b,"OperatingLeaseLiabilityNoncurrent"));
  const termConflict=term!==null&&termSplit!==null&&term!==termSplit;
  const reportedTerm=termConflict?null:term??termSplit;
  const aggregateConflict=debt!==null&&reportedTerm!==null&&debt<reportedTerm;
  return {equation,capitalEmployed:equation==="CONFLICT"||cap===null||cap<=0n?null:cap,
   reportedDebt:aggregateConflict||termConflict?null:debt,reportedLongTermDebt:reportedTerm,combinedTermDebtAndFinanceLeases:combinedLeases,financeLeases,operatingLeases,
   debtConflict:aggregateConflict||termConflict,cash:get(b,"CashAndCashEquivalentsAtCarryingValue"),assets};
 };
 const opening=balanceMetrics(e.opening),closing=balanceMetrics(e.closing);
 const applicability=assessIndustryMetricApplicability(industry,{cik:e.cik,asOf:context.asOf});
 const sectorAllowed=applicability.status==="RESEARCH_ONLY"&&applicability.dcfApplicability!=="SPECIALIZED_MODEL_REQUIRED";
 const avgDen=add(opening.capitalEmployed,closing.capitalEmployed),oi=signed(s.operatingIncome);
 const metrics={
  openingCapitalEmployed:sectorAllowed?str(opening.capitalEmployed):null,closingCapitalEmployed:sectorAllowed?str(closing.capitalEmployed):null,
  returnOnCapitalEmployed:sectorAllowed&&oi!==null?ratio(2n*oi,avgDen):null,
  reportedLongAndShortTermDebt:str(closing.reportedDebt),reportedLongAndShortTermDebtLessCash:str(sub(closing.reportedDebt,closing.cash)),
  reportedLongTermDebt:str(closing.reportedLongTermDebt),reportedTermDebtAndFinanceLeaseSubtotal:str(closing.combinedTermDebtAndFinanceLeases),
  reportedFinanceLeaseSubtotal:str(closing.financeLeases),reportedOperatingLeaseSubtotal:str(closing.operatingLeases),
  reportedDebtToAssets:ratio(closing.reportedDebt,closing.assets)
 };
 return {status:"RESEARCH_ONLY" as const,authority:"NONE" as const,reason:null,revisionId:e.revisionId,metrics,
  balanceEquation:{opening:opening.equation,closing:closing.equation},debtConflict:{opening:opening.debtConflict,closing:closing.debtConflict},
  sectorApplicability:applicability.dcfApplicability,reviewedRoic:null,reviewedEbitda:null,comprehensiveDebt:null};
}
