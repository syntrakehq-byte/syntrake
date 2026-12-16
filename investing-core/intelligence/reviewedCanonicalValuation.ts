import {createHash} from "node:crypto";
import {z} from "zod";
import type {CatalogCandidate} from "../../market-data-core/instrumentDiscovery";
import type {CanonicalIdentity} from "../../market-data-core/canonicalIdentityResolver";
import {resolveSecIssuerForListing} from "../../market-data-core/secIssuerIdentity";
import {buildReviewedDcf} from "./reviewedDcfAssumptions";
import {evaluateResolvedSecCommonEquity} from "./equityValuation";

const contextSchema=z.object({asOf:z.iso.datetime({precision:3}),observedAt:z.iso.datetime({precision:3}),
 assumptionPolicyId:z.string().min(1).max(128),capitalPolicyId:z.string().min(1).max(128),quotePolicyId:z.string().min(1).max(128)}).strict();
type Input={candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedRegistryPolicyIds:readonly string[];
 annualEvidence:unknown;reviewedAssumptions:unknown;capitalEvidence:unknown;quoteEvidence:unknown;context:unknown};
const blocked=(stage:"CONTEXT"|"IDENTITY"|"REVIEWED_DCF"|"EQUITY",reason:string)=>({status:"UNAVAILABLE" as const,stage,reason,authority:"NONE" as const,valuation:null});
/** Server-only composition boundary. The inputs MUST come from approved
 * evidence producers, not a client request. Validation is not independent
 * review or signature verification. No conditional sensitivity fallback. */
export function evaluateReviewedCanonicalValuation(input:Input){
 try{
  const c=contextSchema.safeParse(input.context);
  if(!c.success||c.data.asOf>c.data.observedAt)return blocked("CONTEXT","INVALID_CUTOFF");
  const ctx=c.data;
  const resolved=resolveSecIssuerForListing({candidate:input.candidate,registry:input.registry,approvedRightsPolicyIds:input.approvedRegistryPolicyIds,asOf:ctx.asOf});
  if(resolved.status!=="AVAILABLE"||!input.approvedRegistryPolicyIds.includes(input.candidate.source.licensePolicyId))return blocked("IDENTITY","IDENTITY_UNRESOLVED");
  const dcf=buildReviewedDcf(input.annualEvidence,input.reviewedAssumptions,{asOf:ctx.asOf,observedAt:ctx.observedAt,approvedReviewPolicyId:ctx.assumptionPolicyId});
  if(dcf.status!=="AVAILABLE")return blocked("REVIEWED_DCF",dcf.reason);
  if(dcf.request.issuerId!==resolved.mapping.issuerId)return blocked("IDENTITY","ISSUER_MISMATCH");
  const equityInputs={candidate:input.candidate,registry:input.registry,
   approvedRegistryPolicyIds:input.approvedRegistryPolicyIds,annualEvidence:input.annualEvidence,dcfRequest:dcf.request,
   capitalEvidence:input.capitalEvidence,quoteEvidence:input.quoteEvidence,
   context:{asOf:ctx.asOf,observedAt:ctx.observedAt,capitalPolicyId:ctx.capitalPolicyId,quotePolicyId:ctx.quotePolicyId}};
  const equity=evaluateResolvedSecCommonEquity(equityInputs);
  if(equity.status!=="AVAILABLE")return blocked("EQUITY",equity.reason);
  if(new Set([equity.revisions.annual,equity.revisions.capital,equity.revisions.quote,dcf.reviewRevisionId]).size!==4)
    return blocked("EQUITY","REVISION_NAMESPACE_COLLISION");
  return {status:"AVAILABLE" as const,authority:"NONE" as const,valuation:equity,
   sensitivity:assessValuationSensitivity(equityInputs,dcf,equity),
   reviewedAssumptionRevisionId:dcf.reviewRevisionId,reviewEvidenceId:dcf.reviewEvidenceId,dcf:dcf.result};
 }catch{return blocked("CONTEXT","INVALID_INPUT");}
}


