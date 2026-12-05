import {createHash} from "node:crypto";
import {z} from "zod";
import {validateEnvelope,type DataEnvelope} from "./contracts";
export const EUROSTAT_POLICY="eurostat-public-statistics-current-read-v1",ECB_POLICY="ecb-public-statistics-current-read-v1";
const time=z.iso.datetime({precision:3}),day=z.iso.date();
const ROOT="https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/";
const series={
 HICP_YOY:{dataset:"prc_hicp_minr",dims:{freq:"M",unit:"RCH_A",coicop18:"TOTAL",geo:"EA21"}},
 REAL_GDP_QOQ:{dataset:"namq_10_gdp",dims:{freq:"Q",unit:"CLV_PCH_PRE",s_adj:"SCA",na_item:"B1GQ",geo:"EA21"}}
} as const;
type Series=keyof typeof series;
const key="FM.D.U2.EUR.4F.KR.DFR.LEV";
const ecbUrl="https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV?lastNObservations=3&format=csvdata&detail=dataonly";
function euroUrl(s:Series){return ROOT+series[s].dataset+"?"+new URLSearchParams({lang:"EN",...series[s].dims,lastTimePeriod:"4"});}
export const euroMacroSchema=z.object({region:z.literal("EURO_AREA"),geography:z.enum(["EA21","ECB_CHANGING_COMPOSITION"]),
 series:z.enum(["HICP_YOY","REAL_GDP_QOQ","ECB_DEPOSIT_RATE"]),period:day,value:z.number().finite().min(-100).max(100),
 unit:z.literal("PERCENT"),providerFlag:z.string().max(40).nullable(),scope:z.literal("CURRENT_REVISION_ONLY")}).strict();
export type EuroMacroValue=z.infer<typeof euroMacroSchema>;
type Evidence=DataEnvelope<EuroMacroValue>;
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
function envelope(value:EuroMacroValue,at:string,provider:string,sourceId:string,url:string,policyId:string):Evidence{
 return validateEnvelope({status:"AVAILABLE",value,revisionId:hash([provider,sourceId,value]),schemaVersion:"1.0",
 firstSeenAt:at,ingestedAt:at,asKnownAt:at,sourceRefs:[{provider,originalSourceId:sourceId,requestId:null,sourceDocumentUri:url}],
 quality:{coverage:"FULL",flags:[]},rights:{policyId,display:true,retentionUntil:null}},(v):v is EuroMacroValue=>euroMacroSchema.safeParse(v).success);
}
const obj=(x:unknown):Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{};
const index=(x:unknown)=>{
 if(Array.isArray(x)&&x.every(v=>typeof v==="string"))return Object.fromEntries(x.map((v,i)=>[v,i]));
 return z.record(z.string(),z.number().int().min(0).max(20)).parse(x);
};
/** JSON-stat single-series response: verify each requested dimension, use the
 * explicit time index, and preserve provider status flags including estimates. */
