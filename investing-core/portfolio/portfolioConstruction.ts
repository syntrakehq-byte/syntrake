import {createHash} from "node:crypto";
import {z} from "zod";
import {currencyCode} from "../domain/money";

// UUID case must not split an instrument or issuer into distinct exposures.
const uuid=z.uuid().transform(value=>value.toLowerCase());
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const instant=z.iso.datetime({precision:3}),bps=z.number().int().min(0).max(10000);
const assetClass=z.enum(["EQUITY","FIXED_INCOME","CASH"]);
const securityClass=z.enum(["EQUITY","FIXED_INCOME"]);
const contextSchema=z.object({accountId:uuid,profileRevisionId:id,asOf:instant,observedAt:instant}).strict();
export const portfolioResearchPolicySchema=z.object({
 accountId:uuid,profileRevisionId:id,mandateRevisionId:id,reviewEvidenceId:id,
 scope:z.literal("REVIEWED_RESEARCH_POLICY"),baseCurrency:currencyCode,
 validFrom:instant,validUntil:instant,
 method:z.enum(["STRATEGIC_EQUAL_WITHIN_CLASS","EQUAL_WEIGHT_WITH_CASH_RESERVE"]),
 cashTargetBps:bps,strategicTargets:z.array(z.object({assetClass:securityClass,weightBps:bps}).strict()).max(2),
 classLimits:z.array(z.object({assetClass,minBps:bps,maxBps:bps}).strict()).length(3),
 maxSingleInstrumentBps:bps,maxDirectIssuerBps:bps,maxSingleFundBps:bps
}).strict();
const universeSchema=z.object({
 accountId:uuid,profileRevisionId:id,mandateRevisionId:id,revisionId:id,asKnownAt:instant,
 scope:z.literal("REVIEWED_RESEARCH_UNIVERSE"),
 instruments:z.array(z.object({instrumentId:uuid,listingId:uuid,issuerId:uuid,
 kind:z.enum(["EQUITY","ETF"]),assetClass:securityClass,currency:currencyCode,
 identityEvidenceId:id,eligibilityReviewId:id}).strict()).min(1).max(200)
}).strict();
type Security=z.infer<typeof universeSchema>["instruments"][number];
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,weights:null});
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
/** Stable equal-weight arithmetic in integer bps, no optimization objective,
 * automatic security selection or covariance assumptions. Remainder ties use
 * canonical instrument IDs. All members are retained; infeasible limits cause
 * abstention instead of silently excluding instruments or relaxing policy. */
function equal(members:Security[],total:number){
 const sorted=[...members].sort((a,b)=>a.instrumentId.localeCompare(b.instrumentId));
 const each=Math.floor(total/sorted.length),left=total%sorted.length;
 return sorted.map((m,i)=>({...m,weightBps:each+(i<left?1:0)}));
}
/** Candidate weights only. Trusted server must independently authenticate
 * ownership, mandate and universe reviews; input fields cannot prove that.
 * Currency restricted to base currency in this first method. Direct issuer
 * concentration is not ETF look-through exposure. No holdings, orders, risk
 * certification, or authorization. Cash is a separate sleeve, not a security. */
