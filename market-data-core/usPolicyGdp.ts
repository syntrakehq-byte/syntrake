import {createHash} from "node:crypto";
import {z} from "zod";
import {validateEnvelope,type DataEnvelope} from "./contracts";
export const NYFED_POLICY="nyfed-reference-rates-current-read-v1",BEA_POLICY="bea-public-nipa-current-read-v1";
const NYFED="https://markets.newyorkfed.org/api/rates/unsecured/effr/last/5.json";
const BEA="https://apps.bea.gov/api/data/";
const time=z.iso.datetime({precision:3}),day=z.iso.date();
const rate=z.number().finite().min(-20).max(100);
export const usPolicyGdpSchema=z.discriminatedUnion("series",[
 z.object({region:z.literal("US"),series:z.literal("FED_FUNDS"),period:day,effectiveRate:rate,targetLower:rate,targetUpper:rate,unit:z.literal("PERCENT"),revisionIndicator:z.string().max(40).nullable(),scope:z.literal("CURRENT_REVISION_ONLY")}).strict(),
 z.object({region:z.literal("US"),series:z.literal("REAL_GDP_QOQ_ANNUALIZED"),period:day,value:z.number().finite().min(-100).max(1000),unit:z.literal("PERCENT_ANNUALIZED"),scope:z.literal("CURRENT_REVISION_ONLY")}).strict()
]);
export type UsPolicyGdpValue=z.infer<typeof usPolicyGdpSchema>;
type Evidence=DataEnvelope<UsPolicyGdpValue>;
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
function envelope(value:UsPolicyGdpValue,at:string,provider:string,sourceId:string,uri:string,policyId:string):Evidence{
 return validateEnvelope({status:"AVAILABLE",value,revisionId:hash([provider,sourceId,value]),schemaVersion:"1.0",firstSeenAt:at,ingestedAt:at,asKnownAt:at,
 sourceRefs:[{provider,originalSourceId:sourceId,requestId:null,sourceDocumentUri:uri}],quality:{coverage:"FULL",flags:[]},
 rights:{policyId,display:true,retentionUntil:null}},(v):v is UsPolicyGdpValue=>usPolicyGdpSchema.safeParse(v).success);
}
export function parseNyFedRates(raw:unknown,at:string):Evidence[]{
 time.parse(at);
 const response=z.object({refRates:z.array(z.object({effectiveDate:day,type:z.literal("EFFR"),percentRate:rate,targetRateFrom:rate,targetRateTo:rate,
 revisionIndicator:z.string().max(40).nullish()})).min(1).max(5)}).parse(raw);
 const seen=new Set<string>();
 const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(at));
 const local=["year","month","day"].map(k=>parts.find(p=>p.type===k)?.value).join("-");
 return response.refRates.map(r=>{
  if(seen.has(r.effectiveDate)||r.effectiveDate>=local||r.targetRateFrom>r.targetRateTo)throw Error("NYFED_OBSERVATION_INVALID");
  seen.add(r.effectiveDate);
  return envelope({region:"US",series:"FED_FUNDS",period:r.effectiveDate,effectiveRate:r.percentRate,targetLower:r.targetRateFrom,targetUpper:r.targetRateTo,
    unit:"PERCENT",revisionIndicator:r.revisionIndicator??null,scope:"CURRENT_REVISION_ONLY"},at,"NYFED","EFFR",NYFED,NYFED_POLICY);
 });
}
const beaRow=z.object({TableName:z.literal("T10101"),SeriesCode:z.string(),LineNumber:z.string(),LineDescription:z.string(),TimePeriod:z.string(),DataValue:z.string(),CL_UNIT:z.string(),UNIT_MULT:z.string()});
export function parseBeaGdp(raw:unknown,at:string):Evidence[]{
 time.parse(at);
 const root=z.object({BEAAPI:z.object({Results:z.object({Data:z.array(beaRow).min(1).max(2000)})})}).parse(raw);
 // NIPA 1.1.1, line 1, A191RL: real GDP percent change at annual rates.
 const selected=root.BEAAPI.Results.Data.filter(r=>r.LineNumber==="1");
 if(!selected.length)throw Error("BEA_GDP_MISSING");
 const seen=new Set<string>();
 return selected.flatMap(r=>{
  const m=/^(\d{4})Q([1-4])$/.exec(r.TimePeriod);
  if(!m||r.SeriesCode!=="A191RL"||r.LineDescription.trim()!=="Gross domestic product"||
    r.CL_UNIT!=="Percent change"||r.UNIT_MULT!=="0")throw Error("BEA_GDP_SERIES_INVALID");
  const period=day.parse(m[1]+"-"+String((Number(m[2])-1)*3+1).padStart(2,"0")+"-01");
  const end=new Date(period+"T00:00:00Z");end.setUTCMonth(end.getUTCMonth()+3);
  if(seen.has(period)||end.toISOString().slice(0,10)>at.slice(0,10))throw Error("BEA_GDP_PERIOD_INVALID");
  seen.add(period);
  if(r.DataValue==="(NA)"||r.DataValue==="(N/A)")return [];
  if(!/^-?(?:0|[1-9][0-9]{0,3})(?:[.][0-9]{1,6})?$/.test(r.DataValue))throw Error("BEA_GDP_VALUE_INVALID");
  const v=usPolicyGdpSchema.parse({region:"US",series:"REAL_GDP_QOQ_ANNUALIZED",period,value:Number(r.DataValue),unit:"PERCENT_ANNUALIZED",scope:"CURRENT_REVISION_ONLY"});
  return [envelope(v,at,"US_BEA","T10101:A191RL","https://www.bea.gov/data/gdp/gross-domestic-product",BEA_POLICY)];
 });
}
async function bounded(url:string,transport:typeof fetch){
 const r=await transport(url,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000),headers:{Accept:"application/json"}});
 if(!r.ok)throw Error("MACRO_HTTP_"+r.status);
 const reader=r.body?.getReader();if(!reader)throw Error("MACRO_BODY_MISSING");
 let bytes=0,raw="";const dec=new TextDecoder("utf-8",{fatal:true});
 try{while(true){const p=await reader.read();if(p.done)break;bytes+=p.value.byteLength;if(bytes>2000000){void reader.cancel();throw Error("MACRO_BODY_TOO_LARGE");}raw+=dec.decode(p.value,{stream:true});}return JSON.parse(raw+dec.decode());}finally{reader.releaseLock();}
}
/** Server-owned key only. Never return the BEA request URI, key or upstream body.
 * No request to BEA without an approved policy and valid configured credential. */
