import {createHash} from "node:crypto";
import {z} from "zod";
import type {normalizeSecIssuerAnnualResearch} from "../../market-data-core/secAnnualStatements";
import {calculateAnnualMetrics} from "./fundamentalAnalysis";
type Annual=ReturnType<typeof normalizeSecIssuerAnnualResearch>;
const time=z.iso.datetime({precision:3}),day=z.iso.date();
const integer=z.string().regex(/^-?(?:0|[1-9][0-9]{0,23})$/);
const row=z.object({namespace:z.string().min(1).max(512),tag:z.string().min(1).max(256),scope:z.enum(["STANDARD_FACT","CONCEPT_REVIEW_REQUIRED"]),status:z.enum(["REPORTED","CONFLICT","INVALID"]),value:integer.nullable()}).strict();
const schema=z.object({cik:z.string().regex(/^[0-9]{10}$/),accession:z.string().regex(/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/),acceptedAt:z.string(),sourceUri:z.string().max(512),contentHash:z.string().regex(/^[a-f0-9]{64}$/),observedAt:time,authority:z.literal("NONE"),canonicalPromotion:z.literal(false),periodStart:day,periodEnd:day,rows:z.array(row).max(500)}).strict();
const revenueTags=["RevenueFromContractWithCustomerExcludingAssessedTax","Revenues","SalesRevenueNet"];
const fields=[
 ["revenue",revenueTags],["operatingIncome",["OperatingIncomeLoss"]],
 ["operatingCashFlow",["NetCashProvidedByUsedInOperatingActivities"]],
 ["capexOutflow",["PaymentsToAcquirePropertyPlantAndEquipment"]]
] as const;
const fallback=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,canonicalPromotion:false as const,metrics:null,alternativeMetrics:null,recoveredFields:[] as string[],revisionId:null});
/** Trusted local original-instance reader only, not client JSON. The ordinary
 * annual research stays immutable; this produces separately hashed current
 * research, never a canonical envelope, DCF input or accounting posting. */