export function constructConditionalPortfolio(input:{context:unknown;policy:unknown;universe:unknown},candidateWeights?:unknown){
 const c=contextSchema.safeParse(input.context),p=portfolioResearchPolicySchema.safeParse(input.policy),u=universeSchema.safeParse(input.universe);
 if(!c.success||!p.success||!u.success)return unavailable("EVIDENCE_INVALID_OR_MISSING");
 const x=c.data,m=p.data,v=u.data;
 if(x.accountId!==m.accountId||x.accountId!==v.accountId||x.profileRevisionId!==m.profileRevisionId||
 x.profileRevisionId!==v.profileRevisionId||m.mandateRevisionId!==v.mandateRevisionId)return unavailable("ACCOUNT_OR_REVISION_MISMATCH");
 if(x.asOf>x.observedAt||m.validFrom>=m.validUntil||x.asOf<m.validFrom||x.asOf>=m.validUntil||
 v.asKnownAt>x.asOf||Date.parse(x.asOf)-Date.parse(v.asKnownAt)>300000)return unavailable("EVIDENCE_STALE_OR_FUTURE");
 if(new Set(v.instruments.map(i=>i.instrumentId)).size!==v.instruments.length||
 new Set(v.instruments.map(i=>i.listingId)).size!==v.instruments.length)return unavailable("DUPLICATE_INSTRUMENT_OR_LISTING");
 if(v.instruments.some(i=>i.currency!==m.baseCurrency||i.kind==="EQUITY"&&i.assetClass!=="EQUITY"))return unavailable("UNSUPPORTED_INSTRUMENT_OR_CURRENCY");
 if(new Set(m.classLimits.map(l=>l.assetClass)).size!==3||m.classLimits.some(l=>l.minBps>l.maxBps))return unavailable("INVALID_CLASS_LIMITS");
 if(m.cashTargetBps===10000)return unavailable("CASH_ONLY_NOT_SUPPORTED");
 let weights:ReturnType<typeof equal>;
 if(m.method==="EQUAL_WEIGHT_WITH_CASH_RESERVE"){
  if(m.strategicTargets.length!==0)return unavailable("METHOD_TARGET_MISMATCH");
  weights=equal(v.instruments,10000-m.cashTargetBps);
 }else{
  if(new Set(m.strategicTargets.map(t=>t.assetClass)).size!==m.strategicTargets.length||
  m.strategicTargets.some(t=>t.weightBps===0)||
  m.strategicTargets.reduce((s,t)=>s+t.weightBps,0)+m.cashTargetBps!==10000)
   return unavailable("INVALID_STRATEGIC_TARGETS");
  if(v.instruments.some(i=>!m.strategicTargets.some(t=>t.assetClass===i.assetClass))||
  m.strategicTargets.some(t=>!v.instruments.some(i=>i.assetClass===t.assetClass)))return unavailable("TARGET_UNIVERSE_MISMATCH");
  weights=m.strategicTargets.flatMap(t=>equal(v.instruments.filter(i=>i.assetClass===t.assetClass),t.weightBps));
 }
 weights.sort((a,b)=>a.instrumentId.localeCompare(b.instrumentId));
 if(candidateWeights!==undefined){
  const supplied=z.array(z.object({instrumentId:uuid,weightBps:bps}).strict()).min(1).max(200).safeParse(candidateWeights);
  if(!supplied.success||supplied.data.length!==weights.length||
    new Set(supplied.data.map(w=>w.instrumentId)).size!==weights.length||
    weights.some(w=>!supplied.data.some(v=>v.instrumentId===w.instrumentId)))return unavailable("CANDIDATE_WEIGHT_IDENTITY_MISMATCH");
  const proposed=weights.map(w=>({...w,weightBps:supplied.data.find(v=>v.instrumentId===w.instrumentId)!.weightBps}));
  // An optimizer cannot move capital between classes or change the cash target.
  for(const cls of ["EQUITY","FIXED_INCOME"] as const){
   const sum=(rows:typeof weights)=>rows.filter(w=>w.assetClass===cls).reduce((s,w)=>s+w.weightBps,0);
   if(sum(weights)!==sum(proposed))return unavailable("CANDIDATE_CLASS_TARGET_MISMATCH");
  }
  weights=proposed;
 }
 if(weights.some(w=>w.weightBps===0||w.weightBps>m.maxSingleInstrumentBps||
  w.kind==="ETF"&&w.weightBps>m.maxSingleFundBps))return unavailable("INSTRUMENT_LIMIT_BREACH");
 const direct=new Map<string,number>();
 for(const w of weights)if(w.kind==="EQUITY")direct.set(w.issuerId,(direct.get(w.issuerId)??0)+w.weightBps);
 if([...direct.values()].some(w=>w>m.maxDirectIssuerBps))return unavailable("DIRECT_ISSUER_LIMIT_BREACH");
 const classWeights=[{assetClass:"CASH" as const,weightBps:m.cashTargetBps},
 ...(["EQUITY","FIXED_INCOME"] as const).map(assetClass=>({assetClass,weightBps:weights.filter(w=>w.assetClass===assetClass).reduce((s,w)=>s+w.weightBps,0)}))];
 if(classWeights.reduce((s,w)=>s+w.weightBps,0)!==10000)return unavailable("WEIGHT_INVARIANT_BREACH");
 if(classWeights.some(w=>{const l=m.classLimits.find(l=>l.assetClass===w.assetClass)!;return w.weightBps<l.minBps||w.weightBps>l.maxBps;}))
  return unavailable("ASSET_CLASS_LIMIT_BREACH");
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,method:candidateWeights===undefined?m.method:"REVIEWED_CANDIDATE_WEIGHTS" as const,
 accountId:x.accountId,profileRevisionId:x.profileRevisionId,mandateRevisionId:m.mandateRevisionId,
 policyDigest:hash(m),universeAsKnownAt:v.asKnownAt,reviewEvidenceId:m.reviewEvidenceId,universeRevisionId:v.revisionId,asOf:x.asOf,baseCurrency:m.baseCurrency,
 weights,classWeights,cashWeightBps:m.cashTargetBps,
 directIssuerWeights:[...direct.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([issuerId,weightBps])=>({issuerId,weightBps})),
 expectedReturn:null,volatility:null,covariance:null,orders:null,executionEligibility:"UNAVAILABLE" as const,
 blockers:["AUTHENTICATED_MANDATE_AND_UNIVERSE_REQUIRED","ETF_LOOKTHROUGH_EXPOSURE_UNVERIFIED","INDEPENDENT_PORTFOLIO_RISK_REVIEW_REQUIRED",
 "RECONCILED_HOLDINGS_AND_CASH_REQUIRED","BROKER_COST_AND_LIQUIDITY_REVIEW_REQUIRED"]};
 return {...result,revisionId:hash(result)};
}
export function describePortfolioMethods(){
 return [
  {method:"STRATEGIC_EQUAL_WITHIN_CLASS",status:"CONDITIONAL_RESEARCH"},
  {method:"EQUAL_WEIGHT_WITH_CASH_RESERVE",status:"CONDITIONAL_RESEARCH"},
  {method:"MINIMUM_VARIANCE",status:"CONDITIONAL_RESEARCH"},
  {method:"RISK_PARITY",status:"CONDITIONAL_RESEARCH"},
  {method:"REGULARIZED_MEAN_VARIANCE",status:"CONDITIONAL_RESEARCH"},
  {method:"BLACK_LITTERMAN",status:"CONDITIONAL_RESEARCH"},
  {method:"HIERARCHICAL_RISK_PARITY",status:"CONDITIONAL_RESEARCH"}
 ].map(m=>({...m,authority:"NONE" as const}));
}
