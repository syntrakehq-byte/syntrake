import { z } from "zod";
import { validateEnvelope, type DataEnvelope } from "../../market-data-core/contracts";
import { canonicalIdentity, type RegistryInstrument, type RegistryListing } from "../../market-data-core/identity";
import {analyzeAnnualFundamentals} from "./fundamentalAnalysis";
import { evaluateEnterpriseDcf, analyzeEnterpriseDcfSensitivity } from "./discountedCashFlow";
import { resolveSecIssuerForListing } from "../../market-data-core/secIssuerIdentity";
import { SEC_ANNUAL_POLICY, readSecAnnualStatements } from "../../market-data-core/secAnnualStatements";
import type { CatalogCandidate } from "../../market-data-core/instrumentDiscovery";
import type { CanonicalIdentity } from "../../market-data-core/canonicalIdentityResolver";
import { statementSchema, type AnnualStatement } from "../../market-data-core/annualStatement";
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
type ValuationInputs={capitalEvidence:unknown;quoteEvidence:unknown;registry:{instrument:RegistryInstrument;listing:RegistryListing}};
function readValuationInputs(input:ValuationInputs,ctx:Context,base:{issuerId:string;currency:string;sourceRevisionId:string}){
  let identity:ReturnType<typeof canonicalIdentity>;
  try{identity=canonicalIdentity(input.registry);}catch{return unavailable("IDENTITY_UNRESOLVED");}
  if(identity.kind!=="EQUITY"||input.registry.instrument.issuerId!==base.issuerId||
    identity.currency!==base.currency||input.registry.listing.validFrom>ctx.asOf.slice(0,10)||
    (input.registry.listing.validTo!==null&&input.registry.listing.validTo<=ctx.asOf.slice(0,10)))return unavailable("IDENTITY_UNRESOLVED");
  const cap=accepted(input.capitalEvidence,(v):v is Capital=>capitalSchema.safeParse(v).success,ctx.capitalPolicyId,ctx);
  if(!cap)return unavailable("CAPITAL_EVIDENCE_UNAVAILABLE");
  const a=cap.value;
  if(a.issuerId!==base.issuerId||a.instrumentId!==identity.instrumentId||a.currency!==base.currency||
    a.baseRevisionId!==base.sourceRevisionId||age(a.balanceDate,ctx.asOf)<0||age(a.balanceDate,ctx.asOf)>120||
    age(a.shareCountDate,ctx.asOf)<0||age(a.shareCountDate,ctx.asOf)>120||
    a.balanceDate>cap.publishedAt!.slice(0,10)||a.shareCountDate>cap.publishedAt!.slice(0,10)||
    atoms(a.fullyDilutedCommonShares)<=0n)return unavailable("CAPITAL_STALE_OR_INCONSISTENT");
  if(!cap.sourceRefs.length)return unavailable("CAPITAL_EVIDENCE_UNAVAILABLE");
  const q=accepted(input.quoteEvidence,(v):v is Quote=>quoteSchema.safeParse(v).success,ctx.quotePolicyId,ctx);
  if(!q)return unavailable("QUOTE_UNAVAILABLE");
  const v=q.value;
  // A prior UTC date alone does not establish a completed local session:
  // the upstream Market Core must certify DAILY_CLOSE on the resolved listing.
  if(v.issuerId!==base.issuerId||v.instrumentId!==identity.instrumentId||v.listingId!==identity.listingId||
    v.symbol!==identity.symbol||v.mic!==identity.mic||v.currency!==identity.currency||
    q.marketDate!==v.marketDate||v.marketDate<input.registry.listing.validFrom||
    age(v.marketDate,ctx.asOf)<1||age(v.marketDate,ctx.asOf)>4||
    Date.parse(v.observedAt)>Date.parse(q.asKnownAt)||v.marketDate>=v.observedAt.slice(0,10)||
    Date.parse(ctx.asOf)-Date.parse(v.observedAt)>300000||atoms(v.price,12)<=0n)
      return unavailable("QUOTE_STALE_OR_INCONSISTENT");

  return {status:"AVAILABLE" as const,identity,cap,q};
}

/** Pure research calculation, not an execution or recommendation. Registry and
 * envelope producers must be server-reviewed; structural validation does not
 * itself authenticate statements or prove the complete capital bridge. */
