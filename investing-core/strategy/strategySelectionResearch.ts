import {createHash} from "node:crypto";
import {z} from "zod";
import {strategyDefinitions} from "./strategyEngine";
const id=z.string().min(1).max(128),time=z.iso.datetime({precision:3});
const month=z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/);
const strategy=z.string().refine(s=>strategyDefinitions.some(x=>x.id===s));
const policySchema=z.object({scope:z.literal("RESEARCH_STRATEGY_SELECTION_V1"),policyRevisionId:id,reviewEvidenceId:id,
 currency:z.string().regex(/^[A-Z]{3}$/),benchmarkId:id,universeRevisionId:id,cashFlowPolicyId:id,costModelRevisionId:id,
 baselineStrategy:strategy,selectionStart:month,selectionEnd:month,confirmationStart:month,confirmationEnd:month,
 minimumRelativeExcessBps:z.number().int().min(1).max(5000),maximumDrawdownBps:z.number().int().min(1).max(10000),
 maximumMonthlyTurnoverBps:z.number().int().min(1).max(100000)}).strict();
const runSchema=z.object({scope:z.literal("REVIEWED_MONTHLY_NET_RETURN_RESEARCH"),strategy,modelRevisionId:id,runRevisionId:id,
 independentCoverageReviewId:id,pointInTimeInputReviewId:id,trainedThrough:month,frozenAt:time,observedAt:time,
 currency:z.string().regex(/^[A-Z]{3}$/),benchmarkId:id,universeRevisionId:id,cashFlowPolicyId:id,costModelRevisionId:id,
 periods:z.array(z.object({month,netReturnPpm:z.number().int().min(-999999).max(5000000),turnoverBps:z.number().int().min(0).max(100000),evidenceRevisionId:id}).strict()).min(12).max(120)}).strict();
type Policy=z.infer<typeof policySchema>;type Run=z.infer<typeof runSchema>;
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
const next=(m:string)=>{const [y,n]=m.split("-").map(Number);return n===12?String(y+1).padStart(4,"0")+"-01":String(y).padStart(4,"0")+"-"+String(n+1).padStart(2,"0");};
const months=(a:string,b:string)=>{const r:string[]=[];for(let m=a;m<=b&&r.length<=120;m=next(m))r.push(m);return r;};
const fail=(reason:string)=>({status:"ABSTAIN" as const,authority:"NONE" as const,reason,selectedStrategy:null,researchCandidate:null,orders:null});
const validPolicy=(p:Policy)=>p.selectionStart<=p.selectionEnd&&p.selectionEnd<p.confirmationStart&&p.confirmationStart<=p.confirmationEnd&&
 [months(p.selectionStart,p.selectionEnd),months(p.confirmationStart,p.confirmationEnd)].every(x=>x.length>=12&&x.length<=120);
function accept(raw:unknown,p:Policy,window:readonly string[],asOf:string){
 const x=runSchema.safeParse(raw);if(!x.success)return null;const r=x.data;
 if(r.currency!==p.currency||r.benchmarkId!==p.benchmarkId||r.universeRevisionId!==p.universeRevisionId||
 r.cashFlowPolicyId!==p.cashFlowPolicyId||r.costModelRevisionId!==p.costModelRevisionId||
 r.trainedThrough>=p.selectionStart||r.frozenAt>=p.selectionStart+"-01T00:00:00.000Z"||
 next(r.trainedThrough)+"-01T00:00:00.000Z">r.frozenAt||r.observedAt>asOf||r.observedAt<next(window.at(-1)!)+"-01T00:00:00.000Z"||
 r.periods.length!==window.length||r.periods.some((x,i)=>x.month!==window[i])||
 new Set(r.periods.map(x=>x.evidenceRevisionId)).size!==r.periods.length)return null;
 return r;
}
const ppm=1000000n;
const ceil=(n:bigint,d:bigint)=>(n+d-1n)/d;
function metrics(r:Run){
 let numerator=1n,denominator=1n,peakN=1n,peakD=1n,drawdown=0n;
 for(const p of r.periods){
  numerator*=ppm+BigInt(p.netReturnPpm);denominator*=ppm;
  if(numerator*peakD>=peakN*denominator){peakN=numerator;peakD=denominator;}
  else{
   const dd=ceil((peakN*denominator-numerator*peakD)*10000n,peakN*denominator);
   if(dd>drawdown)drawdown=dd;
  }
 }
 const scaled=numerator*1000000000000n/denominator;
 const wealth=(scaled/1000000000000n).toString()+"."+(scaled%1000000000000n).toString().padStart(12,"0");
 return {strategy:r.strategy,modelRevisionId:r.modelRevisionId,runRevisionId:r.runRevisionId,wealth,wealthNumerator:numerator,maximumDrawdownBps:Number(drawdown),maximumMonthlyTurnoverBps:Math.max(...r.periods.map(x=>x.turnoverBps))};
}
const eligible=(m:ReturnType<typeof metrics>,p:Policy)=>m.maximumDrawdownBps<=p.maximumDrawdownBps&&m.maximumMonthlyTurnoverBps<=p.maximumMonthlyTurnoverBps;
// All runs in one window have exactly the same denominator. Floor signed
// relative excess in basis points, conservatively toward negative infinity.
const excess=(a:bigint,b:bigint)=>{const n=(a-b)*10000n;return n>=0n?n/b:-ceil(-n,b);};
const publicMetrics=({wealthNumerator:_,...m}:ReturnType<typeof metrics>)=>m;
const version=(r:Run)=>({strategy:r.strategy,modelRevisionId:r.modelRevisionId,trainedThrough:r.trainedThrough,frozenAt:r.frozenAt});
/** Conditional research selection on a separate validation window, with a
 * later untouched confirmation window. Net return input is after the reviewed
 * common transaction/fund/fee model, before personal tax. This is not a
 * backtester: trusted upstream review must prove causal data, complete
 * monthly cash-flow-adjusted returns, costs, model freeze and no holdout peeking.
 * No suspended strategy is activated and no real portfolio choice is made. */
