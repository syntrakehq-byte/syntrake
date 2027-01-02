import {adaptNewsForConsumerV1} from "../../news-core/consumerContracts";
import type {GlobalNewsApiV1,GlobalNewsEnvelopeV1,GlobalNewsPublicationV1} from "../../news-core/globalNewsApi";
import type {NewsEnvelope,NewsServiceAuthV1} from "../../news-core/n5Api";
import type {CatalogCandidate} from "../../market-data-core/instrumentDiscovery";
import type {CanonicalIdentity} from "../../market-data-core/canonicalIdentityResolver";
import {resolveSecIssuerForListing} from "../../market-data-core/secIssuerIdentity";
import {z} from "zod";

export const INVESTING_NEWS_PAGE_SIZE=20;
export const INVESTING_NEWS_MAX_PAGES=5;
const id=z.string().min(1).max(256),at=z.iso.datetime();
const factSchema=z.object({factEventId:id,factRevisionId:id,category:id,claimType:id,
 confirmationStatus:z.enum(["PRIMARY_CONFIRMED","CORROBORATED","REPORTED","UNVERIFIED","DISPUTED"]),
 lifecycleStatus:z.enum(["ACTIVE","CORRECTED","RETRACTED"]),asKnownAt:at,committedAt:at});
type Fact=z.infer<typeof factSchema>;
const pubSchema=z.object({publicationId:id,publicationRevisionId:id,asKnownAt:at});
const evidenceSchema=z.object({factRevisionId:id,publicationRevisionId:id,evidenceId:id,asKnownAt:at});
type Api=Pick<GlobalNewsApiV1,"search"|"events"|"evidence">;
function normalize(raw:unknown){if(!raw||typeof raw!=="object")return raw;return Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,v instanceof Date?v.toISOString():v]));}
function validateCutoff(cutoff:string){if(!at.safeParse(cutoff).success||Date.parse(cutoff)>Date.now())throw Error("INVESTING_NEWS_CUTOFF_INVALID");}
type Stream<T>={news:NewsEnvelope<T>;complete:boolean;pages:number};
async function collect<T,R>(cutoff:string,fetchPage:(cursor:string|null)=>Promise<GlobalNewsEnvelopeV1<T>>,parse:(x:T)=>R,keys:(r:R)=>string[]):Promise<Stream<R>>{
 const data:R[]=[],refs=new Set<string>(),flags=new Set<string>(),seen=new Set<string>(),cursors=new Set<string>();
 let cursor:string|null=null,complete=false,pages=0,requestId="investing-news-unavailable",servedAt=cutoff;
 let failed=false;
 try{
 for(let i=0;i<INVESTING_NEWS_MAX_PAGES;i++){
  const result=await fetchPage(cursor),p=result.news;pages++;
  if(result.contractVersion!=="news-global-v1"||p.schemaVersion!=="1.0"||!at.safeParse(p.asOf).success||Date.parse(p.asOf)!==Date.parse(cutoff)||!at.safeParse(p.servedAt).success||Date.parse(p.servedAt)<Date.parse(cutoff)||!Array.isArray(p.data)||p.data.length>INVESTING_NEWS_PAGE_SIZE||
    !Array.isArray(p.qualityFlags)||!Array.isArray(p.sourceRefs)||!id.safeParse(p.requestId).success)throw Error("NEWS_PAGE_INVALID");
  requestId=p.requestId;servedAt=p.servedAt;
  if(!["AVAILABLE","PARTIAL","STALE","UNAVAILABLE"].includes(p.status)||!["FULL","PARTIAL","NONE"].includes(result.coverage)||p.qualityFlags.some(x=>typeof x!=="string")||p.sourceRefs.some(x=>typeof x!=="string"))throw Error("NEWS_PAGE_INVALID");
  if(p.status==="UNAVAILABLE"){flags.add("READ_UNAVAILABLE");failed=true;break;}
  if(p.status!=="AVAILABLE"||result.coverage!=="FULL")flags.add("PARTIAL_UPSTREAM_COVERAGE");
  for(const flag of p.qualityFlags)flags.add(flag);
  // Validate an entire page before appending any row.
  const parsed=p.data.map(parse),nextKeys=new Set<string>();
  for(const row of parsed)for(const key of keys(row)){if(seen.has(key)||nextKeys.has(key))throw Error("NEWS_DUPLICATE_REVISION");nextKeys.add(key);}
  if(p.nextCursor!==null&&(typeof p.nextCursor!=="string"||!p.nextCursor||p.nextCursor.length>16384||cursors.has(p.nextCursor)||!parsed.length))throw Error("NEWS_CURSOR_INVALID");
  for(const key of nextKeys)seen.add(key);data.push(...parsed);
  for(const ref of p.sourceRefs)refs.add(ref);
  cursor=p.nextCursor;
  if(cursor===null){complete=true;break;}
  cursors.add(cursor);
 }
 }catch{flags.add("READ_OR_VALIDATION_FAILED");failed=true;}
 if(!complete&&!failed)flags.add("PAGE_BUDGET_EXHAUSTED");
 const status=failed&&data.length===0?"UNAVAILABLE":complete&&flags.size===0?"AVAILABLE":"PARTIAL";
 return {complete,pages,news:{schemaVersion:"1.0",requestId,status,asOf:cutoff,servedAt,data,sourceRefs:[...refs],qualityFlags:[...flags],nextCursor:complete?null:cursor??"INCOMPLETE"}};
}
const publicationTiming=z.object({ingestedAt:at.nullish(),publishedAt:at.nullish()});
function parsePub(row:GlobalNewsPublicationV1,cutoff:string){
 const normalized=normalize(row);
 const p=pubSchema.parse(normalized);
 const timing=publicationTiming.parse(normalized);
 for(const value of [timing.ingestedAt,timing.publishedAt]){
  if(value!=null&&Date.parse(value)>Date.parse(cutoff))throw Error("NEWS_LOOKAHEAD");
 }
 if(Date.parse(p.asKnownAt)>Date.parse(cutoff))throw Error("NEWS_LOOKAHEAD");
 // Metadata references only; no article body passed to Investing.
 return p;
}
function parseFact(row:unknown,cutoff:string){
 const f=factSchema.parse(normalize(row));
 if(Date.parse(f.asKnownAt)>Date.parse(cutoff)||Date.parse(f.committedAt)>Date.parse(cutoff))throw Error("NEWS_LOOKAHEAD");
 return f;
}
/** Reuse independent N5 cursor streams under a fixed cutoff. Coverage refers
 * to the bounded request, not the completeness of the global news universe. */
