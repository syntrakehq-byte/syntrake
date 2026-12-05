import {createHash} from "node:crypto";
import {z} from "zod";
import {currencyCode} from "../domain/money";
import {createInvestorIntelligenceService} from "./investorIntelligence";

type Profile=Extract<Awaited<ReturnType<ReturnType<typeof createInvestorIntelligenceService>["readCurrentProfile"]>>,{status:"USER_DECLARED_PROFILE"}>;
const minor=z.string().regex(/^(?:0|[1-9][0-9]{0,37})$/);
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{15,127}$/);
const instant=z.iso.datetime({precision:3});
const requestSchema=z.object({
 profileRevisionId:id,goalId:id,currency:currencyCode,
 initialAllocatedMinor:minor,contributionIds:z.array(id).max(500),
 targetBasis:z.enum(["NOMINAL_AT_TARGET","TODAYS_PURCHASING_POWER"]),
 assumptions:z.object({method:z.literal("EXPLICIT_HYPOTHETICAL_CONSTANT_RATES"),
  inflationBps:z.number().int().min(-500).max(3000),
  scenarios:z.array(z.object({name:z.enum(["CONSERVATIVE","CENTRAL","OPTIMISTIC"]),
   annualNetNominalReturnBps:z.number().int().min(-5000).max(3000)}).strict()).length(3)}).strict()
}).strict();
const SCALE=1000000000000n,MAX=10n**38n-1n;
const DAY=86400000;
const dayMs=(s:string)=>Date.parse(s+"T00:00:00.000Z");
const round=(n:bigint,d:bigint)=>(2n*n+d)/(2n*d);
const ceil=(n:bigint,d:bigint)=>(n+d-1n)/d;
function factor(bps:number,days:number){
 // Effective annual rate, ACT/365. Floating-point only for the dimensionless
 // discount factor, then quantized to 12 decimal places. Money stays bigint.
 const f=Math.pow(1+bps/10000,days/365);
 if(!Number.isFinite(f)||f<=0||f*SCALE_AS_NUMBER>Number.MAX_SAFE_INTEGER)throw Error("GOAL_FACTOR_RANGE");
 return BigInt(Math.round(f*SCALE_AS_NUMBER));
}
const SCALE_AS_NUMBER=1e12;
function grow(amount:bigint,bps:number,days:number){
 const result=round(amount*factor(bps,days),SCALE);
 if(result>MAX)throw Error("GOAL_AMOUNT_RANGE");
 return result;
}
function monthDates(start:string,end:string){
 const d=new Date(dayMs(start)),day=d.getUTCDate(),dates:string[]=[];
 for(let i=1;i<=720;i++){
  const first=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+i,1));
  const last=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  first.setUTCDate(Math.min(day,last));
  const date=first.toISOString().slice(0,10);
  if(date>end)break;
  dates.push(date);
 }
 return dates;
}
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,scenarios:null});
/** Conditional single-goal projection from the current user-declared profile.
 * Not investable capital, a probability, a suitability decision or a joint
 * allocation across goals. All rate assumptions are explicitly hypothetical.
 * Growth starts at the valuation date; future contributions earn only after
 * their due date. No implicit contribution repetition or cross-currency netting. */
