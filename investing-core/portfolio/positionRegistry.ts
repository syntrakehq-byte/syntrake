import {z} from "zod";
import {prepareReviewedPreviewRegistry} from "../../market-data-core/reviewedPreviewRegistry";
import {validIsin} from "./portfolioImportDraft";

const uuid=z.uuid().transform(x=>x.toLowerCase()),day=z.iso.date().nullable();
const row=z.object({evidenceId:uuid,value:z.string().refine(validIsin),instrumentRef:uuid,sourceId:uuid,
 snapshotId:uuid,policyId:uuid,validFrom:day,validTo:day,observedAt:z.iso.datetime({precision:3})}).strict();
const policy=z.object({id:uuid,key:z.string().min(1).max(128)}).strict();

// Only call with the same trusted, read-only database snapshot. The server
// independently approves the source and policy. Never derive either from an import.
export function positionRegistry(snapshot:{raw:unknown;isins:unknown[];policies:unknown[]},
 at:string,sourceId?:string,policyKey?:string){
 const routes=prepareReviewedPreviewRegistry(snapshot.raw,at,at);
 if(!snapshot.isins.length||!sourceId||!policyKey)return routes;
 const approved=policy.parse(z.array(policy).length(1).parse(snapshot.policies)[0]);
 const source=uuid.parse(sourceId);
 if(approved.key!==policyKey)throw Error("ISIN_POLICY_MISMATCH");
 const rows=z.array(row).max(1000).parse(snapshot.isins);
 const ids=new Set(routes.flatMap(r=>r.registry.flatMap(i=>i.identifiers.map(e=>e.evidenceId.toLowerCase()))));
 const seen=new Set<string>(),instruments=new Map<string,typeof rows[number]>();
 const date=at.slice(0,10);
 for(const e of rows){
  if(e.policyId!==approved.id||e.sourceId!==source||e.observedAt>at||
     (e.validFrom&&date<e.validFrom)||(e.validTo&&date>=e.validTo)||
     ids.has(e.evidenceId)||seen.has(e.value)||instruments.has(e.instrumentRef))
    throw Error("ISIN_EVIDENCE_CONFLICT");
  ids.add(e.evidenceId);seen.add(e.value);instruments.set(e.instrumentRef,e);
 }
 return routes.map(r=>({...r,approvedRegistryPolicyIds:[...r.approvedRegistryPolicyIds,approved.key],
  registry:r.registry.map(i=>{
   const e=instruments.get(i.instrumentRef.toLowerCase());
   if(!e)return i;
   return {...i,identifiers:[...i.identifiers,{evidenceId:e.evidenceId,type:"ISIN" as const,value:e.value,
    scope:"INSTRUMENT" as const,source:"D1_REGISTRY" as const,verified:true,sourceId:e.sourceId,
    snapshotId:e.snapshotId,rightsPolicyId:approved.key,observedAt:e.observedAt,issuerRef:null,
    instrumentRef:i.instrumentRef,listingRef:null,validity:{validFrom:e.validFrom,validTo:e.validTo}}]};
  })}));
}
