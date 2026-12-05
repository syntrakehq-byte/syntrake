import {createHash,randomUUID} from "node:crypto";
import {z} from "zod";
export const SEC_CATALOG_URL="https://www.sec.gov/files/company_tickers_exchange.json";
export const SEC_CATALOG_POLICY="sec-public-issuer-catalog-v1";
const time=z.iso.datetime({precision:3});
const token=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
const name=z.string().min(1).max(256).refine(x=>!Array.from(x).some(c=>c.charCodeAt(0)<32));
type Row=Readonly<{cik:string;name:string;ticker:string;exchange:string}>;
export type SecIssuerSnapshot=Readonly<{observedAt:string;contentHash:string;sourceUri:typeof SEC_CATALOG_URL;
 rows:readonly Row[];inputCount:number;rejected:number;ambiguous:number;duplicates:number}>;
/** A current SEC association is discovery evidence, not canonical security identity.
 * Exchange labels are deliberately NOT converted into MICs. */
export function parseSecIssuerCatalog(raw:string,observedAt:string):SecIssuerSnapshot {
 time.parse(observedAt);
 if(Buffer.byteLength(raw)>12000000)throw Error("SEC_CATALOG_TOO_LARGE");
 const data=z.object({fields:z.array(z.string()),data:z.array(z.unknown()).min(1).max(40000)}).parse(JSON.parse(raw));
 const fields=["cik","name","ticker","exchange"];
 if(data.fields.length!==4||new Set(data.fields).size!==4||fields.some(x=>!data.fields.includes(x)))throw Error("SEC_CATALOG_SCHEMA_INVALID");
 const indexes=fields.map(x=>data.fields.indexOf(x));
 const groups=new Map<string,Map<string,Row>>();let rejected=0,duplicates=0;
 for(const entry of data.data){
  if(!Array.isArray(entry)||entry.length!==4){rejected++;continue;}
  const [cik,n,ticker,exchange]=indexes.map(i=>entry[i]);
  if(typeof cik!=="number"||!Number.isSafeInteger(cik)||cik<1||cik>9999999999||
     !name.safeParse(n).success||!token.safeParse(ticker).success||!name.safeParse(exchange).success){rejected++;continue;}
  const row:Row={cik:String(cik).padStart(10,"0"),name:String(n),ticker:String(ticker),exchange:String(exchange)};
  const key=JSON.stringify(row);
  const group=groups.get(row.ticker)??new Map<string,Row>();
  if(group.has(key))duplicates++;
  group.set(key,row);groups.set(row.ticker,group);
 }
 const rows:Row[]=[];let ambiguous=0;
 for(const group of groups.values()){if(group.size!==1){ambiguous+=group.size;continue;}rows.push([...group.values()][0]);}
 if(!rows.length)throw Error("SEC_CATALOG_EMPTY");
 return Object.freeze({observedAt,contentHash:createHash("sha256").update(raw).digest("hex"),sourceUri:SEC_CATALOG_URL,
  rows:Object.freeze(rows.sort((a,b)=>a.ticker.localeCompare(b.ticker))),inputCount:data.data.length,rejected,ambiguous,duplicates});
}
export async function readSecIssuerCatalog(options:{userAgent:string;transport?:typeof fetch;clock?:()=>Date}):Promise<SecIssuerSnapshot>{
 if(!/^[A-Za-z0-9 ._/-]{3,100} [A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}$/.test(options.userAgent))throw Error("SEC_USER_AGENT_REQUIRED");
 const response=await (options.transport??fetch)(SEC_CATALOG_URL,{headers:{"User-Agent":options.userAgent,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw Error("SEC_CATALOG_HTTP_"+response.status);
 const reader=response.body?.getReader();if(!reader)throw Error("SEC_CATALOG_BODY_MISSING");
 const decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
 try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>12000000){void reader.cancel();throw Error("SEC_CATALOG_TOO_LARGE");}raw+=decoder.decode(part.value,{stream:true});}raw+=decoder.decode();}
 finally{reader.releaseLock();}
 return parseSecIssuerCatalog(raw,(options.clock??(()=>new Date()))().toISOString());
}
type Query={query:(sql:string,params?:unknown[])=>Promise<{rows:Record<string,unknown>[];rowCount:number|null}>};
/** Transactional D1 candidate ingestion; connection must be dedicated and
 * restricted to the existing catalog_ingest role. Source registration and
 * approved policy are separately provisioned. No writes to canonical tables. */