type Dcf=Extract<ReturnType<typeof buildReviewedDcf>,{status:"AVAILABLE"}>;
type Equity=Extract<ReturnType<typeof evaluateResolvedSecCommonEquity>,{status:"AVAILABLE"}>;
type Inputs=Parameters<typeof evaluateResolvedSecCommonEquity>[0];
const scale=1_000_000n;
function units(value:string,places=6){
 const [whole,fraction=""]=value.split(".");
 if(!/^\d+(?:\.\d+)?$/.test(value)||fraction.length>places)throw Error("INVALID_AMOUNT");
 return BigInt(whole+fraction.padEnd(places,"0"));
}
function ratio(n:bigint,d:bigint){
 if(d<=0n)return null;
 const q=(2n*n*scale+d)/(2n*d);
 return (q/scale).toString()+"."+(q%scale).toString().padStart(6,"0");
}
const hash=(x:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(x)).digest("hex");
// Diagnostics only. These fixed stresses are not calibrated forecasts.
const shocks=[
 {name:"COST_OF_CAPITAL",waccBps:100,growthBps:0},
 {name:"TERMINAL_GROWTH",waccBps:0,growthBps:-50},
 {name:"COMBINED",waccBps:100,growthBps:-50},
] as const;

/** Internal composition only. Revalue every shock against the same approved
 * evidence and isolate the results from the reviewed central valuation. */
function assessValuationSensitivity(input:Inputs,dcf:Dcf,base:Equity){
 const shares=units(z.object({value:z.object({fullyDilutedCommonShares:z.string()})}).parse(input.capitalEvidence).value.fullyDilutedCommonShares);
 const price=units(base.marketPrice,12);
 const market=shares*price; // scale 10^18
 const equityAt=(s:Equity["scenarios"][number])=>units(s.equityValue)*scale*scale;
 const [low,central,high]=base.scenarios;
 const ev=units(dcf.result.range.central)*scale*scale;
 // Hold the equity bridge and discount rates constant. Scaling every FCFF,
 // including terminal FCFF, scales EV linearly. This is not a growth rate.
 const implied=market+ev-equityAt(central);
 const position=market<equityAt(low)?"BELOW_RANGE":market>equityAt(high)?"ABOVE_RANGE":"WITHIN_RANGE";
 const stress=shocks.map(shock=>{
  const scenarios=dcf.request.scenarios.map(s=>({...s,
   assumptionId:hash([s.assumptionId,shock]),waccBps:s.waccBps+shock.waccBps,
   terminalGrowthBps:s.terminalGrowthBps+shock.growthBps}));
  let r:ReturnType<typeof evaluateResolvedSecCommonEquity>;
  try{r=evaluateResolvedSecCommonEquity({...input,dcfRequest:{...dcf.request,scenarios}});}
  catch{return {...shock,status:"UNAVAILABLE" as const,reason:"STRESS_INPUT_OUT_OF_DOMAIN"};}
  if(r.status!=="AVAILABLE")return {...shock,status:"UNAVAILABLE" as const,reason:r.reason};
  const [a,b,c]=r.scenarios;
  return {...shock,status:"CALCULATED" as const,low:a.valuePerShare,central:b.valuePerShare,
   high:c.valuePerShare,centralMargin:b.marginOfSafety,belowConservative:market<equityAt(a)};
 });
 const complete=stress.every(s=>s.status==="CALCULATED");
 const result={
  schema:"reviewed-equity-sensitivity-v1",authority:"NONE" as const,decision:"ABSTAIN" as const,
  orders:null,issuerId:base.issuerId,instrumentId:base.instrumentId,listingId:base.listingId,
  asOf:base.asOf,marketDate:base.marketDate,price:base.marketPrice,currency:base.currency,
  revisions:{...base.revisions,assumptions:dcf.reviewRevisionId},identityEvidenceIds:base.identityEvidenceIds,
  position,range:{low:low.valuePerShare,central:central.valuePerShare,high:high.valuePerShare},
  impliedFcffMultiplier:implied>0n?ratio(implied,ev):null,
  relativeSpread:ratio(equityAt(high)-equityAt(low),equityAt(central)),
  centralTerminalFraction:dcf.result.scenarios[1].terminalValueFraction,
  stress,coverage:complete?"COMPLETE":"PARTIAL",
  belowConservativeInAllCases:complete?position==="BELOW_RANGE"&&stress.every(s=>s.belowConservative):null,
 };
 return {...result,revisionId:hash(result)};
}
