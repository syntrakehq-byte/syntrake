import {createHash} from "node:crypto";
import {z} from "zod";
import {acceptFinancialQualityProfile,type FinancialQualityInput} from "./financialQuality";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";

const definitions=[
 {id:"OPERATING_MARGIN",metric:"operatingMargin",family:"QUALITY"},
 {id:"NET_MARGIN",metric:"netMargin",family:"QUALITY"},
 {id:"CFO_LESS_CAPEX_MARGIN",metric:"freeCashFlowMargin",family:"QUALITY"},
 {id:"ANNUAL_REVENUE_GROWTH",metric:"revenueGrowth",family:"GROWTH"}
] as const;
const unavailableFamilies={VALUE:"REVIEWED_EQUITY_VALUATION_REQUIRED",MOMENTUM:"CERTIFIED_TOTAL_RETURN_REQUIRED",
 LOW_VOLATILITY:"CERTIFIED_TOTAL_RETURN_REQUIRED",MULTIFACTOR:"EMPIRICAL_CALIBRATION_AND_VALIDATION_REQUIRED"} as const;
function atoms(s:string){const [w,f]=s.replace(/^-/, "").split(".");return (BigInt(w)*1000000n+BigInt(f))*(s.startsWith("-")?-1n:1n);}
function percentile(n:number,d:number){return ((BigInt(n)*10000n+BigInt(d)/2n)/BigInt(d)).toString();}
const time=z.iso.datetime({precision:3});
/** Versioned raw features from the existing trusted SEC research boundary.
 * No predictive factor premium, quality composite or instrument eligibility.
 * Profiles are not authenticated by schema validation alone. */
export function describeIssuerFactors(raw:unknown,asOf:string,approvedRightsPolicyIds:readonly string[]){
 time.parse(asOf);
 const p=acceptFinancialQualityProfile(raw,asOf);
 if(!p||!approvedRightsPolicyIds.includes(SEC_ANNUAL_POLICY))return {status:"UNAVAILABLE" as const,authority:"NONE" as const,features:null};
 const features=definitions.map(d=>{
  const m=p.metrics[d.metric],priorRequired=d.metric==="revenueGrowth";
  const valid=m.value!==null&&(!priorRequired||p.revisionIds.length===2);
  return {...d,version:"1.0",direction:"HIGHER_OBSERVED_VALUE" as const,value:valid?m.value:null,
   reason:valid?null:priorRequired&&p.revisionIds.length!==2?"PRIOR_PERIOD_UNAVAILABLE":m.reason,
   unit:"RATIO" as const,revisionIds:priorRequired?p.revisionIds:[p.revisionIds[0]]};
 });
 return {status:features.some(f=>f.value!==null)?"PARTIAL" as const:"UNAVAILABLE" as const,
 authority:"NONE" as const,scope:"ISSUER_FACTOR_RESEARCH_ONLY" as const,cik:p.cik,asOf,periodEnd:p.periodEnd,
 industryCode:p.industry?.code??null,features,unavailableFamilies,compositeScore:null,investmentRanking:null,
 limitations:["CURRENT_ANNUAL_OBSERVATION","QUALITY_PROXIES_NOT_COMPLETE_QUALITY_FACTOR","NO_ROIC_OR_LEVERAGE_INFERENCE","NO_EXPECTED_RETURN_ESTIMATE"]};
}
/** Descriptive empirical midranks within a caller-declared same-SIC sample,
 * not sector population percentiles, model forecasts or investment rankings.
 * All members must pass validation. Equal values share the same percentile;
 * no missing-value imputation, dropping members, or cross-industry pooling.
 * Ten observations is an engineering minimum, not a statistical guarantee. */
export function compareFactorSample(input:{profiles:readonly unknown[];asOf:string;approvedRightsPolicyIds:readonly string[];sampleId:string}){
 const fail=(reason:string)=>({status:"UNAVAILABLE" as const,authority:"NONE" as const,reason,rows:null,investmentRanking:null});
 time.parse(input.asOf);
 if(!z.string().min(1).max(128).safeParse(input.sampleId).success||!input.approvedRightsPolicyIds.includes(SEC_ANNUAL_POLICY))return fail("SAMPLE_OR_RIGHTS_INVALID");
 if(input.profiles.length<10||input.profiles.length>200)return fail("SAMPLE_SIZE_UNSUPPORTED");
 const validated=input.profiles.map(p=>acceptFinancialQualityProfile(p,input.asOf));
 if(validated.some(p=>p===null))return fail("INVALID_OR_STALE_PROFILE");
 const rows=(validated as FinancialQualityInput[]).sort((a,b)=>a.cik.localeCompare(b.cik)),first=rows[0];
 if(new Set(rows.map(p=>p.cik)).size!==rows.length)return fail("DUPLICATE_ISSUER");
 if(!first.industry||rows.some(p=>!p.industry||p.industry.code!==first.industry!.code))return fail("INDUSTRY_MISMATCH");
 if(rows.some(p=>p.reportingCurrency!==first.reportingCurrency||p.accountingBasis!==first.accountingBasis))return fail("ACCOUNTING_BASIS_OR_CURRENCY_MISMATCH");
 const periods=rows.map(p=>Date.parse(p.periodEnd));
 if(Math.max(...periods)-Math.min(...periods)>120*86400000)return fail("PERIOD_MISMATCH");
 if(rows.some(p=>p.revisionIds.length!==2||definitions.some(d=>p.metrics[d.metric].value===null)))return fail("INCOMPLETE_FACTOR_SAMPLE");
 const samples=definitions.map(d=>({...d,values:rows.map(p=>atoms(p.metrics[d.metric].value!))}));
 const output=rows.map((p,i)=>({cik:p.cik,periodEnd:p.periodEnd,revisionIds:[...p.revisionIds,p.industry!.revisionId],
  features:samples.map(s=>{
   const less=s.values.filter(v=>v<s.values[i]).length,equal=s.values.filter(v=>v===s.values[i]).length;
   // Mid-distribution percentile: (less + half of ties) / N.
   return {id:s.id,version:"1.0",rawValue:p.metrics[s.metric].value,percentileBps:percentile(2*less+equal,2*rows.length)};
  })}));
 return {status:"AVAILABLE" as const,authority:"NONE" as const,scope:"DECLARED_SAMPLE_DESCRIPTIVE_MIDRANKS" as const,
  sampleId:input.sampleId,asOf:input.asOf,industryCode:first.industry.code,sampleSize:rows.length,rows:output,
  revisionId:"sha256:"+createHash("sha256").update(JSON.stringify([input.sampleId,input.asOf,output])).digest("hex"),
  populationRepresentativeness:null,compositeScore:null,investmentRanking:null,unavailableFamilies,
  limitations:["NOT_A_REPRESENTATIVE_SECTOR_SAMPLE","NO_BACKTEST_OR_FACTOR_PREMIUM","NO_INVESTMENT_AUTHORITY"]};
}
