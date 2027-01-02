import {createHash} from "node:crypto";
import {z} from "zod";
import {createHistoricalMarketDataResult,validateEnvelope,type HistoricalMarketDataResult} from "./contracts";

const day=z.iso.date(),time=z.iso.datetime({precision:3}),id=z.string().min(1).max(128);
const decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,17})(?:[.][0-9]{1,12})?$/);
const ratio=z.string().regex(/^[1-9][0-9]{0,8}$/);
const action=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("SPLIT"),eventId:id,exDate:day,newShares:ratio,oldShares:ratio,sourceRevisionId:id}).strict(),
 z.object({kind:z.literal("CASH_DISTRIBUTION"),eventId:id,exDate:day,amountPerPreActionShare:decimal,sourceRevisionId:id}).strict()
]);
const coverageSchema=z.object({
 instrumentId:z.uuid(),listingId:z.uuid(),currency:z.string().regex(/^[A-Z]{3}$/),startDate:day,endDate:day,
 coverage:z.literal("REVIEWED_COMPLETE_SESSIONS_AND_CORPORATE_ACTIONS"),
 reviewEvidenceId:id,sessionCalendarRevisionId:id,
 sessions:z.array(day).min(2).max(1000),actions:z.array(action).max(1000),
 priceBasis:z.literal("UNADJUSTED_CLOSES_VERIFIED"),distributionBasis:z.literal("GROSS_CASH_PER_PRE_ACTION_SHARE"),
 unsupportedActions:z.literal(false)
}).strict();
type Coverage=z.infer<typeof coverageSchema>;
const context=z.object({asOf:time,observedAt:time,approvedRightsPolicyIds:z.array(id).min(1),coveragePolicyId:id,
 historyRights:z.object({policyId:id,display:z.literal(true),retentionUntil:time.nullable()}).strict()}).strict();
const SCALE=1000000000000n;
function atoms(s:string){const [w,f=""]=s.split(".");return BigInt(w)*SCALE+BigInt(f.padEnd(12,"0"));}
function fmt(n:bigint){const m=n<0n?-n:n;return (n<0n?"-":"")+(m/SCALE).toString()+"."+(m%SCALE).toString().padStart(12,"0");}
function round(n:bigint,d:bigint){const a=n<0n?-n:n;return ((2n*a+d)/(2n*d))*(n<0n?-1n:1n);}
const fail=(reason:"INVALID_CONTEXT"|"HISTORY_UNAVAILABLE"|"ACTION_COVERAGE_UNAVAILABLE"|"SESSION_MISMATCH"|"ACTION_CONFLICT"|"NUMERIC_RANGE")=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,points:null});
/** Gross local-currency total return, cash reinvested at ex-date close.
 * The trusted server must authenticate reviewed coverage and rights; a schema
 * alone cannot prove completeness. No inference of splits from price jumps.
 * Only reviewed splits and cash distributions are supported; no spin-offs,
 * rights issues, mergers, withholding, fees or executable trading assumptions.
 * Daily gross factors and index levels use 12 decimal-place fixed point. */
