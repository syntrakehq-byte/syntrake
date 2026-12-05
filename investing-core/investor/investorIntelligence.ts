import {createHash} from "node:crypto";
import {z} from "zod";
import {currencyCode} from "../domain/money";
import {onboardingInputSchema,type PortfolioRepository,type ActorResolver,type Transaction,type AuthenticatedActor} from "../r2/onboardingPortfolio";
import {strategyDefinitions} from "../strategy/strategyEngine";

const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{15,127}$/);
const instant=z.iso.datetime({precision:3}),minor=z.string().regex(/^(?:0|[1-9][0-9]{0,37})$/);
const bps=z.number().int().min(0).max(10000);
const riskOrder=["LOW","MEDIUM","HIGH"] as const;
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
const noProfile=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
const strategyId=z.enum(["PASSIVE_INDEX","DCA","STRATEGIC_ALLOCATION","BUY_AND_HOLD","VALUE","QUALITY","MULTIFACTOR"]);
const draftSchema=z.object({
 profileRevisionId:id,baseCurrency:currencyCode,validUntil:instant,
 allowedStrategies:z.array(strategyId).min(1).max(strategyDefinitions.length),
 limits:z.object({maxDrawdownBps:bps,maxEquityBps:bps,maxSingleIssuerBps:bps,maxSingleFundBps:bps,
 minimumLiquidityMinor:minor,maxContributionMinor:minor}).strict(),
 restrictions:z.array(z.string().trim().min(1).max(160)).max(100)
}).strict();

/** Read only the currently applied owner-scoped R2 onboarding revision.
 * Reuse existing repository transaction and ownership boundary. No additional
 * identity, portfolio, or financial ledger. A declaration is not verified
 * suitability, risk capacity, cash reconciliation or an investment mandate. */
