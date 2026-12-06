import { z } from "zod";
import { validateEnvelope, type DataEnvelope } from "../../market-data-core/contracts";
import { canonicalIdentity, type RegistryInstrument, type RegistryListing } from "../../market-data-core/identity";
import { evaluateEnterpriseDcf } from "./discountedCashFlow";
const date=z.iso.date(), time=z.iso.datetime({precision:3});
const id=z.string().min(1).max(128), decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,29})(?:[.][0-9]{1,6})?$/);
const quoteDecimal=z.string().regex(/^(?:0|[1-9][0-9]{0,17})(?:[.][0-9]{1,12})?$/);
const capitalSchema=z.object({
  issuerId:z.uuid(),instrumentId:id,currency:z.string().regex(/^[A-Z]{3}$/),
  balanceDate:date,shareCountDate:date,baseRevisionId:id,
  coverage:z.literal("COMPLETE_REVIEWED_EQUITY_BRIDGE"),
  shareClass:z.literal("SOLE_ECONOMIC_COMMON_CLASS"),
  interestBearingDebt:decimal,nonOperatingCash:decimal,otherNonOperatingAssets:decimal,
  preferredClaims:decimal,nonControllingInterests:decimal,otherSeniorClaims:decimal,
  fullyDilutedCommonShares:decimal,
  reviewEvidenceId:id,
}).strict();
const quoteSchema=z.object({
  issuerId:z.uuid(),instrumentId:id,listingId:id,symbol:z.string().min(1).max(20),
  mic:z.string().regex(/^[A-Z0-9]{4}$/),currency:z.string().regex(/^[A-Z]{3}$/),
  marketDate:date,observedAt:time,price:quoteDecimal,
  priceType:z.literal("DAILY_CLOSE"),identityEvidenceId:id,
}).strict();
const contextSchema=z.object({asOf:time,observedAt:time,capitalPolicyId:id,quotePolicyId:id}).strict();
type Capital=z.infer<typeof capitalSchema>;type Quote=z.infer<typeof quoteSchema>;
type Context=z.infer<typeof contextSchema>;
type Available<T>=DataEnvelope<T>&{status:"AVAILABLE";value:T};
function accepted<T>(raw:unknown,guard:(v:unknown)=>v is T,policy:string,ctx:Context):Available<T>|null{
  try {
    const e=validateEnvelope(raw,guard);
    if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length!==0||
       e.rights.policyId!==policy||!e.rights.display||
       (e.rights.retentionUntil!==null&&Date.parse(e.rights.retentionUntil)<=Date.parse(ctx.observedAt))||
       !e.publishedAt||Date.parse(e.publishedAt)>Date.parse(e.asKnownAt)||
       Date.parse(e.firstSeenAt)>Date.parse(e.asKnownAt)||
       [e.publishedAt,e.firstSeenAt,e.ingestedAt,e.asKnownAt].some(x=>Date.parse(x)>Date.parse(ctx.asOf)))return null;
    return e;
  }catch{return null;}
}
const scale=1000000n;
function atoms(s:string,digits=6):bigint{
  const [whole,fraction=""]=s.replace(/^-/,"").split(".");
  return (BigInt(whole)*10n**BigInt(digits)+BigInt(fraction.padEnd(digits,"0")))*(s.startsWith("-")?-1n:1n);
}
function format(n:bigint):string{
  const m=n<0n?-n:n;return (n<0n?"-":"")+(m/scale).toString()+"."+(m%scale).toString().padStart(6,"0");
}
function rounded(n:bigint,d:bigint):bigint{
  if(d<=0n)throw Error("EQUITY_DENOMINATOR_INVALID");
  const m=n<0n?-n:n;return ((2n*m+d)/(2n*d))*(n<0n?-1n:1n);
}
function age(day:string,cutoff:string):number{return (Date.parse(cutoff.slice(0,10))-Date.parse(day))/86400000;}
type Failure="DCF_UNAVAILABLE"|"IDENTITY_UNRESOLVED"|"CAPITAL_EVIDENCE_UNAVAILABLE"|"CAPITAL_STALE_OR_INCONSISTENT"|"QUOTE_UNAVAILABLE"|"QUOTE_STALE_OR_INCONSISTENT"|"NONPOSITIVE_EQUITY";
const unavailable=(reason:Failure)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
/** Pure research calculation, not an execution or recommendation. Registry and
 * envelope producers must be server-reviewed; structural validation does not
 * itself authenticate statements or prove the complete capital bridge. */