export function reconcileOriginalAnnualResearch(annual:Annual,raw:unknown,asOf:string){
 const p=schema.safeParse(raw);
 if(!p.success||!time.safeParse(asOf).success)return fallback("ORIGINAL_SCHEMA_INVALID");
 const d=p.data,base=annual.current,at=Date.parse(asOf),observed=Date.parse(d.observedAt);
 const prefix="https://www.sec.gov/Archives/edgar/data/"+String(Number(annual.cik))+"/"+annual.accession.replaceAll("-","")+"/";
 if(d.cik!==annual.cik||d.accession!==annual.accession||Date.parse(d.acceptedAt)!==Date.parse(annual.filingAcceptedAt)||
    d.periodStart!==base.periodStart||d.periodEnd!==base.periodEnd||base.accountingBasis!=="US_GAAP"||base.reportingCurrency!=="USD"||
    !d.sourceUri.startsWith(prefix)||!(/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}_htm\.xml$/).test(d.sourceUri.slice(prefix.length))||
    d.sourceUri.slice(prefix.length).includes("..")||observed<Date.parse(annual.observedAt)||observed>at||at-observed>300000||
    observed-Date.parse(annual.observedAt)>300000)return fallback("ORIGINAL_PROVENANCE_MISMATCH");
 if(new Set(d.rows.map(r=>r.namespace+"\u0000"+r.tag)).size!==d.rows.length||
    d.rows.some(r=>(r.status==="REPORTED")!==(r.value!==null)))return fallback("ORIGINAL_FACT_CONFLICT");
 const standard=(tag:string)=>{
   const matches=d.rows.filter(r=>r.tag===tag&&r.scope==="STANDARD_FACT"&&/^https?:\/\/fasb\.org\/us-gaap\/[0-9]{4}(?:-[0-9]{2}-[0-9]{2})?$/.test(r.namespace));
   if(!matches.length)return {status:"MISSING" as const,value:null};
   if(matches.length!==1||matches[0].status!=="REPORTED"||matches[0].value===null)return {status:"CONFLICT" as const,value:null};
   return {status:"AVAILABLE" as const,value:matches[0].value};
 };
 let agreements=0;
 for(const f of annual.cashFlowFactEvidence.facts){
   const x=standard(f.tag);
   if(f.status==="AVAILABLE"&&x.status==="AVAILABLE"){
     if(f.value!==x.value)return fallback("ORIGINAL_API_VALUE_CONTRADICTION");
     agreements++;
   }else if(f.status==="CONFLICT"||f.status==="INVALID"||x.status==="CONFLICT"){
     return fallback("ORIGINAL_API_FACT_CONFLICT");
   }
 }
 // Anchor the file to the same independently normalized cash-flow fact.
 if(agreements<1||base.operatingCashFlow===null||standard("NetCashProvidedByUsedInOperatingActivities").value!==base.operatingCashFlow)
   return fallback("ORIGINAL_API_ANCHOR_MISSING");
 const current={...base},recoveredFields:string[]=[],fieldSources:Record<string,string[]>={};
 for(const [field,tags] of fields){
   if(current[field]!==null)continue;
   if(!tags.every(tag=>annual.cashFlowFactEvidence.facts.some(x=>x.tag===tag&&x.status==="MISSING")))continue;
   const facts=tags.map(tag=>({tag,...standard(tag)}));
   if(facts.some(f=>f.status==="CONFLICT"))continue;
   const present=facts.filter(f=>f.status==="AVAILABLE");
   const values=[...new Set(present.map(f=>f.value))];
   if(values.length!==1||values[0]===null||(field==="capexOutflow"&&values[0].startsWith("-")))continue;
   current[field]=values[0];recoveredFields.push(field);fieldSources[field]=present.map(f=>f.tag);
 }
 // These two concepts deliberately remain separate from net revenue and
 // total capex, even when the issuer reports no other standard tag.
 const incl=standard("RevenueFromContractWithCustomerIncludingAssessedTax").value;
 const machinery=standard("PaymentsToAcquireMachineryAndEquipment").value;
 const ratio=(n:string|null,b:string|null)=>{
   if(n===null||b===null||BigInt(b)<=0n)return null;
   const a=BigInt(n),den=BigInt(b),scaled=(a<0n?-a:a)*1000000n;
   const result=(scaled*2n+den)/(2n*den);
   return (a<0n?"-":"")+(result/1000000n)+"."+(result%1000000n).toString().padStart(6,"0");
 };
 const alternativeMetrics={
   reportedRevenueIncludingAssessedTax:incl,
   operatingIncomeOverRevenueIncludingAssessedTax:ratio(current.operatingIncome,incl),
   reportedMachineryAndEquipmentPurchases:machinery!==null&&!machinery.startsWith("-")?machinery:null,
   operatingCashFlowAfterMachineryAndEquipmentPurchases:machinery!==null&&!machinery.startsWith("-")&&current.operatingCashFlow!==null?(BigInt(current.operatingCashFlow)-BigInt(machinery)).toString():null,
   standardFcfSubstitution:false as const
 };
 const revisionId="sha256:"+createHash("sha256").update(JSON.stringify(["ORIGINAL_ANNUAL_RECONCILIATION_V1",annual.revisionIds,d.contentHash,d.observedAt,fieldSources,current,alternativeMetrics])).digest("hex");
 return {status:"RESEARCH_ONLY" as const,authority:"NONE" as const,canonicalPromotion:false as const,reason:null,revisionId,
   recoveredFields,fieldSources,originalSource:{uri:d.sourceUri,hash:d.contentHash,observedAt:d.observedAt},agreementCount:agreements,
   metrics:calculateAnnualMetrics(current,annual.prior),alternativeMetrics};
}