export function reconstructReviewedTotalReturn(input:{history:HistoricalMarketDataResult;coverageEvidence:unknown;context:unknown}){
 const parsed=context.safeParse(input.context);if(!parsed.success)return fail("INVALID_CONTEXT");
 const c=parsed.data;
 if(Date.parse(c.asOf)>Date.parse(c.observedAt)||!c.approvedRightsPolicyIds.includes(c.historyRights.policyId)||
 (c.historyRights.retentionUntil!==null&&Date.parse(c.historyRights.retentionUntil)<=Date.parse(c.observedAt)))return fail("INVALID_CONTEXT");
 let h:HistoricalMarketDataResult;
 try{h=createHistoricalMarketDataResult(input.history);}catch{return fail("HISTORY_UNAVAILABLE");}
 if(h.status!=="AVAILABLE"||h.rightsPolicyId!==c.historyRights.policyId||h.request.asOf!==c.asOf||
 h.request.endDate>=c.asOf.slice(0,10)||h.request.startDate>=h.request.endDate||
 (Date.parse(h.request.endDate)-Date.parse(h.request.startDate))/86400000>1460||
 h.points.length<2||h.points.length>1000||h.points.some(p=>!p.close||!decimal.safeParse(p.close).success||
 atoms(p.close)<=0n||p.qualityFlags.length!==0||!p.asKnownAt||Date.parse(p.asKnownAt)>Date.parse(c.asOf)))return fail("HISTORY_UNAVAILABLE");
 let e:ReturnType<typeof validateEnvelope<Coverage>>;
 try{e=validateEnvelope(input.coverageEvidence,(v):v is Coverage=>coverageSchema.safeParse(v).success);}catch{return fail("ACTION_COVERAGE_UNAVAILABLE");}
 if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length!==0||!e.rights.display||
 e.rights.policyId!==c.coveragePolicyId||!c.approvedRightsPolicyIds.includes(e.rights.policyId)||
 (e.rights.retentionUntil!==null&&Date.parse(e.rights.retentionUntil)<=Date.parse(c.observedAt))||
 [e.asKnownAt,e.firstSeenAt,e.ingestedAt,...(e.publishedAt?[e.publishedAt]:[])].some(t=>Date.parse(t)>Date.parse(c.asOf))||
 Date.parse(e.firstSeenAt)>Date.parse(e.asKnownAt)||
 (e.publishedAt!==undefined&&Date.parse(e.publishedAt)>Date.parse(e.asKnownAt)))return fail("ACTION_COVERAGE_UNAVAILABLE");
 const v=e.value,refs=new Set(e.sourceRefs.map(s=>s.originalSourceId));
 if(v.instrumentId!==h.instrumentId||v.listingId!==h.listingId||v.currency!==h.currency||
 v.startDate!==h.request.startDate||v.endDate!==h.request.endDate||!refs.has(v.reviewEvidenceId)||
 !refs.has(v.sessionCalendarRevisionId)||v.actions.some(a=>!refs.has(a.sourceRevisionId)))return fail("ACTION_COVERAGE_UNAVAILABLE");
 const bars=[...h.points].sort((a,b)=>a.marketDate.localeCompare(b.marketDate));
 if(v.sessions.length!==bars.length||v.sessions.some((s,i)=>s!==bars[i].marketDate)||
 bars[0].marketDate<v.startDate||bars[bars.length-1].marketDate>v.endDate)return fail("SESSION_MISMATCH");
 const dates=new Set(v.sessions),events=new Set<string>(),byDate=new Map<string,typeof v.actions>();
 for(const a of v.actions){
  if(events.has(a.eventId)||!dates.has(a.exDate)||a.exDate<=bars[0].marketDate)return fail("ACTION_CONFLICT");
  events.add(a.eventId);const same=byDate.get(a.exDate)??[];
  // Multiple same-type events require a separately reviewed normalized event.
  if(same.some(b=>b.kind===a.kind))return fail("ACTION_CONFLICT");
  same.push(a);byDate.set(a.exDate,same);
 }
 let index=100n*SCALE;
 const points=[{marketDate:bars[0].marketDate,grossFactor:null as string|null,totalReturnIndex:fmt(index),eventIds:[] as string[],priceRevisionId:bars[0].revisionId!}];
 for(let i=1;i<bars.length;i++){
  const bar=bars[i],actions=byDate.get(bar.marketDate)??[],split=actions.find(a=>a.kind==="SPLIT"),cash=actions.find(a=>a.kind==="CASH_DISTRIBUTION");
  const numerator=split&&split.kind==="SPLIT"?BigInt(split.newShares):1n,denominator=split&&split.kind==="SPLIT"?BigInt(split.oldShares):1n;
  const distribution=cash&&cash.kind==="CASH_DISTRIBUTION"?atoms(cash.amountPerPreActionShare):0n;
  // Value of post-split shares plus gross distribution per pre-action share.
  const grossNumerator=atoms(bar.close!)*numerator+distribution*denominator;
  const grossDenominator=atoms(bars[i-1].close!)*denominator;
  const factor=round(grossNumerator*SCALE,grossDenominator);
  index=round(index*grossNumerator,grossDenominator);
  if(factor<=0n||index<=0n||index.toString().length>60)return fail("NUMERIC_RANGE");
  points.push({marketDate:bar.marketDate,grossFactor:fmt(factor),totalReturnIndex:fmt(index),eventIds:actions.map(a=>a.eventId),priceRevisionId:bar.revisionId!});
 }
 return {status:"AVAILABLE" as const,authority:"NONE" as const,method:"GROSS_LOCAL_EX_DATE_REINVESTED_CLOSE_V1" as const,
 instrumentId:h.instrumentId,listingId:h.listingId,currency:h.currency,asOf:c.asOf,coverageRevisionId:e.revisionId,
 totalReturn:fmt(round(index,100n)-SCALE),points,
 revisionId:"sha256:"+createHash("sha256").update(JSON.stringify([h.request,h.providerId,h.rightsPolicyId,e.revisionId,points])).digest("hex"),
 limitations:["REVIEWED_COVERAGE_REQUIRED","GROSS_BEFORE_TAX_AND_FEES","EX_DATE_CLOSE_REINVESTMENT_ASSUMPTION","NO_UNSUPPORTED_ACTIONS","NO_CAPM_OR_PORTFOLIO_AUTHORITY"]};
}