export async function readUsPolicyGdp(options:{approvedRightsPolicyIds:readonly string[];beaApiKey?:string;clock?:()=>Date;transport?:typeof fetch}){
 const now=()=> (options.clock??(()=>new Date()))().toISOString(),transport=options.transport??fetch;
 const evidence:Evidence[]=[],sources:{provider:string;status:"AVAILABLE"|"UNAVAILABLE"|"LICENSE_BLOCKED";reason:string|null}[]=[];
 async function read(provider:string,policy:string,fn:()=>Promise<Evidence[]>){
  if(!options.approvedRightsPolicyIds.includes(policy)){sources.push({provider,status:"LICENSE_BLOCKED",reason:"RIGHTS_UNAPPROVED"});return;}
  if(provider==="US_BEA"&&!z.uuid().safeParse(options.beaApiKey).success){sources.push({provider,status:"UNAVAILABLE",reason:"BEA_KEY_NOT_CONFIGURED"});return;}
  try{const rows=await fn();if(!rows.length)throw Error("EMPTY");evidence.push(...rows);sources.push({provider,status:"AVAILABLE",reason:null});}
  catch(e){const code=e instanceof Error?e.message:"";sources.push({provider,status:"UNAVAILABLE",reason:/^MACRO_HTTP_[0-9]{3}$/.test(code)?code:"SOURCE_INVALID_OR_UNAVAILABLE"});}
 }
 await read("NYFED",NYFED_POLICY,async()=>parseNyFedRates(await bounded(NYFED,transport),now()));
 await read("US_BEA",BEA_POLICY,async()=>{
  const year=Number(now().slice(0,4)),params=new URLSearchParams({UserID:options.beaApiKey!,method:"GetData",DataSetName:"NIPA",TableName:"T10101",Frequency:"Q",Year:(year-1)+","+year,ResultFormat:"JSON"});
  return parseBeaGdp(await bounded(BEA+"?"+params,transport),now());
 });
 return {observedAt:now(),sources,evidence};
}