export async function collectInvestingNewsV1(api:Api,auth:NewsServiceAuthV1,cutoff:string,entityIds?:readonly string[]){
 validateCutoff(cutoff);
 if(entityIds&&(!entityIds.length||entityIds.length>3||!entityIds.every(x=>z.uuid().safeParse(x).success)))throw Error("NEWS_TARGET_INVALID");
 const [publications,events]=await Promise.all([
  collect(cutoff,cursor=>api.search(auth,{asOf:cutoff,limit:INVESTING_NEWS_PAGE_SIZE,cursor,sort:"STABLE",...(entityIds?{filters:{entityIds}}:{})}),r=>parsePub(r,cutoff),r=>["pub:"+r.publicationId,"rev:"+r.publicationRevisionId]),
  // N5 fact targets are event IDs/categories, NOT canonical issuer IDs.
  collect(cutoff,cursor=>api.events(auth,{asOf:cutoff,limit:INVESTING_NEWS_PAGE_SIZE,cursor}),r=>parseFact(r,cutoff),r=>["event:"+r.factEventId,"rev:"+r.factRevisionId])
 ]);
 const status=publications.news.status==="UNAVAILABLE"&&events.news.status==="UNAVAILABLE"?"UNAVAILABLE":
  publications.news.status==="AVAILABLE"&&events.news.status==="AVAILABLE"?"AVAILABLE":"PARTIAL";
 return {asOf:cutoff,status,paginationComplete:publications.complete&&events.complete,
  publications:adaptNewsForConsumerV1("INVESTING",publications.news),events:adaptNewsForConsumerV1("INVESTING",events.news),
  pageCounts:{publications:publications.pages,events:events.pages}};
}
/** Scope only via a trusted D3 registry; exact persisted links are retrieved
 * through News Core. Fact association needs matching evidence revision, not
 * a ticker, headline, claim text or category guess. No impact/return forecast. */