export function evaluateCommonEquity(input:{
  annualEvidence:unknown;dcfRequest:unknown;capitalEvidence:unknown;quoteEvidence:unknown;
  registry:{instrument:RegistryInstrument;listing:RegistryListing};context:unknown;sensitivityGrid?:unknown;
}){
  const ctx=contextSchema.parse(input.context);
  if(Date.parse(ctx.asOf)>Date.parse(ctx.observedAt))throw Error("EQUITY_CONTEXT_INVALID");
  const dcf=evaluateEnterpriseDcf(input.annualEvidence,input.dcfRequest);
  if(dcf.status!=="AVAILABLE"||dcf.asOf!==ctx.asOf||dcf.observedAt!==ctx.observedAt)return unavailable("DCF_UNAVAILABLE");
  const checked=readValuationInputs(input,ctx,dcf);
  if(checked.status!=="AVAILABLE")return checked;
  const {identity,cap,q}=checked,a=cap.value,v=q.value;
  const adjustment=atoms(a.nonOperatingCash)+atoms(a.otherNonOperatingAssets)-atoms(a.interestBearingDebt)-
    atoms(a.preferredClaims)-atoms(a.nonControllingInterests)-atoms(a.otherSeniorClaims);
  const shares=atoms(a.fullyDilutedCommonShares),price=atoms(v.price,12);
  const equityAt=(enterpriseValue:string)=>{
    const equity=atoms(enterpriseValue)+adjustment;
    if(equity<=0n)return null;
    // Margin of safety = (intrinsic value - price) / intrinsic value.
    // Use the unrounded quotient of the DCF output and share count.
    return {equityValue:format(equity),valuePerShare:format(rounded(equity*scale,shares)),
      marginOfSafety:format(rounded((equity*scale*scale-price*shares)*scale,equity*scale*scale))};
  };
  const values=dcf.scenarios.map(s=>{const equity=equityAt(s.enterpriseValue);return equity?{name:s.name,...equity}:null;});
  if(values.some(s=>s===null))return unavailable("NONPOSITIVE_EQUITY");
  const sensitivity=input.sensitivityGrid===undefined?null:analyzeEnterpriseDcfSensitivity(input.annualEvidence,input.dcfRequest,input.sensitivityGrid);
  const stressMargins=sensitivity?.status==="AVAILABLE"?(()=>{
    const low=equityAt(sensitivity.stressRange.low),high=equityAt(sensitivity.stressRange.high);
    return low&&high?{status:"AVAILABLE" as const,low:low.marginOfSafety,high:high.marginOfSafety}:
      {status:"NONPOSITIVE_STRESS_EQUITY" as const,low:null,high:null};
  })():null;
  return {status:"AVAILABLE" as const,method:"COMMON_EQUITY_DCF_V1" as const,authority:"NONE" as const,
    issuerId:dcf.issuerId,instrumentId:identity.instrumentId,listingId:identity.listingId,currency:dcf.currency,
    asOf:ctx.asOf,marketDate:v.marketDate,marketPrice:v.price,
    revisions:{annual:dcf.sourceRevisionId,capital:cap.revisionId,quote:q.revisionId},
    scenarios:values.filter((s):s is NonNullable<typeof s>=>s!==null),sensitivity,stressMargins};
}

const relativeContextSchema=contextSchema.extend({annualPolicyId:id}).strict();
/** Trailing annual, fully diluted equity value diagnostics, NOT conventional
 * market capitalization or a quoted trailing EPS multiple. Reuse the reviewed
 * capital/quote/registry gates without needing or inventing a DCF forecast.
 * The reported enterprise bridge is an estimate based on reviewed claims
 * and nonoperating assets; not observed market value of debt. */
