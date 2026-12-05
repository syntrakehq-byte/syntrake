import {createHash} from "node:crypto";
import {z} from "zod";

export const ISSUER_ACTION_RESEARCH_POLICY="issuer-public-factual-action-date-research-v1";
const registry={
 AAPL:{cik:"0000320193",currency:"USD",url:"https://investor.apple.com/dividend-history/"},
 MSFT:{cik:"0000789019",currency:"USD",url:"https://www.microsoft.com/en-us/investor/dividends-and-stock-history"}
} as const;
type Issuer=keyof typeof registry;
const issuerSchema=z.enum(["AAPL","MSFT"]),time=z.iso.datetime({precision:3}),day=z.iso.date();
const hash=(x:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(x)).digest("hex");
const monthNames=["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
function text(s:string){
 return s.replace(/<[^>]*>/g," ").replace(/&nbsp;|&#160;|&#xA0;/gi," ").replace(/&amp;/gi,"&").replace(/&#36;|&#x24;/gi,"$").replace(/\s+/g," ").trim();
}
function date(s:string){
 const m=/^([A-Za-z]{3,9})\s+(\d{1,2})\s*,\s*(\d{4})$/.exec(s);
 if(!m)throw Error("ISSUER_ACTION_DATE_INVALID");
 const month=monthNames.indexOf(m[1].slice(0,3).toLowerCase())+1;
 if(!month)throw Error("ISSUER_ACTION_DATE_INVALID");
 return day.parse(m[3]+"-"+String(month).padStart(2,"0")+"-"+m[2].padStart(2,"0"));
}
function dollars(s:string){
 const m=/^\$\s*((?:0|[1-9][0-9]{0,5})?(?:\.[0-9]{1,6})|[1-9][0-9]{0,5})$/.exec(s);
 if(!m||Number(m[1])<=0)throw Error("ISSUER_ACTION_AMOUNT_INVALID");
 return m[1].startsWith(".")?"0"+m[1]:m[1];
}
function tables(html:string){
 if(Buffer.byteLength(html)>3000000)throw Error("ISSUER_ACTION_BODY_TOO_LARGE");
 // Treat HTML as untrusted text, never execute scripts or follow page links.
 const clean=html.replace(/<!--[\s\S]*?-->/g,"").replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,"");
 return [...clean.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi)].map(table=>
 [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].map(row=>
 [...row[1].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].map(cell=>text(cell[2]))));
}
type Candidate={kind:"CASH_DISTRIBUTION"|"SPLIT";declaredDate:string;recordDate:string;paymentDate:string|null;
 exDate:string|null;amountPerShare:string|null;newShares:string|null;oldShares:string|null;reportedType:string};
function parseApple(html:string):Candidate[]{
 const expected=["declared","record","payable","amount","type"];
 const candidates=tables(html).filter(rows=>rows.some(row=>row.map(x=>x.toLowerCase()).join("|")===expected.join("|")));
 if(candidates.length!==1)throw Error("APPLE_ACTION_TABLE_UNRESOLVED");
 const rows=candidates[0],header=rows.findIndex(r=>r.map(x=>x.toLowerCase()).join("|")===expected.join("|"));
 if(!/first date shares trade on a split-adjusted basis/i.test(text(html)))throw Error("APPLE_SPLIT_DATE_SEMANTICS_UNVERIFIED");
 return rows.slice(header+1).filter(r=>r.some(Boolean)).map(r=>{
  if(r.length!==5)throw Error("APPLE_ACTION_ROW_INVALID");
  const [declared,record,payable,amount,kind]=r;
  const declaredDate=date(declared),recordDate=date(record);
  const split=/^([1-9][0-9]{0,5})-for-([1-9][0-9]{0,5}) Stock Split$/i.exec(kind);
  if(split){
   if(!/\*\s*$/.test(payable)||amount!=="N/A")throw Error("APPLE_SPLIT_DATE_UNVERIFIED");
   return {kind:"SPLIT",declaredDate,recordDate,exDate:date(payable.replace(/\s*\*\s*$/,"")),paymentDate:null,amountPerShare:null,newShares:split[1],oldShares:split[2],reportedType:"STOCK_SPLIT"};
  }
  if(kind!=="Regular Cash"&&kind!=="Special Cash")throw Error("APPLE_ACTION_UNSUPPORTED");
  // Record date is deliberately not substituted for an undisclosed ex-date.
  return {kind:"CASH_DISTRIBUTION",declaredDate,recordDate,paymentDate:date(payable),exDate:null,amountPerShare:dollars(amount),newShares:null,oldShares:null,reportedType:kind==="Regular Cash"?"REGULAR_CASH":"SPECIAL_CASH"};
 });
}
function parseMicrosoft(html:string):Candidate[]{
 const header="dividend period|amount|announcement date|ex-dividend date|record date|payable date";
 const result:Candidate[]=[];
 for(const table of tables(html)){
  const start=table.findIndex(row=>row.map(x=>x.toLowerCase()).join("|")===header);
  if(start<0)continue;
  for(const row of table.slice(start+1).filter(r=>r.some(Boolean))){
   if(row.length!==6)throw Error("MSFT_ACTION_ROW_INVALID");
   const [period,amount,declared,ex,record,payable]=row;
   if(!/^(?:[0-9]{4}|Special|Q[1-4]\s+[0-9]{4})$/i.test(period))throw Error("MSFT_ACTION_PERIOD_INVALID");
   result.push({kind:"CASH_DISTRIBUTION",declaredDate:date(declared),recordDate:date(record),paymentDate:date(payable),exDate:date(ex),
    amountPerShare:dollars(amount),newShares:null,oldShares:null,reportedType:"REPORTED_CASH"});
  }
 }
 if(!result.length)throw Error("MSFT_ACTION_TABLE_UNAVAILABLE");
 return result;
}
/** Registered issuer-owned pages provide partial factual corroboration only.
 * No global ticker identity, complete coverage, storage or redistribution grant.
 * An observed historical disclosure is not a historical PIT observation. */