export async function collectCanonicalAssetNewsV1(api:Api,auth:NewsServiceAuthV1,input:{
 candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedRegistryPolicyIds:readonly string[];asOf:string;
}){
 validateCutoff(input.asOf);
 const resolved=resolveSecIssuerForListing({...input,approvedRightsPolicyIds:input.approvedRegistryPolicyIds});
 if(resolved.status!=="AVAILABLE"||!input.approvedRegistryPolicyIds.includes(input.candidate.source.licensePolicyId))
  return {status:"UNAVAILABLE" as const,reason:"IDENTITY_UNRESOLVED",authority:"NONE" as const};
 const r=await collectInvestingNewsV1(api,auth,input.asOf,[resolved.mapping.issuerId,resolved.instrumentId,resolved.listingId]);
 const pubs=r.publications.news.data,ids=new Set(pubs.map(p=>p.publicationRevisionId));
 const linked:{fact:Fact;evidenceIds:string[];publicationRevisionIds:string[];classification:"CONFIRMED"|"REPORTED_OR_DISPUTED"|"INACTIVE"}[]=[];
 let evidenceComplete=r.events.news.status==="AVAILABLE";
 // Bound N+1 reads explicitly. An empty set of linked publications proves
 // no known link in this query, never that no relevant news exists.
 if(ids.size){
  for(const f of r.events.news.data.slice(0,20)){
   try{
    const e=await api.evidence(auth,{asOf:input.asOf,eventId:f.factEventId});
    if(e.contractVersion!=="news-global-v1"||e.news.status!=="AVAILABLE"||e.coverage!=="FULL"||e.news.qualityFlags.length||e.news.nextCursor!==null||
      !at.safeParse(e.news.asOf).success||Date.parse(e.news.asOf)!==Date.parse(input.asOf)||!at.safeParse(e.news.servedAt).success||Date.parse(e.news.servedAt)<Date.parse(input.asOf)||e.news.data.length>100)throw Error("NEWS_EVIDENCE_INCOMPLETE");
    const rows=e.news.data.map(x=>evidenceSchema.parse(normalize(x)));
    if(rows.some(x=>x.factRevisionId!==f.factRevisionId||Date.parse(x.asKnownAt)>Date.parse(input.asOf))||new Set(rows.map(x=>x.evidenceId)).size!==rows.length)throw Error("NEWS_EVIDENCE_MISMATCH");
    const matches=rows.filter(x=>ids.has(x.publicationRevisionId));
    if(matches.length)linked.push({fact:f,evidenceIds:matches.map(x=>x.evidenceId),publicationRevisionIds:[...new Set(matches.map(x=>x.publicationRevisionId))],
      classification:f.lifecycleStatus!=="ACTIVE"?"INACTIVE":f.confirmationStatus==="PRIMARY_CONFIRMED"||f.confirmationStatus==="CORROBORATED"?"CONFIRMED":"REPORTED_OR_DISPUTED"});
   }catch{evidenceComplete=false;}
  }
  if(r.events.news.data.length>20)evidenceComplete=false;
 }else evidenceComplete=false;
 const complete=r.status==="AVAILABLE"&&r.paginationComplete&&evidenceComplete;
 return {status:r.status==="UNAVAILABLE"?"UNAVAILABLE" as const:complete?"AVAILABLE" as const:"PARTIAL" as const,
  authority:"NONE" as const,asOf:input.asOf,issuerId:resolved.mapping.issuerId,instrumentId:resolved.instrumentId,listingId:resolved.listingId,
  identityEvidenceIds:resolved.evidenceIds,publicationRevisionIds:[...ids],linkedFacts:linked,queryComplete:complete,
  scope:"EXACT_PERSISTED_PUBLICATION_LINKS_ONLY" as const,materiality:null,financialImpact:null,globalCoverageProven:false};
}


type PositionIdentity=Omit<Parameters<typeof collectCanonicalAssetNewsV1>[2],"asOf">;
/** One server-resolved account snapshot. Share global event pages and evidence
 * only within this call. Publication filters remain specific to each position. */
export async function collectPortfolioNewsV1(api:Api,auth:NewsServiceAuthV1,input:{
 asOf:string;positions:readonly PositionIdentity[];
}){
 const {asOf,positions}=input;
 validateCutoff(asOf);
 if(!Array.isArray(positions)||positions.length===0||positions.length>20)
  throw Error("PORTFOLIO_NEWS_POSITION_LIMIT");
 const pages=new Map<string,ReturnType<Api["events"]>>();
 const evidence=new Map<string,ReturnType<Api["evidence"]>>();
 const shared:Api={
  search:(a,q)=>api.search(a,q),
  events(a,q){
   const key=JSON.stringify(q);
   const cached=pages.get(key);
   if(cached)return cached;
   const pending=api.events(a,q);pages.set(key,pending);return pending;
  },
  evidence(a,q){
   const cached=evidence.get(q.eventId);
   if(cached)return cached;
   const pending=api.evidence(a,q);evidence.set(q.eventId,pending);return pending;
  }
 };
 const results:Awaited<ReturnType<typeof collectCanonicalAssetNewsV1>>[]=[];
 const facts=new Map<string,Set<number>>();
 for(const [index,position] of positions.entries()){
  const row=await collectCanonicalAssetNewsV1(shared,auth,{...position,asOf});
  results.push(row);
  if(row.linkedFacts)for(const link of row.linkedFacts){
   const id=link.fact.factRevisionId;
   const indices=facts.get(id)??new Set<number>();
   indices.add(index);facts.set(id,indices);
  }
 }
 const status=results.every(r=>r.status==="AVAILABLE")?"AVAILABLE" as const:
  results.every(r=>r.status==="UNAVAILABLE")?"UNAVAILABLE" as const:"PARTIAL" as const;
 return {asOf,status,positions:results,authority:"NONE" as const,globalCoverageProven:false,
  linkedRevisions:Array.from(facts,([factRevisionId,indices])=>({factRevisionId,positionIndices:[...indices]}))};
}