export function selectStrategyForConfirmation(input:{policy:unknown;validationRuns:readonly unknown[];asOf:string}){
 const s=policySchema.safeParse(input.policy);if(!s.success||!time.safeParse(input.asOf).success||!validPolicy(s.data))return fail("RESEARCH_POLICY_INVALID");
 const p=s.data,w=months(p.selectionStart,p.selectionEnd);
 if(input.asOf<next(p.selectionEnd)+"-01T00:00:00.000Z"||input.asOf>=p.confirmationStart+"-01T00:00:00.000Z")return fail("SELECTION_CUTOFF_OUTSIDE_EMBARGO");
 if(input.validationRuns.length<2||input.validationRuns.length>strategyDefinitions.length)return fail("STRATEGY_COHORT_INVALID");
 const runs=input.validationRuns.map(x=>accept(x,p,w,input.asOf));
 if(runs.some(r=>r===null))return fail("VALIDATION_EVIDENCE_INVALID");
 const valid=runs.filter((r):r is Run=>r!==null);
 if(new Set(valid.map(r=>r.strategy)).size!==valid.length||new Set(valid.map(r=>r.runRevisionId)).size!==valid.length)return fail("DUPLICATE_RUN_OR_STRATEGY");
 const all=valid.map(metrics);
 const baseline=all.find(m=>m.strategy===p.baselineStrategy);
 if(!baseline)return fail("BASELINE_REQUIRED");
 const alternatives=all.filter(m=>m.strategy!==p.baselineStrategy&&eligible(m,p)&&excess(m.wealthNumerator,baseline.wealthNumerator)>=BigInt(p.minimumRelativeExcessBps))
  .sort((a,b)=>a.wealthNumerator>b.wealthNumerator?-1:a.wealthNumerator<b.wealthNumerator?1:a.maximumDrawdownBps-b.maximumDrawdownBps||a.strategy.localeCompare(b.strategy));
 const chosen=alternatives[0]??(eligible(baseline,p)?baseline:null);
 if(!chosen)return fail("NO_ELIGIBLE_RESEARCH_STRATEGY");
 const result={status:"AWAITING_CONFIRMATION" as const,authority:"NONE" as const,asOf:input.asOf,policyRevisionId:p.policyRevisionId,
 policyDigest:hash(p),validationEvidenceDigest:hash([...valid].sort((a,b)=>a.strategy.localeCompare(b.strategy))),
 validationStart:p.selectionStart,validationEnd:p.selectionEnd,confirmationStart:p.confirmationStart,confirmationEnd:p.confirmationEnd,
 baseline:version(valid.find(r=>r.strategy===baseline.strategy)!),researchCandidate:version(valid.find(r=>r.strategy===chosen.strategy)!),
 metrics:all.sort((a,b)=>a.strategy.localeCompare(b.strategy)).map(m=>({...publicMetrics(m),relativeExcessBps:excess(m.wealthNumerator,baseline.wealthNumerator).toString()})),
 selectedStrategy:null,orders:null,limitations:["VALIDATION_SELECTION_NOT_FINAL_TEST","REVIEWED_INPUTS_NOT_AUTHENTICATED_BY_THIS_CALCULATOR"]};
 return {...result,revisionId:hash(result)};
}
/** Recalculate the locked validation selection at its own cutoff, then evaluate
 * only the chosen strategy and baseline on the subsequent confirmation window.
 * Failure abstains: never choose the runner-up by inspecting confirmation. */