export function projectDeclaredGoal(profile:Profile,raw:unknown){
 const parsed=requestSchema.safeParse(raw);if(!parsed.success)return unavailable("GOAL_REQUEST_INVALID");
 const r=parsed.data;
 if(profile.status!=="USER_DECLARED_PROFILE"||!instant.safeParse(profile.asOf).success||r.profileRevisionId!==profile.profileRevisionId)
  return unavailable("STALE_OR_INVALID_PROFILE");
 const goal=profile.objectives.find(g=>g.id===r.goalId);
 if(!goal||goal.targetMinor===null||goal.targetDate===null||BigInt(goal.targetMinor)<=0n)return unavailable("GOAL_PARAMETERS_MISSING");
 const start=profile.asOf.slice(0,10),end=goal.targetDate,days=(dayMs(end)-dayMs(start))/DAY;
 if(days<=0||days>21915)return unavailable("GOAL_HORIZON_UNSUPPORTED");
 if(goal.currency!==r.currency||profile.liquidity.currency!==r.currency||
 (profile.declaredCapital!==null&&profile.declaredCapital.currency!==r.currency))return unavailable("CURRENCY_REVIEW_REQUIRED");
 if(profile.liquidity.minimumMinor===null)return unavailable("LIQUIDITY_FLOOR_UNAVAILABLE");
 const initial=BigInt(r.initialAllocatedMinor),reserve=BigInt(profile.liquidity.minimumMinor);
 if(initial>0n&&(!profile.declaredCapital||initial+reserve>BigInt(profile.declaredCapital.amountMinor)))return unavailable("DECLARED_CAPITAL_OR_LIQUIDITY_BREACH");
 if(new Set(r.contributionIds).size!==r.contributionIds.length)return unavailable("DUPLICATE_CONTRIBUTION");
 const contributions:Profile["plannedContributions"][number][]=[];
 for(const cid of r.contributionIds){
  const c=profile.plannedContributions.find(c=>c.id===cid);
  if(!c||c.currency!==r.currency||c.dueDate<start||c.dueDate>end)return unavailable("CONTRIBUTION_INVALID_OR_OUTSIDE_GOAL");
  contributions.push(c);
 }
 contributions.sort((a,b)=>a.dueDate.localeCompare(b.dueDate)||a.id.localeCompare(b.id));
 const ordered=["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map(name=>r.assumptions.scenarios.find(s=>s.name===name));
 if(ordered.some(s=>!s))return unavailable("SCENARIOS_INCOMPLETE");
 const rates=ordered.map(s=>s!.annualNetNominalReturnBps);
 if(rates[0]>rates[1]||rates[1]>rates[2])return unavailable("SCENARIOS_UNORDERED");
 try{
 const inflationFactor=factor(r.assumptions.inflationBps,days),target=BigInt(goal.targetMinor);
 const nominalTarget=r.targetBasis==="NOMINAL_AT_TARGET"?target:ceil(target*inflationFactor,SCALE);
 if(nominalTarget>MAX)return unavailable("GOAL_AMOUNT_RANGE");
 const extraDates=monthDates(start,end);
 const scenarios=ordered.map(s=>{
  const rate=s!.annualNetNominalReturnBps;
  const opening=grow(initial,rate,days);
  const planned=contributions.reduce((sum,c)=>sum+grow(BigInt(c.amountMinor),rate,(dayMs(end)-dayMs(c.dueDate))/DAY),0n);
  const projected=opening+planned;
  if(projected>MAX)throw Error("GOAL_AMOUNT_RANGE");
  const gap=nominalTarget>projected?nominalTarget-projected:0n;
  // Find minimum equal monthly additional contribution using the identical
  // per-flow rounding convention. No approximation that understates the gap.
  const factors=extraDates.map(date=>factor(rate,(dayMs(end)-dayMs(date))/DAY));
  let required:bigint|null=gap===0n?0n:null;
  if(gap>0n&&factors.length){
   const sum=factors.reduce((a,b)=>a+b,0n);
   const total=(a:bigint)=>factors.reduce((n,f)=>n+round(a*f,SCALE),0n);
   let lo=0n,hi=ceil((gap+BigInt(factors.length))*SCALE,sum);
   if(hi>MAX)throw Error("GOAL_AMOUNT_RANGE");
   if(total(hi)<gap)throw Error("GOAL_SOLVER_BOUND");
   while(lo<hi){const mid=(lo+hi)/2n;if(total(mid)>=gap)hi=mid;else lo=mid+1n;}
   required=lo;
  }
  return {name:s!.name,annualNetNominalReturnBps:rate,projectedNominalMinor:projected.toString(),
   projectedPurchasingPowerMinor:round(projected*SCALE,inflationFactor).toString(),
   nominalShortfallMinor:gap.toString(),additionalMonthlyMinor:required?.toString()??null,
   targetMetInScenario:gap===0n,probability:null};
 });
 const result={status:"CONDITIONAL_GOAL_PROJECTION" as const,authority:"NONE" as const,accountId:profile.accountId,
  profileRevisionId:profile.profileRevisionId,goalId:goal.id,asOf:profile.asOf,currency:r.currency,targetDate:end,
  targetBasis:r.targetBasis,targetMinor:goal.targetMinor,nominalTargetMinor:nominalTarget.toString(),
  initialAllocatedMinor:r.initialAllocatedMinor,plannedContributionsMinor:contributions.reduce((sum,c)=>sum+BigInt(c.amountMinor),0n).toString(),
  contributionIds:contributions.map(c=>c.id),additionalMonthlyPaymentDates:extraDates,
  assumptions:{method:r.assumptions.method,inflationBps:r.assumptions.inflationBps,dayCount:"ACT_365_FIXED",factorPrecision:12},
  scenarios,probabilityOfSuccess:null,selectedStrategy:null,reconciledCapital:null,executionAuthorization:null,
  limitations:["USER_DECLARED_CAPITAL_AND_CASHFLOWS","EXPLICIT_HYPOTHETICAL_NET_NOMINAL_RATES","NO_RETURN_DISTRIBUTION_OR_SEQUENCE_MODEL",
   "SINGLE_GOAL_NOT_JOINT_ALLOCATION","NO_AUTOMATIC_WITHDRAWALS_OR_TAX_MODEL","NO_SUITABILITY_OR_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(result)).digest("hex")};
 }catch{return unavailable("GOAL_NUMERIC_RANGE");}
}
/** Current owner-scoped profile read; no browser-supplied profile or financial state. */
export function createGoalPlanningService(investor:ReturnType<typeof createInvestorIntelligenceService>){
 return {async project(accountId:string,request:unknown){
  const profile=await investor.readCurrentProfile(accountId);
  if(profile.status!=="USER_DECLARED_PROFILE")return unavailable(profile.reason);
  return projectDeclaredGoal(profile,request);
 }};
}
