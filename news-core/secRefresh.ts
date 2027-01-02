import type { Pool } from "pg";
import type { NewsPublication, NewsProviderObservation } from "./contracts";
import type { PostgresNewsStore } from "./postgresStore";
import { persistSecFilingIssuerLink } from "./secIssuerLink";
import type { CanonicalIdentity } from "../market-data-core/canonicalIdentityResolver";

type Original = {revisionNo:number; publication: NewsPublication; observation: NewsProviderObservation};
type Writer = Pick<PostgresNewsStore,"readPublicationRevisionById"|"ingestEntityResolution">;

// Read original committed observations even after the SEC checkpoint advanced.
// Do not use a replay timestamp or derive an issuer from a headline.
const pendingSql = `
 select r.revision_no as "revisionNo", jsonb_build_object('publicationId',p.publication_id,'sourceId',p.source_id,
   'originFingerprint',p.origin_fingerprint,'externalId',p.external_id,'originalUrl',p.original_url,
   'title',p.title,'publishedAt',null,'firstSeenAt',to_char(p.first_seen_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'ingestedAt',null,'asKnownAt',null,'form',p.form) publication,
 jsonb_build_object('observationId',o.observation_id,'providerKey',o.provider_key,
   'providerObservationKey',o.provider_observation_key,'publicationId',o.publication_id,
   'observedAt',to_char(o.observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'retrievedAt',to_char(o.retrieved_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'publisherKey',o.publisher_key) observation
 from news_core.publications p join news_core.observations o using(publication_id)
 join news_core.publication_revisions r using(publication_id)
 where p.source_id='sec-edgar' and p.published_at is null and o.provider_key='sec'
 and o.publisher_key=p.source_id and o.observed_at=p.first_seen_at
 and split_part(o.provider_observation_key,':',1)=$1 and (r.revision_no=1 or (
 r.revision_no>1 and r.content_fingerprint ~ '^[0-9a-f]{64}$' and exists (
 select 1 from news_core.publication_revision_provenance v
 where v.publication_revision_id=r.publication_revision_id and v.source_id=p.source_id
 and v.provider_key='sec' and v.provider_observation_key=p.external_id||':document'
 and v.original_url=p.original_url and v.source_document_ref=p.original_url
 and v.visibility_state='COMMITTED' and v.as_known_at<=clock_timestamp()
 and v.retrieved_at>=o.retrieved_at and v.quality_flags='[]'::jsonb)))
 and p.visibility_state='COMMITTED' and o.visibility_state='COMMITTED'
 and r.visibility_state='COMMITTED' and r.as_known_at<=clock_timestamp()
 and not exists (select 1 from news_core.entity_link_revisions l
   where l.publication_revision_id=r.publication_revision_id and l.resolver_version='sec-filing-cik-v1'
   and l.visibility_state='COMMITTED')
 order by (r.revision_no>1) desc,r.as_known_at desc,p.publication_id,r.revision_no desc limit 6`;

export function pendingSecFilings(pool:Pool,cik:string){
  return pool.query<Original>(pendingSql,[cik]).then(result=>result.rows);
}

export async function refreshReviewedFilings(input:{
  registry: readonly CanonicalIdentity[]; policies: readonly string[]; writer:Writer;
  poll:(cik:string)=>Promise<{claimed:boolean;ingested:number}>;
  pending:(cik:string)=>Promise<readonly Original[]>; signal:AbortSignal;
}){
 const ciks=[...new Set(input.registry.flatMap(i=>i.identifiers.filter(e=>
   e.type==="CIK"&&e.scope==="ISSUER"&&e.verified&&e.issuerRef===i.issuerRef&&
   input.policies.includes(e.rightsPolicyId)&&/^[0-9]{10}$/.test(e.value)&&e.value!=="0000000000"
 ).map(e=>e.value)))];
 if(!ciks.length)throw Error("SEC_NO_REVIEWED_ISSUER");
 let inserted=0,linked=0,claimed=false,partial=false;
 // Rotate the starting issuer for larger registries. No browser-supplied CIKs.
 const start=(Math.floor(Date.now()/60000)*2)%ciks.length;
 for(let n=0;n<Math.min(2,ciks.length);n++){
   const cik=ciks[(start+n)%ciks.length];
   if(input.signal.aborted){partial=true;break;}
   try{
     const result=await input.poll(cik);
     inserted+=result.ingested;
     claimed ||= result.claimed;
   }catch{partial=true;}
   if(input.signal.aborted){partial=true;break;}
   try{
     const rows=await input.pending(cik);
     if(rows.length>5)partial=true;
     for(const row of rows.slice(0,5)){
       if(input.signal.aborted){partial=true;break;}
       if(!row.observation.providerObservationKey.startsWith(cik+":")){partial=true;continue;}
       const result=await persistSecFilingIssuerLink(input.writer,{...row,registry:input.registry,
         approvedRegistryPolicyIds:input.policies,asOf:new Date().toISOString()});
       if(result.status!=="EXACT_ISSUER")partial=true;
       else if(result.inserted)linked++;
     }
   }catch{partial=true;}
 }
 return {inserted,linked,claimed,partial};
}
