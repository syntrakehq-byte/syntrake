import { z } from "zod";

const timestamp=z.iso.datetime();
const id=z.string().min(1).max(256);
const pageSchema=z.object({
  contractVersion:z.literal("news-consumer-v1"),consumer:z.literal("INVESTING"),
  news:z.object({schemaVersion:z.literal("1.0"),requestId:id,
    status:z.enum(["AVAILABLE","PARTIAL","STALE","UNAVAILABLE"]),asOf:timestamp,servedAt:timestamp,
    data:z.array(z.unknown()).max(100),qualityFlags:z.array(z.string()),nextCursor:z.string().min(1).nullable()}),
});
const publicationSchema=z.object({publicationRevisionId:id,asKnownAt:timestamp});
const factSchema=z.object({factEventId:id,factRevisionId:id,
  confirmationStatus:z.enum(["PRIMARY_CONFIRMED","CORROBORATED","REPORTED","UNVERIFIED","DISPUTED"]),
  lifecycleStatus:z.enum(["ACTIVE","CORRECTED","RETRACTED"]),asKnownAt:timestamp,committedAt:timestamp});
type Fact=Omit<z.infer<typeof factSchema>,"committedAt">;
type Coverage={status:"AVAILABLE"|"PARTIAL"|"UNAVAILABLE";paginationComplete:boolean;facts:Fact[]|null;publicationRevisionIds:string[]|null};
const unavailable=():Coverage=>({status:"UNAVAILABLE",paginationComplete:false,facts:null,publicationRevisionIds:null});
/** Validate only the bounded global metadata requested by the existing receipt.
 * No news text, account details, target inference or investment authority. */
export function projectObservationNewsCoverage(raw:unknown,cutoff:string):Coverage{
  if(!timestamp.safeParse(cutoff).success)return unavailable();
  const at=Date.parse(cutoff);
  const root=z.object({asOf:timestamp,status:z.enum(["AVAILABLE","PARTIAL","UNAVAILABLE"]),paginationComplete:z.boolean(),publications:z.unknown(),events:z.unknown()}).safeParse(raw);
  if(!root.success||Date.parse(root.data.asOf)!==at||root.data.status==="UNAVAILABLE")return unavailable();
  function page(value:unknown){
    const p=pageSchema.safeParse(value);
    if(!p.success||p.data.news.status==="UNAVAILABLE"||Date.parse(p.data.news.asOf)!==at||Date.parse(p.data.news.servedAt)<at)return null;
    return p.data.news;
  }
  const p=page(root.data.publications),f=page(root.data.events);
  const publications=z.array(publicationSchema).safeParse(p?.data);
  const events=z.array(factSchema).safeParse(f?.data);
  let publicationRevisionIds:string[]|null=null,facts:Fact[]|null=null;
  if(publications.success&&publications.data.every(r=>Date.parse(r.asKnownAt)<=at)&&new Set(publications.data.map(r=>r.publicationRevisionId)).size===publications.data.length)
    publicationRevisionIds=publications.data.map(r=>r.publicationRevisionId);
  if(events.success&&events.data.every(r=>Date.parse(r.asKnownAt)<=at&&Date.parse(r.committedAt)<=at)&&
      new Set(events.data.map(r=>r.factRevisionId)).size===events.data.length&&new Set(events.data.map(r=>r.factEventId)).size===events.data.length)
    facts=events.data.map(r=>({factEventId:r.factEventId,factRevisionId:r.factRevisionId,confirmationStatus:r.confirmationStatus,lifecycleStatus:r.lifecycleStatus,asKnownAt:r.asKnownAt}));
  if(facts===null&&publicationRevisionIds===null)return unavailable();
  const paginationComplete=facts!==null&&publicationRevisionIds!==null&&root.data.paginationComplete&&p?.nextCursor===null&&f?.nextCursor===null;
  const full=paginationComplete&&root.data.status==="AVAILABLE"&&p?.status==="AVAILABLE"&&f?.status==="AVAILABLE"&&p.qualityFlags.length===0&&f.qualityFlags.length===0;
  return {status:full?"AVAILABLE":"PARTIAL",paginationComplete,facts,publicationRevisionIds};
}