export function confirmStrategySelection(input:{selection:Parameters<typeof selectStrategyForConfirmation>[0];proposedSelection:unknown;confirmationRuns:readonly unknown[];asOf:string}){
 const selected=selectStrategyForConfirmation(input.selection);
 if(selected.status!=="AWAITING_CONFIRMATION"||!time.safeParse(input.asOf).success||input.asOf<input.selection.asOf)return fail("SELECTION_UNAVAILABLE");
 try{if(hash(input.proposedSelection)!==hash(selected))return fail("SELECTION_MISMATCH");}catch{return fail("SELECTION_INVALID");}
 const p=policySchema.parse(input.selection.policy);
 // Selection cutoff lies after the validation close and strictly before
 // confirmation, leaving an explicit embargo for sealing the decision.
 // Caller must independently authenticate the persisted selection receipt.
 if(input.selection.asOf>=selected.confirmationStart+"-01T00:00:00.000Z")return fail("SELECTION_NOT_SEALED_BEFORE_CONFIRMATION");
 const w=months(selected.confirmationStart,selected.confirmationEnd);
 const expected=selected.baseline.strategy===selected.researchCandidate.strategy?[selected.baseline]:[selected.baseline,selected.researchCandidate];
 if(input.confirmationRuns.length!==expected.length)return fail("CONFIRMATION_COHORT_MISMATCH");
 const runs=input.confirmationRuns.map(x=>accept(x,p,w,input.asOf));
 if(runs.some(x=>x===null))return fail("CONFIRMATION_EVIDENCE_INVALID");
 const valid=runs.filter((r):r is Run=>r!==null);
 if(new Set(valid.map(r=>r.strategy)).size!==valid.length||new Set(valid.map(r=>r.runRevisionId)).size!==valid.length||expected.some(e=>!valid.some(r=>hash(version(r))===hash(e))))return fail("FROZEN_MODEL_MISMATCH");
 const selectionRuns=input.selection.validationRuns.map(x=>runSchema.parse(x));
 const usedRuns=new Set(selectionRuns.map(r=>r.runRevisionId));
 const usedEvidence=new Set(selectionRuns.flatMap(r=>r.periods.map(p=>p.evidenceRevisionId)));
 if(valid.some(r=>usedRuns.has(r.runRevisionId)||r.periods.some(p=>usedEvidence.has(p.evidenceRevisionId))))return fail("CONFIRMATION_EVIDENCE_REUSED");
 const all=valid.map(metrics);
 const baseline=all.find(m=>m.strategy===selected.baseline.strategy)!,candidate=all.find(m=>m.strategy===selected.researchCandidate.strategy)!;
 const relativeExcessBps=excess(candidate.wealthNumerator,baseline.wealthNumerator);
 const passed=eligible(candidate,p)&&(candidate.strategy===baseline.strategy||relativeExcessBps>=BigInt(p.minimumRelativeExcessBps));
 const result={status:passed?"CONFIRMED_RESEARCH_CANDIDATE" as const:"ABSTAIN" as const,authority:"NONE" as const,
 reason:passed?null:"CONFIRMATION_DID_NOT_MEET_POLICY",asOf:input.asOf,selectionRevisionId:selected.revisionId,
 confirmationEvidenceDigest:hash([...valid].sort((a,b)=>a.strategy.localeCompare(b.strategy))),baseline:publicMetrics(baseline),candidate:publicMetrics(candidate),
 relativeExcessBps:relativeExcessBps.toString(),researchCandidate:passed?selected.researchCandidate:null,selectedStrategy:null,orders:null,
 limitations:["MONTH_END_DRAWDOWN_NOT_INTRAMONTH_MAXIMUM","SINGLE_HISTORICAL_CONFIRMATION_NOT_PROOF_OF_FUTURE_PERFORMANCE","NO_MULTIPLE_TESTING_OR_REGIME_VALIDATION","NO_AUTHENTICATED_MANDATE_OR_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:hash(result)};
}
