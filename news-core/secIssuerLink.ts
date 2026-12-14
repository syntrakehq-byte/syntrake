import {createHash} from "node:crypto";
import {z} from "zod";
import type {CanonicalIdentity} from "../market-data-core/canonicalIdentityResolver";
import type {NewsPublication,NewsPublicationRevision,NewsProviderObservation} from "./contracts";
import {validateEntityResolution,type MarketCoreResolutionV1} from "./entityResolution";
import type {PostgresNewsStore} from "./postgresStore";

const t=z.iso.datetime({precision:3}),day=z.iso.date();
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const active=(v:{validFrom:string|null;validTo:string|null},d:string)=>
 (v.validFrom===null||day.safeParse(v.validFrom).success&&v.validFrom<=d)&&
 (v.validTo===null||day.safeParse(v.validTo).success&&d<v.validTo);
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
/** Trusted server-to-server bridge. Requires an actual SEC submissions
 * adapter result and its exact committed publication revision. A URL or a
 * headline alone cannot establish identity. CIK identifies the filing issuer,
 * never a specific listing, holding, confirmation status or materiality. */
export function resolveSecFilingIssuer(input:{
 publication:NewsPublication;observation:NewsProviderObservation;revision:NewsPublicationRevision;
 revisionNo?:number;registry:readonly CanonicalIdentity[];approvedRegistryPolicyIds:readonly string[];asOf:string;
}){
 try{
 const at=t.parse(input.asOf),{publication:p,observation:o,revision:r}=input;
 if(Date.parse(at)>Date.now()||p.sourceId!=="sec-edgar"||o.providerKey!=="sec"||o.publisherKey!=="sec-edgar"||
    p.publicationId!==o.publicationId||r.publicationId!==p.publicationId||r.revisionNo!==(input.revisionNo??1)||
    !Number.isSafeInteger(r.revisionNo)||r.revisionNo<1||
    (r.revisionNo>1&&(!/^[a-f0-9]{64}$/.test(r.contentFingerprint??"")||
      r.supersedesRevisionId!==p.publicationId+":revision:"+(r.revisionNo-1)))||
    r.publicationRevisionId!==p.publicationId+":revision:"+r.revisionNo||r.sourceDocumentRef!==p.originalUrl||
    r.form!==p.form||r.title!==p.title||r.publishedAt!==p.publishedAt||r.qualityFlags.length||!r.asKnownAt||!r.ingestedAt)
   return unavailable("SEC_PUBLICATION_PROVENANCE_MISMATCH");
 const dates=[p.firstSeenAt,o.observedAt,o.retrievedAt,r.asKnownAt,r.ingestedAt];
 if(dates.some(x=>!t.safeParse(x).success||Date.parse(x)>Date.parse(at))||
    Date.parse(p.firstSeenAt)!==Date.parse(o.observedAt)||Date.parse(o.retrievedAt)<Date.parse(o.observedAt)||
    Date.parse(r.asKnownAt)<Date.parse(o.retrievedAt)||Date.parse(r.ingestedAt)>Date.parse(r.asKnownAt))
   return unavailable("SEC_FILING_TEMPORAL_MISMATCH");
 const key=/^([0-9]{10}):([0-9]{10}-[0-9]{2}-[0-9]{6})$/.exec(o.providerObservationKey);
 if(!key||key[1]==="0000000000"||p.externalId!==key[2])return unavailable("SEC_OBSERVATION_KEY_INVALID");
 const [,cik,accession]=key,u=new URL(p.originalUrl);
 const prefix="/Archives/edgar/data/"+String(Number(cik))+"/"+accession.replaceAll("-","")+"/";
 const doc=u.pathname.slice(prefix.length);
 if(u.origin!=="https://www.sec.gov"||u.username||u.password||u.search||u.hash||!u.pathname.startsWith(prefix)||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,255})*$/.test(doc)||doc.includes("..")||
    p.originFingerprint!=="sec:"+cik+":"+accession+":"+doc||p.publicationId!==digest(p.originFingerprint).slice(0,32)||
    o.observationId!==digest("sec:"+cik+":"+accession).slice(0,32))
   return unavailable("SEC_DOCUMENT_IDENTITY_MISMATCH");
 const found=new Map<string,Map<string,CanonicalIdentity["identifiers"][number]>>();
 for(const i of input.registry){
  for(const e of i.identifiers){
   if(e.type!=="CIK"||e.scope!=="ISSUER"||e.value!==cik||e.issuerRef!==i.issuerRef||e.instrumentRef!==null||e.listingRef!==null||
      e.source!=="D1_REGISTRY"||!e.verified||!e.sourceId||!e.snapshotId||
      !input.approvedRegistryPolicyIds.includes(e.rightsPolicyId)||!t.safeParse(e.observedAt).success||e.observedAt>at||
      !active(e.validity,at.slice(0,10)))continue;
   const group=found.get(i.issuerRef)??new Map();
   group.set(e.evidenceId,e);found.set(i.issuerRef,group);
  }
 }
 if(found.size!==1)return unavailable(found.size?"AMBIGUOUS_CIK":"CIK_REGISTRY_EVIDENCE_REQUIRED");
 const [issuerId,ids]=[...found][0];
 if(!z.uuid().safeParse(issuerId).success||ids.size!==1)return unavailable("CIK_EVIDENCE_CONFLICT");
 const e=[...ids.values()][0];
 if(input.registry.some(i=>i.issuerRef===issuerId&&i.identifiers.some(x=>x.type==="CIK"&&x.scope==="ISSUER"&&x.issuerRef===issuerId&&x.verified&&x.value!==cik&&
    t.safeParse(x.observedAt).success&&x.observedAt<=at&&active(x.validity,at.slice(0,10)))))return unavailable("CIK_EVIDENCE_CONFLICT");
 const resolution:MarketCoreResolutionV1={contractVersion:"market-core-identity-v1",resolverVersion:"sec-filing-cik-v1",
  status:"EXACT",selectedCandidateRef:issuerId,reason:"SEC_SUBMISSIONS_CIK_REGISTRY_MATCH",
  candidates:[{candidateRef:issuerId,targetScope:"ISSUER",relationType:"DIRECT",issuerId,instrumentId:null,listingId:null,evidence:[
   {evidenceId:"sec-cik:"+digest(r.publicationRevisionId+":"+e.evidenceId),evidenceKind:"OFFICIAL_REGISTRY",sourceRef:e.evidenceId,observedAt:e.observedAt,verified:true},
   {evidenceId:"sec-origin:"+digest(r.publicationRevisionId+":"+o.observationId),evidenceKind:"OFFICIAL_REGISTRY",sourceRef:"sec:"+cik+":"+accession,observedAt:o.observedAt,verified:true}
  ]}]};
 validateEntityResolution(r,resolution);
 return {status:"EXACT_ISSUER" as const,resolution,authority:"NONE" as const};
 }catch{return unavailable("SEC_ISSUER_LINK_INVALID");}
}
/** Existing append-only News writer, not a bypass of its transaction/frontier.
 * Idempotence is for the same stable source observation. The caller must
 * supply the ORIGINAL committed ingestion observation, not a later replay. */
export async function persistSecFilingIssuerLink(store:Pick<PostgresNewsStore,"readPublicationRevisionById"|"ingestEntityResolution">,
 input:Omit<Parameters<typeof resolveSecFilingIssuer>[0],"revision">){
 const revision=await store.readPublicationRevisionById(input.publication.publicationId+":revision:"+(input.revisionNo??1));
 if(!revision)return unavailable("SEC_PUBLICATION_NOT_COMMITTED");
 const result=resolveSecFilingIssuer({...input,revision});
 if(result.status!=="EXACT_ISSUER")return result;
 const persisted=await store.ingestEntityResolution(revision.publicationRevisionId,result.resolution);
 return {...result,...persisted};
}

