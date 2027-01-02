import {z} from "zod";
import {validIsin} from "./portfolioImportDraft";
import {currencyCode} from "../domain/money";
import {resolveCanonicalIdentity,type CanonicalIdentity} from "../../market-data-core/canonicalIdentityResolver";
import type {CatalogCandidate} from "../../market-data-core/instrumentDiscovery";

const declared=z.object({isin:z.string().refine(validIsin),mic:z.string().regex(/^[A-Z0-9]{4}$/),quoteCurrency:currencyCode});
type Declared=z.infer<typeof declared>;
type Route=Readonly<{candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedRegistryPolicyIds:readonly string[]}>;
const blocked=(reason:"INVALID_DECLARATION"|"REGISTRY_UNAVAILABLE"|"ISIN_EVIDENCE_REQUIRED"|"AMBIGUOUS_LISTING"|"REGISTRY_CONFLICT")=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,holdingVerification:"UNVERIFIED" as const});
/** Resolve only against server-owned D1 evidence and existing D3 resolution.
 * No inferred ISIN, MIC substitution, ticker search, quantity reconciliation,
 * quote approval or ledger mutation. Caller must supply the complete eligible
 * registry routes for the request, with rights approved by the server. */
export function resolveDeclaredPosition(raw:unknown,routes:readonly Route[],asOf:string){
 const p=declared.safeParse(raw),t=z.iso.datetime({precision:3}).safeParse(asOf);
 if(!p.success||!t.success)return blocked("INVALID_DECLARATION");
 if(!routes.length||routes.length>10000)return blocked("REGISTRY_UNAVAILABLE");
 const matches:{route:Route;identity:CanonicalIdentity;ids:readonly string[]}[]=[];
 let conflict=false;
 for(const r of routes){
  const l=r.candidate.listing;
  if(!l||l.mic!==p.data.mic||l.tradingCurrency!==p.data.quoteCurrency)continue;
  try{
   if(!r.approvedRegistryPolicyIds.includes(r.candidate.source.licensePolicyId))continue;
   const d=resolveCanonicalIdentity({candidate:r.candidate,registry:r.registry,asOf});
   if(d.status==="AMBIGUOUS"){conflict=true;continue;}
   if(d.status!=="EXACT"||!d.identity)continue;
   const i=d.identity,ids=[...new Set(d.evidence.flatMap(x=>x.evidenceIds))];
   const accepted=i.identifiers.filter(x=>ids.includes(x.evidenceId));
   if(!accepted.length||accepted.some(x=>!r.approvedRegistryPolicyIds.includes(x.rightsPolicyId)))continue;
   const isin=accepted.filter(x=>x.type==="ISIN"&&x.scope==="INSTRUMENT"&&x.instrumentRef===i.instrumentRef&&x.issuerRef===null&&x.listingRef===null);
   if(!isin.some(x=>x.value===p.data.isin))continue;
   if(isin.some(x=>x.value!==p.data.isin)||new Set(accepted.map(x=>x.evidenceId)).size!==accepted.length){conflict=true;continue;}
   matches.push({route:r,identity:i,ids});
  }catch{conflict=true;}
 }
 if(conflict)return blocked("REGISTRY_CONFLICT");
 if(matches.length>1)return blocked("AMBIGUOUS_LISTING");
 if(!matches.length)return blocked("ISIN_EVIDENCE_REQUIRED");
 const m=matches[0];
 return {status:"IDENTITY_RESOLVED" as const,authority:"NONE" as const,holdingVerification:"UNVERIFIED" as const,issuerId:m.identity.issuerRef,instrumentId:m.identity.instrumentRef,listingId:m.identity.listingRef,
  mic:m.identity.listing.mic,quoteCurrency:p.data.quoteCurrency,identityEvidenceIds:m.ids,route:m.route};
}
/** Bounded local-only declaration projection. Quantities, source reference,
 * cash and personal identifiers never cross to the Market/News boundary. */
export function resolveDeclaredPositions(positions:readonly Declared[],routes:readonly Route[],asOf:string){
 if(positions.length>5000)throw Error("POSITION_LIMIT_EXCEEDED");
 return positions.map((p,index)=>({index,resolution:resolveDeclaredPosition(p,routes,asOf)}));
}