export function evaluateRelativeValuation(input:ValuationInputs&{annualEvidence:unknown;context:unknown}){
 const c=relativeContextSchema.parse(input.context);
 const {annualPolicyId,...ctx}=c;
 if(Date.parse(ctx.asOf)>Date.parse(ctx.observedAt))throw Error("RELATIVE_CONTEXT_INVALID");
 const issuerId=input.registry.instrument.issuerId;
 if(!issuerId||!z.uuid().safeParse(issuerId).success)return unavailable("IDENTITY_UNRESOLVED");
 const base=analyzeAnnualFundamentals(input.annualEvidence,null,{issuerId,asOf:ctx.asOf,observedAt:ctx.observedAt,approvedRightsPolicyId:annualPolicyId});
 if(base.status==="UNAVAILABLE"||!base.reportingCurrency||!base.periodEnd||base.revisionIds.length!==1)
  return {status:"UNAVAILABLE" as const,reason:"ANNUAL_EVIDENCE_UNAVAILABLE" as const,authority:"NONE" as const};
 let annual:DataEnvelope<AnnualStatement>;
 try{annual=validateEnvelope(input.annualEvidence,(v):v is AnnualStatement=>statementSchema.safeParse(v).success);}catch{return {status:"UNAVAILABLE" as const,reason:"ANNUAL_EVIDENCE_UNAVAILABLE" as const,authority:"NONE" as const};}
 if(annual.status!=="AVAILABLE")return {status:"UNAVAILABLE" as const,reason:"ANNUAL_EVIDENCE_UNAVAILABLE" as const,authority:"NONE" as const};
 const checked=readValuationInputs(input,ctx,{issuerId,currency:base.reportingCurrency,sourceRevisionId:base.revisionIds[0]});
 if(checked.status!=="AVAILABLE")return checked;
 const {identity,cap,q}=checked,a=cap.value,v=q.value,s=annual.value;
 // Keep the entire price x shares numerator (18 decimal places), not a
 // rounded market value or weighted-average EPS denominator.
 const equity=atoms(v.price,12)*atoms(a.fullyDilutedCommonShares);
 const bridge=atoms(a.interestBearingDebt)+atoms(a.preferredClaims)+atoms(a.nonControllingInterests)+atoms(a.otherSeniorClaims)-atoms(a.nonOperatingCash)-atoms(a.otherNonOperatingAssets);
 const ev=equity+bridge*scale*scale;
 const value=(n:bigint)=>format(rounded(n,scale*scale));
 const available=(n:bigint,d:bigint)=>({value:format(rounded(n*scale,d)),reason:null});
 const missing=(reason:string)=>({value:null,reason});
 const denominator=(n:bigint,x:string|null)=>x===null?missing("MISSING_INPUT"):atoms(x)<=0n?missing("NONPOSITIVE_DENOMINATOR"):n<=0n?missing("NONPOSITIVE_NUMERATOR"):available(n,atoms(x)*scale*scale);
 const yieldMetric=(x:string|null)=>x===null?missing("MISSING_INPUT"):available(atoms(x)*scale*scale,equity);
 const cashFlow=base.metrics.freeCashFlow.value;
 const metrics={
  dilutedEquityToReportedNetIncome:denominator(equity,s.netIncome),
  dilutedEquityToSales:denominator(equity,s.revenue),
  dilutedEquityToCfoLessCapex:denominator(equity,cashFlow),
  reportedNetIncomeYieldOnDilutedEquity:yieldMetric(s.netIncome),
  cfoLessCapexYieldOnDilutedEquity:yieldMetric(cashFlow),
  estimatedEnterpriseValueToSales:denominator(ev,s.revenue),
  estimatedEnterpriseValueToReportedOperatingIncome:denominator(ev,s.operatingIncome)
 };
 return {status:Object.values(metrics).some(m=>m.value!==null)?"PARTIAL" as const:"UNAVAILABLE" as const,
 authority:"NONE" as const,scope:"TRAILING_ANNUAL_DILUTED_RELATIVE_VALUATION" as const,issuerId,
 instrumentId:identity.instrumentId,listingId:identity.listingId,currency:base.reportingCurrency,asOf:ctx.asOf,
 annualPeriodEnd:base.periodEnd,capitalBalanceDate:a.balanceDate,shareCountDate:a.shareCountDate,marketDate:v.marketDate,
 dilutedEquityValue:value(equity),estimatedEnterpriseValue:ev>0n?value(ev):null,metrics,
 revisions:{annual:annual.revisionId,capital:cap.revisionId,quote:q.revisionId},
 conventionalMarketCap:null,conventionalPE:null,evEbitda:null,priceBook:null,peerRanking:null,
 limitations:["DILUTED_EQUITY_NOT_CONVENTIONAL_MARKET_CAP","REPORTED_NET_INCOME_NOT_CERTIFIED_COMMON_EARNINGS","TRAILING_ANNUAL_NOT_TTM",
 "CFO_LESS_CAPEX_NOT_UNLEVERED_FCFF","REVIEWED_CLAIMS_NOT_OBSERVED_DEBT_MARKET_VALUE","NO_PEER_CALIBRATION","NO_INVESTMENT_AUTHORITY"]};
}

/** Integration boundary for SEC-backed common equity research. No ticker-to-UUID
 * inference, no conversion of descriptive Market quotes to canonical evidence.
 * The server must supply a trusted registry, reviewed capital and canonical
 * price envelope from its existing Market boundary, and reviewed FCFF inputs.
 * No browser entry point or investment authority. */
