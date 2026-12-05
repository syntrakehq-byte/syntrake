import {createHash} from "node:crypto";
import {z} from "zod";
export const IMPLIED_ERP_SOURCE="https://pages.stern.nyu.edu/adamodar/New_Home_Page/home.htm";
export const IMPLIED_ERP_RESEARCH_POLICY="nyu-damodaran-published-erp-private-research-v1";
const time=z.iso.datetime({precision:3});
const date=z.iso.date();
const months=["January","February","March","April","May","June","July","August","September","October","November","December"];
const pct="([0-9]{1,2}(?:\\.[0-9]{1,2})?)";
const hash=(v:string)=>createHash("sha256").update(v).digest("hex");
function plain(html:string){
 return html.replace(/<!--[\s\S]*?-->/g," ").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi," ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi," ")
 .replace(/<[^>]+>/g," ").replace(/&nbsp;|&#160;|&#xA0;/gi," ").replace(/&amp;|&#38;/gi,"&").replace(/\s+/g," ").trim();
}
function toBps(s:string){const [w,f=""]=s.split(".");return Number(w)*100+Number(f.padEnd(2,"0"));}
const schema=z.object({
 scope:z.literal("PUBLISHED_US_IMPLIED_ERP_RESEARCH"),authority:z.literal("NONE"),currency:z.literal("USD"),
 method:z.literal("TRAILING_12_MONTH_ADJUSTED_PAYOUT"),estimateDate:date,observedAt:time,
 equityRiskPremiumBps:z.number().int().min(0).max(3000),pairedTreasuryBps:z.number().int().min(0).max(2000),
 sourceUri:z.literal(IMPLIED_ERP_SOURCE),sourceHash:z.string().regex(/^[a-f0-9]{64}$/),
 rightsPolicyId:z.literal(IMPLIED_ERP_RESEARCH_POLICY),revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/)
}).strict();
export type PublishedImpliedErp=z.infer<typeof schema>;
function fresh(d:string,at:string){const age=(Date.parse(at.slice(0,10))-Date.parse(d))/86400000;return age>=0&&age<=45;}
/** Parse only the explicitly dated current monthly estimate, not the previous
 * month or one of the alternate payout methods. The source's Treasury rate
 * stays paired with the estimate. No CAPM authorization or market data storage. */
export function parsePublishedImpliedErp(html:string,observedAt:string):PublishedImpliedErp{
 time.parse(observedAt);if(Buffer.byteLength(html)>2000000)throw Error("ERP_SOURCE_OVERSIZE");
 const text=plain(html);
 const starts=[...text.matchAll(new RegExp("Implied ERP on ("+months.join("|")+")\\s+(\\d{1,2}),\\s+(\\d{4})\\s*=\\s*"+pct+"\\s*%\\s*\\(Trailing 12 month, with adjusted payout\\)","g"))];
 if(starts.length!==1)throw Error("ERP_CURRENT_ESTIMATE_UNRESOLVED");
 const m=starts[0],month=months.indexOf(m[1])+1;
 const estimateDate=date.parse(m[3]+"-"+String(month).padStart(2,"0")+"-"+m[2].padStart(2,"0"));
 if(!estimateDate.endsWith("-01")||!fresh(estimateDate,observedAt))throw Error("ERP_ESTIMATE_STALE_OR_FUTURE");
 const tail=text.slice(m.index!+m[0].length);
 const next=tail.search(/Implied ERP in previous month|Downloadable datasets/i);
 const segment=tail.slice(0,next<0?1000:Math.min(next,1000));
 const rates=[...segment.matchAll(new RegExp("with the US treasury rate of\\s*"+pct+"\\s*%\\s+used as the riskfree rate in US dollars","gi"))];
 if(rates.length!==1)throw Error("ERP_PAIRED_RATE_UNRESOLVED");
 const v={scope:"PUBLISHED_US_IMPLIED_ERP_RESEARCH" as const,authority:"NONE" as const,currency:"USD" as const,
  method:"TRAILING_12_MONTH_ADJUSTED_PAYOUT" as const,estimateDate,observedAt,
  equityRiskPremiumBps:toBps(m[4]),pairedTreasuryBps:toBps(rates[0][1]),sourceUri:IMPLIED_ERP_SOURCE,
  sourceHash:hash(html),rightsPolicyId:IMPLIED_ERP_RESEARCH_POLICY};
 return schema.parse({...v,revisionId:"sha256:"+hash(JSON.stringify(v))});
}
export function validatePublishedImpliedErp(raw:unknown,asOf:string,approvedRights:readonly string[]){
 const p=schema.safeParse(raw);if(!p.success||!time.safeParse(asOf).success||!approvedRights.includes(IMPLIED_ERP_RESEARCH_POLICY))return null;
 const {revisionId,...v}=p.data;
 if(revisionId!=="sha256:"+hash(JSON.stringify(v))||v.observedAt>asOf||Date.parse(asOf)-Date.parse(v.observedAt)>300000||!fresh(v.estimateDate,asOf)||!fresh(v.estimateDate,v.observedAt)||!v.estimateDate.endsWith("-01"))return null;
 return p.data;
}
export async function readPublishedImpliedErp(options:{approvedRightsPolicyIds:readonly string[];transport?:typeof fetch;clock?:()=>Date}):Promise<PublishedImpliedErp|null>{
 if(!options.approvedRightsPolicyIds.includes(IMPLIED_ERP_RESEARCH_POLICY))return null;
 try{
  const res=await (options.transport??fetch)(IMPLIED_ERP_SOURCE,{headers:{Accept:"text/html"},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!res.ok)return null;
  const reader=res.body?.getReader();if(!reader)return null;
  const decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
  try{while(true){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;if(size>2000000){void reader.cancel();return null;}raw+=decoder.decode(x.value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
  return parsePublishedImpliedErp(raw,(options.clock??(()=>new Date()))().toISOString());
 }catch{return null;}
}