export function parseIssuerActionDates(issuer:Issuer,html:string,observedAt:string){
 issuerSchema.parse(issuer);time.parse(observedAt);
 const config=registry[issuer],parsed=issuer==="AAPL"?parseApple(html):parseMicrosoft(html);
 if(!parsed.length||parsed.length>1000)throw Error("ISSUER_ACTION_COUNT_INVALID");
 const seen=new Set<string>();
 const events=parsed.map(row=>{
  if(row.declaredDate>observedAt.slice(0,10)||row.recordDate<row.declaredDate||
   (row.paymentDate!==null&&row.paymentDate<row.recordDate)||(row.exDate!==null&&row.exDate<row.declaredDate))
    throw Error("ISSUER_ACTION_CHRONOLOGY_INVALID");
  const sourceRevisionId=hash([config.cik,config.url,row]);
  if(seen.has(sourceRevisionId))throw Error("ISSUER_ACTION_DUPLICATE");
  seen.add(sourceRevisionId);
  return {...row,sourceRevisionId};
 });
 return {status:"PARTIAL" as const,authority:"NONE" as const,scope:"ISSUER_DISCLOSURE_RESEARCH_ONLY" as const,
  issuer,cik:config.cik,currency:config.currency,sourceUri:config.url,observedAt,revisionId:hash([config.url,events]),
  events,coverage:null,canonicalInstrumentId:null,canonicalListingId:null,totalReturnAuthority:"NONE" as const,
  rights:{policyId:ISSUER_ACTION_RESEARCH_POLICY,storageAllowed:false,redistributionAllowed:false},
  limitations:["REGISTERED_ISSUER_PAGES_ONLY","CURRENT_OBSERVATION_NOT_HISTORICAL_PIT","NO_COMPLETE_ACTION_COVERAGE","NO_AUTOMATIC_RETURN_ADJUSTMENT","NO_REDISTRIBUTION"]};
}
export async function readIssuerActionDates(issuer:Issuer,options:{approvedRightsPolicyIds:readonly string[];clock?:()=>Date;transport?:typeof fetch}){
 issuerSchema.parse(issuer);
 if(!options.approvedRightsPolicyIds.includes(ISSUER_ACTION_RESEARCH_POLICY))return {status:"LICENSE_BLOCKED" as const,authority:"NONE" as const,reason:"RIGHTS_UNAPPROVED"};
 const url=registry[issuer].url,transport=options.transport??fetch;
 try{
  const response=await transport(url,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000),headers:{Accept:"text/html","User-Agent":"SYNTRAKE Research"}});
  if(!response.ok)return {status:"UNAVAILABLE" as const,authority:"NONE" as const,reason:"ISSUER_HTTP_"+response.status};
  const reader=response.body?.getReader();if(!reader)throw Error("BODY_MISSING");
  let raw="",bytes=0;const dec=new TextDecoder("utf-8",{fatal:true});
  try{while(true){const p=await reader.read();if(p.done)break;bytes+=p.value.byteLength;if(bytes>3000000){void reader.cancel();throw Error("BODY_TOO_LARGE");}raw+=dec.decode(p.value,{stream:true});}raw+=dec.decode();}finally{reader.releaseLock();}
  return parseIssuerActionDates(issuer,raw,(options.clock??(()=>new Date()))().toISOString());
 }catch{return {status:"UNAVAILABLE" as const,authority:"NONE" as const,reason:"ISSUER_SOURCE_INVALID_OR_UNAVAILABLE"};}
}