export function evaluateResolvedSecCommonEquity(input:{
  candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedRegistryPolicyIds:readonly string[];
  annualEvidence:unknown;dcfRequest:unknown;capitalEvidence:unknown;quoteEvidence:unknown;context:unknown;
}){
  const ctx=contextSchema.parse(input.context);
  if(Date.parse(ctx.asOf)>Date.parse(ctx.observedAt))throw Error("EQUITY_CONTEXT_INVALID");
  const resolved=resolveSecIssuerForListing({candidate:input.candidate,registry:input.registry,asOf:ctx.asOf,approvedRightsPolicyIds:input.approvedRegistryPolicyIds});
  if(resolved.status!=="AVAILABLE"||!input.approvedRegistryPolicyIds.includes(input.candidate.source.licensePolicyId))return unavailable("IDENTITY_UNRESOLVED");
  const i=resolved.identity,l=i.listing;
  // Unknown listing start is not sufficient for a dated quote.
  if(l.validity.validFrom===null||l.mic===null||l.tradingCurrency!=="USD")return unavailable("IDENTITY_UNRESOLVED");
  const annual=accepted(input.annualEvidence,(x):x is AnnualStatement=>statementSchema.safeParse(x).success,SEC_ANNUAL_POLICY,ctx);
  const cik=String(Number(resolved.mapping.cik));
  if(!annual||annual.value.issuerId!==resolved.mapping.issuerId||annual.sourceRefs.length!==1||
    !annual.sourceRefs.every(s=>s.provider==="SEC_EDGAR"&&/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/.test(s.originalSourceId)&&
      s.sourceDocumentUri==="https://www.sec.gov/Archives/edgar/data/"+cik+"/"+s.originalSourceId.replaceAll("-","")+"/"+s.originalSourceId+"-index.htm"))
    return unavailable("DCF_UNAVAILABLE");
  // The quote must reference evidence actually used by D3, not an arbitrary review string.
  const q=accepted(input.quoteEvidence,(x):x is Quote=>quoteSchema.safeParse(x).success,ctx.quotePolicyId,ctx);
  if(!q||!i.identifiers.some(e=>e.evidenceId===q.value.identityEvidenceId&&resolved.evidenceIds.includes(e.evidenceId)&&
    e.scope==="LISTING"&&e.listingRef===i.listingRef&&e.instrumentRef===i.instrumentRef&&
    (e.validity.validFrom===null||e.validity.validFrom<=q.value.marketDate)&&(e.validity.validTo===null||q.value.marketDate<e.validity.validTo)))
    return unavailable("QUOTE_UNAVAILABLE");
  const registry={instrument:{issuerId:i.issuerRef,instrumentId:i.instrumentRef,kind:"EQUITY" as const,denominationCurrency:i.denominationCurrency},
    listing:{listingId:i.listingRef,instrumentId:i.instrumentRef,mic:l.mic,tradingCurrency:l.tradingCurrency,ticker:l.ticker,validFrom:l.validity.validFrom,validTo:l.validity.validTo}};
  // The nested DCF cannot select another data policy.
  const dcfPolicy=z.object({approvedRightsPolicyId:z.literal(SEC_ANNUAL_POLICY)}).passthrough().safeParse(input.dcfRequest);
  if(!dcfPolicy.success)return unavailable("DCF_UNAVAILABLE");
  const valuation=evaluateCommonEquity({annualEvidence:annual,dcfRequest:input.dcfRequest,capitalEvidence:input.capitalEvidence,quoteEvidence:q,registry,context:ctx});
  return valuation.status==="AVAILABLE"?{...valuation,identityEvidenceIds:resolved.evidenceIds,issuerCik:resolved.mapping.cik}:valuation;
}

/** Bounded current SEC read after D3 resolution, before any valuation work.
 * Returns current evidence, not a historically backdated observation.
 * Callers must re-resolve at the final valuation cutoff. */
export async function readResolvedSecFundamentals(input:{
  candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedRegistryPolicyIds:readonly string[];
  asOf:string;userAgent:string;clock?:()=>Date;transport?:typeof fetch;
}){
  const r=resolveSecIssuerForListing({candidate:input.candidate,registry:input.registry,asOf:input.asOf,approvedRightsPolicyIds:input.approvedRegistryPolicyIds});
  if(r.status!=="AVAILABLE"||!input.approvedRegistryPolicyIds.includes(input.candidate.source.licensePolicyId))return unavailable("IDENTITY_UNRESOLVED");
  if(!input.approvedRegistryPolicyIds.includes(SEC_ANNUAL_POLICY))return unavailable("DCF_UNAVAILABLE");
  try{
    const e=await readSecAnnualStatements(r.mapping,{userAgent:input.userAgent,...(input.clock?{clock:input.clock}:{}),...(input.transport?{transport:input.transport}:{})});
    const elapsed=Date.parse(e.observedAt)-Date.parse(input.asOf);
    if(elapsed<0||elapsed>300000)return unavailable("DCF_UNAVAILABLE");
    const final=resolveSecIssuerForListing({candidate:input.candidate,registry:input.registry,asOf:e.observedAt,approvedRightsPolicyIds:input.approvedRegistryPolicyIds});
    if(final.status!=="AVAILABLE"||final.mapping.cik!==r.mapping.cik||final.mapping.issuerId!==r.mapping.issuerId||final.listingId!==r.listingId||final.instrumentId!==r.instrumentId)return unavailable("IDENTITY_UNRESOLVED");
    return {status:"AVAILABLE" as const,authority:"NONE" as const,identityEvidenceIds:final.evidenceIds,issuerCik:final.mapping.cik,evidence:e};
  }catch{return unavailable("DCF_UNAVAILABLE");}
}