export function parseEurostatMacro(raw:unknown,s:Series,at:string):Evidence[]{
 time.parse(at);const root=obj(raw);
 if(root.class!=="dataset")throw Error("EUROSTAT_DATASET_INVALID");
 const ids=z.array(z.string()).parse(root.id),sizes=z.array(z.number().int().positive()).parse(root.size);
 const dims=series[s].dims,expected=[...Object.keys(dims),"time"];
 if(ids.length!==expected.length||sizes.length!==ids.length||new Set(ids).size!==ids.length||!expected.every(x=>ids.includes(x)))throw Error("EUROSTAT_DIMENSIONS_INVALID");
 const dimensions=obj(root.dimension);
 for(const [d,code] of Object.entries(dims)){
  const values=index(obj(obj(dimensions[d]).category).index);
  if(sizes[ids.indexOf(d)]!==1||Object.keys(values).length!==1||values[code]!==0)throw Error("EUROSTAT_SERIES_MISMATCH");
 }
 const periods=index(obj(obj(dimensions.time).category).index),n=sizes[ids.indexOf("time")];
 if(n>4||Object.keys(periods).length!==n||new Set(Object.values(periods)).size!==n||Object.values(periods).some(i=>i>=n))throw Error("EUROSTAT_TIME_INVALID");
 const values=Array.isArray(root.value)?root.value:obj(root.value);
 const flags=Array.isArray(root.status)?root.status:obj(root.status);
 const result:Evidence[]=[];
 for(const [period,i] of Object.entries(periods)){
  const month=s==="HICP_YOY"?/^(\d{4})-(0[1-9]|1[0-2])$/.exec(period):/^(\d{4})-Q([1-4])$/.exec(period);
  if(!month)throw Error("EUROSTAT_PERIOD_INVALID");
  const start=day.parse(month[1]+"-"+(s==="HICP_YOY"?month[2]:String((Number(month[2])-1)*3+1).padStart(2,"0"))+"-01");
  const end=new Date(start+"T00:00:00Z");end.setUTCMonth(end.getUTCMonth()+(s==="HICP_YOY"?1:3));
  if(end.toISOString().slice(0,10)>at.slice(0,10))throw Error("EUROSTAT_FUTURE_PERIOD");
  const val=(values as Record<string,unknown>)[String(i)],flag=(flags as Record<string,unknown>)[String(i)];
  if(val===undefined||val===null)continue;
  const value=euroMacroSchema.parse({region:"EURO_AREA",geography:"EA21",series:s,period:start,value:val,unit:"PERCENT",providerFlag:flag??null,scope:"CURRENT_REVISION_ONLY"});
  result.push(envelope(value,at,"EUROSTAT",series[s].dataset,euroUrl(s),EUROSTAT_POLICY));
 }
 return result;
}
function csv(line:string){const out:string[]=[];let field="",quoted=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'){if(quoted&&line[i+1]==='"'){field+='"';i++;}else quoted=!quoted;}else if(c===","&&!quoted){out.push(field);field="";}else field+=c;}if(quoted)throw Error("ECB_CSV_INVALID");out.push(field);return out;}
export function parseEcbDepositRate(raw:string,at:string):Evidence[]{
 time.parse(at);const lines=raw.replace(/^\uFEFF/,"").trim().split(/\r?\n/);if(lines.length<2||lines.length>4)throw Error("ECB_ROWS_INVALID");
 const h=csv(lines[0]),required=["KEY","TIME_PERIOD","OBS_VALUE"];
 if(new Set(h).size!==h.length||required.some(k=>!h.includes(k)))throw Error("ECB_HEADER_INVALID");
 const seen=new Set<string>();
 return lines.slice(1).map(line=>{
  const cols=csv(line),get=(k:string)=>cols[h.indexOf(k)];
  if(cols.length!==h.length||get("KEY")!==key)throw Error("ECB_SERIES_MISMATCH");
  const period=day.parse(get("TIME_PERIOD")),v=get("OBS_VALUE");
  if(seen.has(period)||period>at.slice(0,10)||!/^[-+]?[0-9]+(?:[.][0-9]+)?$/.test(v))throw Error("ECB_VALUE_INVALID");seen.add(period);
  const value=euroMacroSchema.parse({region:"EURO_AREA",geography:"ECB_CHANGING_COMPOSITION",series:"ECB_DEPOSIT_RATE",period,value:Number(v),unit:"PERCENT",providerFlag:get("OBS_STATUS")||null,scope:"CURRENT_REVISION_ONLY"});
  return envelope(value,at,"ECB",key,ecbUrl,ECB_POLICY);
 });
}
async function bounded(url:string,transport:typeof fetch){
 const r=await transport(url,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000),headers:{Accept:url===ecbUrl?"text/csv":"application/json"}});
 if(!r.ok)throw Error("MACRO_HTTP_"+r.status);
 const reader=r.body?.getReader();if(!reader)throw Error("MACRO_BODY_MISSING");
 let bytes=0,raw="";const dec=new TextDecoder("utf-8",{fatal:true});try{while(true){const p=await reader.read();if(p.done)break;bytes+=p.value.byteLength;if(bytes>500000){void reader.cancel();throw Error("MACRO_BODY_TOO_LARGE");}raw+=dec.decode(p.value,{stream:true});}return raw+dec.decode();}finally{reader.releaseLock();}
}
export async function readEuroAreaMacro(options:{approvedRightsPolicyIds:readonly string[];clock?:()=>Date;transport?:typeof fetch}){
 const now=()=> (options.clock??(()=>new Date()))().toISOString(),transport=options.transport??fetch;
 const evidence:Evidence[]=[],sources:{series:EuroMacroValue["series"];status:"AVAILABLE"|"UNAVAILABLE"|"LICENSE_BLOCKED";reason:string|null}[]=[];
 async function read(s:EuroMacroValue["series"],policy:string,fn:()=>Promise<Evidence[]>){
  if(!options.approvedRightsPolicyIds.includes(policy)){sources.push({series:s,status:"LICENSE_BLOCKED",reason:"RIGHTS_UNAPPROVED"});return;}
  try{const rows=await fn();if(!rows.length)throw Error("EMPTY");evidence.push(...rows);sources.push({series:s,status:"AVAILABLE",reason:null});}
  catch(e){const code=e instanceof Error?e.message:"";sources.push({series:s,status:"UNAVAILABLE",reason:/^MACRO_HTTP_[0-9]{3}$/.test(code)?code:"SOURCE_INVALID_OR_UNAVAILABLE"});}
 }
 for(const s of ["HICP_YOY","REAL_GDP_QOQ"] as const)await read(s,EUROSTAT_POLICY,async()=>parseEurostatMacro(JSON.parse(await bounded(euroUrl(s),transport)),s,now()));
 await read("ECB_DEPOSIT_RATE",ECB_POLICY,async()=>parseEcbDepositRate(await bounded(ecbUrl,transport),now()));
 return {observedAt:now(),sources,evidence};
}
