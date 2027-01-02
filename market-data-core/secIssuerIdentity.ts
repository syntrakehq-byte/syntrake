import { resolveCanonicalIdentity, type CanonicalIdentity } from "./canonicalIdentityResolver";
import type { CatalogCandidate } from "./instrumentDiscovery";
/** CIK is issuer-only evidence. An exact D3 registry match with instrument and
 * listing evidence remains mandatory. Never derive a registry UUID from CIK or ticker.
 * Registry records and provider candidates must come from trusted server readers. */
export function resolveSecIssuerForListing(input:{
 candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];asOf:string;approvedRightsPolicyIds:readonly string[];
}){
 const r=resolveCanonicalIdentity(input);
 if(r.status!=="EXACT"||!r.identity||r.identity.assetClass!=="EQUITY")
   return {status:"UNAVAILABLE" as const,reason:r.reasonCode};
 const identity=r.identity;
 const evidenceIds=new Set(r.evidence.flatMap(x=>x.evidenceIds));
 const trusted=identity.identifiers.filter(x=>evidenceIds.has(x.evidenceId));
 if(!trusted.length||!trusted.every(x=>input.approvedRightsPolicyIds.includes(x.rightsPolicyId)))
   return {status:"UNAVAILABLE" as const,reason:"REGISTRY_RIGHTS_UNAPPROVED"};
 const ciks=[...new Set(trusted.filter(x=>x.type==="CIK"&&x.scope==="ISSUER"&&x.issuerRef===identity.issuerRef&&x.instrumentRef===null&&x.listingRef===null).map(x=>x.value))];
 if(ciks.length!==1||!/^[0-9]{10}$/.test(ciks[0])||ciks[0]==="0000000000"||
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identity.issuerRef)||
   identity.denominationCurrency!=="USD")
   return {status:"UNAVAILABLE" as const,reason:"SEC_ISSUER_MAPPING_UNRESOLVED"};
 return {status:"AVAILABLE" as const,mapping:{issuerId:identity.issuerRef,cik:ciks[0],reportingCurrency:"USD" as const,
   identityEvidence:trusted.filter(x=>x.type==="CIK"&&x.value===ciks[0]).map(x=>x.evidenceId).sort()[0]},
   identity,instrumentId:identity.instrumentRef,listingId:identity.listingRef,evidenceIds:[...evidenceIds].sort()};
}