export function createInvestorIntelligenceService(repo:PortfolioRepository,resolveActor:ActorResolver,clock:()=>Date=()=>new Date()){
 async function actor(){
  const a=await resolveActor();
  if(!a.userId?.trim()||!a.sessionId?.trim())throw Error("UNAUTHENTICATED");
  return a;
 }
 async function current(tx:Transaction,a:AuthenticatedActor,accountId:string,asOf:string){
  const account=await tx.resolveOwnedAccount(accountId);
  if(!account||account.id!==accountId||account.ownerUserId!==a.userId)throw Error("ACCOUNT_NOT_OWNED");
  const p=await tx.getPortfolio(accountId,a.userId);
  if(!p||p.accountId!==accountId||p.ownerUserId!==a.userId||!p.currentRevisionId)return noProfile("NO_CURRENT_PROFILE");
  const revision=await tx.getRevision(accountId,a.userId,p.currentRevisionId);
  if(!revision||revision.accountId!==accountId||revision.actorUserId!==a.userId||revision.revisionId!==p.currentRevisionId||
    revision.provenance!=="USER_DECLARED"||revision.lifecycle.status!=="APPLIED"||
    !p.revisionIds.includes(revision.revisionId)||!Number.isSafeInteger(p.version)||p.version<1)
    return noProfile("CURRENT_REVISION_INVALID");
  const created=Date.parse(revision.createdAt),changed=Date.parse(revision.lifecycle.changedAt),cutoff=Date.parse(asOf);
  if(!Number.isFinite(created)||!Number.isFinite(changed)||created>changed||changed>cutoff)return noProfile("CURRENT_REVISION_TIME_INVALID");
  const parsed=onboardingInputSchema.safeParse(revision.input);
  if(!parsed.success)return noProfile("PROFILE_SCHEMA_INVALID");
  const d=parsed.data;
  if(new Set(d.objectives.map(g=>g.id)).size!==d.objectives.length||
    new Set(d.plannedContributions.map(g=>g.id)).size!==d.plannedContributions.length)
    return noProfile("DUPLICATE_PROFILE_ITEMS");
  const risk=d.riskTolerance==="UNSPECIFIED"||d.riskCapacity==="UNSPECIFIED"?null:
   riskOrder[Math.min(riskOrder.indexOf(d.riskTolerance),riskOrder.indexOf(d.riskCapacity))];
  const missing:string[]=[];
  if(!risk)missing.push("RISK_DECLARATION_INCOMPLETE");
  if(d.horizon==="OPEN")missing.push("HORIZON_UNSPECIFIED");
  if(d.liquidity.minimumMinor===null||d.liquidity.needsWithinDays===null)missing.push("LIQUIDITY_DECLARATION_INCOMPLETE");
  if(d.objectives.some(g=>g.targetMinor===null||g.targetDate===null))missing.push("GOAL_PARAMETERS_INCOMPLETE");
  if(d.objectives.some(g=>g.targetDate!==null&&g.targetDate<=asOf.slice(0,10)))missing.push("GOAL_DATE_REVIEW_REQUIRED");
  if(d.plannedContributions.some(g=>g.dueDate<asOf.slice(0,10)))missing.push("PAST_CONTRIBUTION_REVIEW_REQUIRED");
  // A stored bank/broker observation is not live buying power; never export
  // an amount as reconciled capital, or infer it from user declarations.
  const profile={status:"USER_DECLARED_PROFILE" as const,authority:"NONE" as const,accountId,portfolioId:p.portfolioId,
    profileRevisionId:revision.revisionId,portfolioVersion:p.version,asOf,declaredAt:revision.createdAt,
    objectives:d.objectives,horizon:d.horizon,riskTolerance:d.riskTolerance,riskCapacity:d.riskCapacity,
    declaredConservativeRiskCategory:risk,liquidity:d.liquidity,restrictions:d.restrictions,
    plannedContributions:d.plannedContributions,declaredCapital:d.declaredCapital,
    capitalVerification:revision.capital.verification,reconciledAvailableCashMinor:null,
    verifiedSuitability:null,mandate:null,executionAuthorization:null,missing};
  return {...profile,revisionId:hash(profile)};
 }
 return {
  async readCurrentProfile(accountId:string){
   z.uuid().parse(accountId);const a=await actor(),asOf=instant.parse(clock().toISOString());
   return repo.transaction(tx=>current(tx,a,accountId,asOf));
  },
  async assessMandateDraft(accountId:string,raw:unknown){
   z.uuid().parse(accountId);const a=await actor(),asOf=instant.parse(clock().toISOString());
   const parsed=draftSchema.safeParse(raw);
   if(!parsed.success)return noProfile("MANDATE_DRAFT_INVALID");
   const draft=parsed.data;
   return repo.transaction(async tx=>{
    const profile=await current(tx,a,accountId,asOf);
    if(profile.status!=="USER_DECLARED_PROFILE")return profile;
    if(draft.profileRevisionId!==profile.profileRevisionId)return noProfile("STALE_PROFILE_REVISION");
    if(draft.validUntil<=asOf||Date.parse(draft.validUntil)-Date.parse(asOf)>366*86400000||
     new Set(draft.allowedStrategies).size!==draft.allowedStrategies.length||
     new Set(draft.restrictions).size!==draft.restrictions.length)return noProfile("MANDATE_DRAFT_SCOPE_INVALID");
    if(profile.liquidity.currency!==draft.baseCurrency||
     (profile.declaredCapital&&profile.declaredCapital.currency!==draft.baseCurrency)||
     profile.objectives.some(g=>g.currency!==draft.baseCurrency)||
     profile.plannedContributions.some(g=>g.currency!==draft.baseCurrency))return noProfile("CURRENCY_REVIEW_REQUIRED");
    if(profile.restrictions.some(r=>!draft.restrictions.includes(r)))return noProfile("DECLARED_RESTRICTION_REMOVED");
    if(profile.liquidity.minimumMinor!==null&&BigInt(draft.limits.minimumLiquidityMinor)<BigInt(profile.liquidity.minimumMinor))
     return noProfile("DECLARED_LIQUIDITY_FLOOR_BREACH");
    const blockers=[...profile.missing,"INDEPENDENT_SUITABILITY_REVIEW_REQUIRED","RECONCILED_CAPITAL_REQUIRED",
     "QUANTITATIVE_RISK_LIMIT_REVIEW_REQUIRED","AUTHENTICATED_MANDATE_APPROVAL_REQUIRED",
     "DURABLE_MANDATE_LIFECYCLE_REQUIRED","BROKER_AND_EXECUTION_PERMISSIONS_REQUIRED"];
    const normalized={...draft,allowedStrategies:[...draft.allowedStrategies].sort(),restrictions:[...draft.restrictions].sort()};
    return {status:"REVIEW_REQUIRED" as const,authority:"NONE" as const,accountId,asOf,profileRevisionId:profile.profileRevisionId,
     draft:normalized,draftRevisionId:hash([accountId,profile.profileRevisionId,normalized]),blockers,
     activeMandate:null,approvedRiskLimits:null,selectedStrategy:null,executionAuthorization:null};
   });
  }
 };
}