export function evaluateCommonEquity(input:{
  annualEvidence:unknown;dcfRequest:unknown;capitalEvidence:unknown;quoteEvidence:unknown;
  registry:{instrument:RegistryInstrument;listing:RegistryListing};context:unknown;
}){
  const ctx=contextSchema.parse(input.context);
  if(Date.parse(ctx.asOf)>Date.parse(ctx.observedAt))throw Error("EQUITY_CONTEXT_INVALID");
  const dcf=evaluateEnterpriseDcf(input.annualEvidence,input.dcfRequest);
  // One observation clock governs all evidence retention checks, including the nested DCF.
  if(dcf.status!=="AVAILABLE"||dcf.asOf!==ctx.asOf||dcf.observedAt!==ctx.observedAt)return unavailable("DCF_UNAVAILABLE");
  let identity:ReturnType<typeof canonicalIdentity>;
  try{identity=canonicalIdentity(input.registry);}catch{return unavailable("IDENTITY_UNRESOLVED");}
  if(identity.kind!=="EQUITY"||input.registry.instrument.issuerId!==dcf.issuerId||
    identity.currency!==dcf.currency||input.registry.listing.validFrom>ctx.asOf.slice(0,10)||
    (input.registry.listing.validTo!==null&&input.registry.listing.validTo<=ctx.asOf.slice(0,10)))return unavailable("IDENTITY_UNRESOLVED");
  const cap=accepted(input.capitalEvidence,(v):v is Capital=>capitalSchema.safeParse(v).success,ctx.capitalPolicyId,ctx);
  if(!cap)return unavailable("CAPITAL_EVIDENCE_UNAVAILABLE");
  const a=cap.value;
  if(a.issuerId!==dcf.issuerId||a.instrumentId!==identity.instrumentId||a.currency!==dcf.currency||
    a.baseRevisionId!==dcf.sourceRevisionId||age(a.balanceDate,ctx.asOf)<0||age(a.balanceDate,ctx.asOf)>120||
    age(a.shareCountDate,ctx.asOf)<0||age(a.shareCountDate,ctx.asOf)>120||
    a.balanceDate>cap.publishedAt!.slice(0,10)||a.shareCountDate>cap.publishedAt!.slice(0,10)||
    atoms(a.fullyDilutedCommonShares)<=0n)return unavailable("CAPITAL_STALE_OR_INCONSISTENT");
  const q=accepted(input.quoteEvidence,(v):v is Quote=>quoteSchema.safeParse(v).success,ctx.quotePolicyId,ctx);
  if(!q)return unavailable("QUOTE_UNAVAILABLE");
  const v=q.value;
  // A prior UTC date alone does not establish a completed local session:
  // the upstream Market Core must certify DAILY_CLOSE on the resolved listing.
  if(v.issuerId!==dcf.issuerId||v.instrumentId!==identity.instrumentId||v.listingId!==identity.listingId||
    v.symbol!==identity.symbol||v.mic!==identity.mic||v.currency!==identity.currency||
    q.marketDate!==v.marketDate||v.marketDate<input.registry.listing.validFrom||
    age(v.marketDate,ctx.asOf)<1||age(v.marketDate,ctx.asOf)>4||
    Date.parse(v.observedAt)>Date.parse(q.asKnownAt)||v.marketDate>=v.observedAt.slice(0,10)||
    Date.parse(ctx.asOf)-Date.parse(v.observedAt)>300000||atoms(v.price,12)<=0n)
      return unavailable("QUOTE_STALE_OR_INCONSISTENT");
  const adjustment=atoms(a.nonOperatingCash)+atoms(a.otherNonOperatingAssets)-atoms(a.interestBearingDebt)-
    atoms(a.preferredClaims)-atoms(a.nonControllingInterests)-atoms(a.otherSeniorClaims);
  const shares=atoms(a.fullyDilutedCommonShares),price=atoms(v.price,12);
  const values=dcf.scenarios.map(s=>{
    const equity=atoms(s.enterpriseValue)+adjustment;
    if(equity<=0n)return null;
    // Margin of safety = (intrinsic value - price) / intrinsic value.
    // Use the unrounded quotient of the DCF output and share count.
    return {name:s.name,equityValue:format(equity),valuePerShare:format(rounded(equity*scale,shares)),
      marginOfSafety:format(rounded((equity*scale*scale-price*shares)*scale,equity*scale*scale))};
  });
  if(values.some(s=>s===null))return unavailable("NONPOSITIVE_EQUITY");
  return {status:"AVAILABLE" as const,method:"COMMON_EQUITY_DCF_V1" as const,authority:"NONE" as const,
    issuerId:dcf.issuerId,instrumentId:identity.instrumentId,listingId:identity.listingId,currency:dcf.currency,
    asOf:ctx.asOf,marketDate:v.marketDate,marketPrice:v.price,
    revisions:{annual:dcf.sourceRevisionId,capital:cap.revisionId,quote:q.revisionId},
    scenarios:values.filter((s):s is NonNullable<typeof s>=>s!==null)};
}