export async function persistSecCatalogCandidates(db:Query,snapshot:SecIssuerSnapshot,sourceId:string){
 z.uuid().parse(sourceId);
 time.parse(snapshot.observedAt);
 if(snapshot.sourceUri!==SEC_CATALOG_URL||!/^[a-f0-9]{64}$/.test(snapshot.contentHash)||snapshot.rows.length===0||snapshot.rows.length>40000)throw Error("SEC_SNAPSHOT_INVALID");
 const entries=snapshot.rows.map(r=>({candidate_id:randomUUID(),identifier_id:randomUUID(),cik:z.string().regex(/^[0-9]{10}$/).parse(r.cik),name:name.parse(r.name),ticker:token.parse(r.ticker)}));
 if(new Set(entries.map(r=>r.ticker)).size!==entries.length)throw Error("SEC_SNAPSHOT_DUPLICATE");
 const snapshotId=randomUUID();
 await db.query("begin");
 try{
  const actor=(await db.query("select current_user as actor, clock_timestamp()::text as now")).rows[0];
  if(actor?.actor!=="market_core_catalog_ingest"||typeof actor.now!=="string"||!Number.isFinite(Date.parse(actor.now))||Date.parse(snapshot.observedAt)>Date.parse(actor.now))throw Error("SEC_CATALOG_ACTOR_INVALID");
  // Existing D1 role cannot read arbitrary canonical/financial data.
  // Approved source lookup is enforced by the database's lineage and rights triggers.
  const source=(await db.query("select cs.source_id from market_core.catalog_sources cs join market_core.license_policies lp using(rights_policy_id) where cs.source_id=$1 and cs.source_uri=$2 and cs.source_key='SEC_ISSUER_ASSOCIATIONS' and cs.storage_allowed and not cs.sharing_allowed and lp.cache_allowed and lp.policy_key=$3 and (lp.retention_until is null or lp.retention_until>clock_timestamp())",[sourceId,SEC_CATALOG_URL,SEC_CATALOG_POLICY])).rows;
  if(source.length!==1)throw Error("SEC_CATALOG_SOURCE_UNAPPROVED");
  const inserted=await db.query("insert into market_core.catalog_snapshots(snapshot_id,source_id,snapshot_version,observed_at,content_hash,state,created_at) values($1,$2,$3,$4,$3,'REVIEW_REQUIRED',clock_timestamp()) on conflict(source_id,snapshot_version) do nothing returning snapshot_id",[snapshotId,sourceId,snapshot.contentHash,snapshot.observedAt]);
  if(inserted.rowCount===0){await db.query("commit");return {status:"REPLAY" as const,inserted:0};}
  const payload=JSON.stringify(entries);
  const candidates=await db.query("insert into market_core.catalog_candidates(candidate_id,snapshot_id,provider_reference,provider_identifier_type,provider_scope,issuer_reference,legal_name,ticker,review_state,created_at) select candidate_id,$1,ticker,'TICKER','LISTING',cik,name,ticker,'REVIEW_REQUIRED',clock_timestamp() from jsonb_to_recordset($2::jsonb) as r(candidate_id uuid,identifier_id uuid,cik text,name text,ticker text)",[snapshotId,payload]);
  const identifiers=await db.query("insert into market_core.catalog_candidate_identifiers(candidate_identifier_id,candidate_id,identifier_type,identifier_value,identifier_scope,source_id,snapshot_id,evidence_kind,evidence_strength,verified,created_at) select identifier_id,candidate_id,'CIK',cik,'ISSUER',$1,$2,'OFFICIAL_REGISTRY','SUPPORTING',false,clock_timestamp() from jsonb_to_recordset($3::jsonb) as r(candidate_id uuid,identifier_id uuid,cik text,name text,ticker text)",[sourceId,snapshotId,payload]);
  if(candidates.rowCount!==entries.length||identifiers.rowCount!==entries.length)throw Error("SEC_CATALOG_WRITE_COUNT");
  await db.query("commit");return {status:"INSERTED" as const,inserted:entries.length,snapshotId};
 }catch(e){await db.query("rollback");throw e;}
}
