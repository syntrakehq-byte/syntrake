import {createHash} from "node:crypto";
import {z} from "zod";
import type {SecFiling} from "./secAnnualStatements";
const amount=z.string().regex(/^(?:0|[1-9][0-9]{0,23})$/);
const fact=z.discriminatedUnion("status",[
 z.object({status:z.literal("AVAILABLE"),value:amount}).strict(),
 z.object({status:z.enum(["MISSING","CONFLICT"]),value:z.null()}).strict()
]);
export const debtFactSchema=z.object({
 interestExpense:fact,interestAndDebtExpense:fact,interestPaid:fact,
 longTermDebtCurrent:fact,longTermDebtNoncurrent:fact,longTermDebtFairValue:fact
}).strict();
const rowSchema=z.object({periodStart:z.iso.date(),periodEnd:z.iso.date(),facts:debtFactSchema}).strict();
export const debtEvidenceSchema=z.object({scope:z.literal("SEC_REPORTED_DEBT_FINANCING_FACTS"),authority:z.literal("NONE"),
 cik:z.string().regex(/^[0-9]{10}$/),accession:z.string().regex(/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/),
 filingAcceptedAt:z.iso.datetime({precision:3}),observedAt:z.iso.datetime({precision:3}),currency:z.literal("USD"),
 sourceUri:z.string(),rightsPolicyId:z.literal("sec-public-filing-facts-current-read-v1"),
 periods:z.array(rowSchema).min(1).max(3),revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/)}).strict();
type Obj=Record<string,unknown>;
function obj(x:unknown):Obj{return x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Obj:{};}
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
/** Original annual accession only. No summing overlapping interest tags or
 * inferring a missing debt balance is zero. Fair value is only the reported
 * long-term debt subtotal, not a contemporaneous market-value capital weight. */
export function collectSecDebtFinancingFacts(root:unknown,cik:string,f:SecFiling,history:readonly {periodStart:string;periodEnd:string}[],observedAt:string){
 if(String(obj(root).cik).padStart(10,"0")!==cik||f.form!=="10-K"||history[0]?.periodEnd!==f.reportDate)throw Error("SEC_DEBT_IDENTITY_INVALID");
 const gaap=obj(obj(obj(root).facts)["us-gaap"]);
 const periods=history.map(h=>{
  const pick=(tag:string,instant:boolean):z.infer<typeof fact>=>{
   const unit=obj(obj(gaap[tag]).units).USD;
   if(!Array.isArray(unit))return {status:"MISSING",value:null};
   if(unit.length>20000)return {status:"CONFLICT",value:null};
   const rows=unit.map(obj).filter(x=>x.accn===f.accn&&x.form===f.form&&x.filed===f.filed&&x.end===h.periodEnd&&(instant?x.start===undefined:x.start===h.periodStart));
   if(!rows.length)return {status:"MISSING",value:null};
   if(rows.some(x=>typeof x.val!=="number"||!Number.isSafeInteger(x.val)||x.val<0))return {status:"CONFLICT",value:null};
   const values=[...new Set(rows.map(x=>String(x.val)))];
   return values.length===1?{status:"AVAILABLE",value:values[0]}:{status:"CONFLICT",value:null};
  };
  return {periodStart:h.periodStart,periodEnd:h.periodEnd,facts:{
   interestExpense:pick("InterestExpense",false),interestAndDebtExpense:pick("InterestAndDebtExpense",false),
   interestPaid:pick("InterestPaidNet",false),longTermDebtCurrent:pick("LongTermDebtCurrent",true),
   longTermDebtNoncurrent:pick("LongTermDebtNoncurrent",true),longTermDebtFairValue:pick("LongTermDebtFairValue",true)}};
 });
 const v={scope:"SEC_REPORTED_DEBT_FINANCING_FACTS" as const,authority:"NONE" as const,cik,accession:f.accn,filingAcceptedAt:f.acceptedAt,observedAt,currency:"USD" as const,
 sourceUri:"https://www.sec.gov/Archives/edgar/data/"+String(Number(cik))+"/"+f.accn.replaceAll("-","")+"/"+f.accn+"-index.htm",rightsPolicyId:"sec-public-filing-facts-current-read-v1" as const,periods};
 return debtEvidenceSchema.parse({...v,revisionId:hash(v)});
}
export function validateSecDebtFinancingFacts(raw:unknown,asOf:string,rights:readonly string[]){
 const p=debtEvidenceSchema.safeParse(raw);if(!p.success||!z.iso.datetime({precision:3}).safeParse(asOf).success)return null;
 const {revisionId,...v}=p.data;
 if(hash(v)!==revisionId||!rights.includes(v.rightsPolicyId)||v.observedAt>asOf||Date.parse(asOf)-Date.parse(v.observedAt)>300000||
 v.filingAcceptedAt>v.observedAt||v.sourceUri!=="https://www.sec.gov/Archives/edgar/data/"+String(Number(v.cik))+"/"+v.accession.replaceAll("-","")+"/"+v.accession+"-index.htm")return null;
 const age=(Date.parse(asOf.slice(0,10))-Date.parse(v.periods[0].periodEnd))/86400000;
 if(age<0||age>450||v.periods[0].periodEnd>v.filingAcceptedAt.slice(0,10))return null;
 if(v.periods.some((h,i)=>{const d=(Date.parse(h.periodEnd)-Date.parse(h.periodStart))/86400000+1;return d<350||d>380||(i>0&&Date.parse(v.periods[i-1].periodStart)-Date.parse(h.periodEnd)!==86400000);}))return null;
 return p.data;
}
