import {createHash} from "node:crypto";
import {z} from "zod";
import type {SecFiling} from "./secAnnualStatements";
import type {AnnualFacts} from "./annualStatement";
type Obj=Record<string,unknown>;
const obj=(x:unknown):Obj=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Obj:{};
const day=z.iso.date(),time=z.iso.datetime({precision:3});
const definitions=[
 ["CommonStockDividendsPerShareDeclared","USD/shares","DECLARED_PER_SHARE"],
 ["PaymentsOfDividendsCommonStock","USD","COMMON_CASH_PAID"],
 ["PaymentsOfDividends","USD","REPORTED_CASH_PAID"],
 ["StockholdersEquityNoteStockSplitConversionRatio1","pure","REPORTED_SPLIT_RATIO"]
] as const;
type Fact={tag:string;unit:string;meaning:string;periodStart:string|null;periodEnd:string|null;value:string|null;status:"AVAILABLE"|"MISSING"|"CONFLICT"};
function decimal(x:unknown,integer:boolean):string|null{
 if(typeof x!=="number"||!Number.isFinite(x)||x<0||x>Number.MAX_SAFE_INTEGER)return null;
 if(integer&&!Number.isSafeInteger(x))return null;
 const s=String(x);return /^(?:0|[1-9][0-9]{0,15})(?:[.][0-9]{1,12})?$/.test(s)?s:null;
}
/** Filing-level XBRL disclosures only. Accounting periods are NOT ex-dates,
 * payment dates, class identity or complete corporate-action coverage.
 * Reuse the already fetched SEC Company Facts, no extra requests. */
export function collectSecDistributionEvidence(root:unknown,cik:string,f:SecFiling,history:readonly AnnualFacts[],observedAt:string){
 time.parse(observedAt);time.parse(f.acceptedAt);
 if(!/^[0-9]{10}$/.test(cik)||cik==="0000000000"||String(obj(root).cik).padStart(10,"0")!==cik||
 f.acceptedAt>observedAt||f.form!=="10-K"||history.length<1||history.length>3)throw Error("SEC_DISTRIBUTION_CONTEXT_INVALID");
 const gaap=obj(obj(obj(root).facts)["us-gaap"]);
 const facts:Fact[]=[];
 for(const [tag,unit,meaning] of definitions){
   const values=obj(obj(gaap[tag]).units)[unit];
   const rows=Array.isArray(values)&&values.length<=20000?values.map(obj).filter(x=>x.accn===f.accn&&x.form===f.form&&x.filed===f.filed&&
    day.safeParse(x.end).success&&String(x.end)<=f.reportDate):[];
   if(meaning==="REPORTED_SPLIT_RATIO"){
     // Preserve only dated filing contexts. Never guess a split effective date.
     const selected=rows.filter(x=>x.start===undefined||day.safeParse(x.start).success&&String(x.start)<=String(x.end));
     const groups=new Map<string,Obj[]>();
     for(const row of selected){const k=JSON.stringify([row.start??null,row.end]);const g=groups.get(k)??[];g.push(row);groups.set(k,g);}
     if(groups.size>100){facts.push({tag,unit,meaning,periodStart:null,periodEnd:null,value:null,status:"CONFLICT"});continue;}
     if(groups.size===0)facts.push({tag,unit,meaning,periodStart:null,periodEnd:null,value:null,status:"MISSING"});
     for(const group of groups.values()){
       const v=group.map(x=>decimal(x.val,false));
       const valid=v.every(x=>x!==null&&Number(x)>0)&&new Set(v).size===1;
       facts.push({tag,unit,meaning,periodStart:typeof group[0].start==="string"?group[0].start:null,periodEnd:String(group[0].end),value:valid?v[0]:null,status:valid?"AVAILABLE":"CONFLICT"});
     }
     continue;
   }
   for(const period of history){
     const matches=rows.filter(x=>x.start===period.periodStart&&x.end===period.periodEnd);
     const v=matches.map(x=>decimal(x.val,unit==="USD"));
     const valid=v.length>0&&v.every(x=>x!==null)&&new Set(v).size===1;
     facts.push({tag,unit,meaning,periodStart:period.periodStart,periodEnd:period.periodEnd,value:valid?v[0]:null,
      status:matches.length===0?"MISSING":valid?"AVAILABLE":"CONFLICT"});
   }
 }
 return {status:facts.some(x=>x.status==="AVAILABLE")?"PARTIAL" as const:"UNAVAILABLE" as const,
  authority:"NONE" as const,cik,accession:f.accn,observedAt,filingAcceptedAt:f.acceptedAt,
  sourceUri:"https://www.sec.gov/Archives/edgar/data/"+String(Number(cik))+"/"+f.accn.replaceAll("-","")+"/"+f.accn+"-index.htm",
  revisionId:"sha256:"+createHash("sha256").update(JSON.stringify([cik,f.accn,facts])).digest("hex"),
  facts,events:null,coverage:null,totalReturnAuthority:"NONE" as const,
  limitations:["FILING_PERIODS_NOT_EX_DATES","POSSIBLY_RESTATED_PER_SHARE_AMOUNTS","CASH_PAID_TAGS_MAY_OVERLAP","SPLIT_RATIO_DIRECTION_AND_EFFECTIVE_DATE_UNREVIEWED","NO_EVENT_COMPLETENESS","NO_TOTAL_RETURN_AUTHORITY"]};
}
