import {z} from "zod";
import {describeUsMacro} from "./usMacroIntelligence";
import {describeUsPolicyGdp} from "./usPolicyGdpIntelligence";
import {describeEuroAreaMacro} from "./euroAreaMacroIntelligence";

const policySchema=z.object({id:z.string().min(1).max(128),inflationReferenceBps:z.number().int().min(0).max(1000)}).strict();
type Growth={value:number;period:string;revisionId:string;unit:string;providerFlag:string|null};
type Inflation={basisPoints:number;period:string;revisionIds:readonly string[];providerFlag:string|null};
function signals(gdp:Growth|null,previous:Growth|null,inflation:Inflation|null,policy:z.infer<typeof policySchema>){
 const direction=gdp===null?null:gdp.value>0?"POSITIVE_GROWTH":gdp.value<0?"NEGATIVE_GROWTH":"ZERO_GROWTH";
 const trend=!gdp||!previous||gdp.unit!==previous.unit?null:
 gdp.value>previous.value?"ACCELERATING":gdp.value<previous.value?"DECELERATING":"UNCHANGED";
 const inflationPressure=inflation===null?null:inflation.basisPoints>policy.inflationReferenceBps?"ABOVE_REFERENCE":
 inflation.basisPoints<policy.inflationReferenceBps?"BELOW_REFERENCE":"AT_REFERENCE";
 // Not a recession dating methodology: merely consecutive negative quarters.
 const consecutiveContraction=gdp&&previous&&gdp.unit===previous.unit?gdp.value<0&&previous.value<0:null;
 const rebound=gdp&&previous&&gdp.unit===previous.unit?gdp.value>0&&previous.value<0:null;
 const contractionWithElevatedInflation=direction===null||inflationPressure===null?null:direction==="NEGATIVE_GROWTH"&&inflationPressure==="ABOVE_REFERENCE";
 return {status:direction&&inflationPressure&&trend?"AVAILABLE" as const:direction||inflationPressure?"PARTIAL" as const:"UNAVAILABLE" as const,
  growthDirection:direction,growthTrend:trend,inflationPressure,consecutiveNegativeQuarters:consecutiveContraction,
  positiveQuarterAfterNegative:rebound,contractionWithInflationAboveReference:contractionWithElevatedInflation,
  gdp,previousGdp:previous,inflation,policy,regimeLabel:null,regimeProbability:null};
}
/** Current revision descriptive research only. Revalidate every source through
 * existing consumers, never fill missing latest inflation or GDP from another
 * region. Reference threshold is explicit research policy, not a central-bank
 * target, a calibrated regime boundary, or monetary-policy stance. */
export function assessMacroConditions(input:{usMacro:readonly unknown[];usPolicyGdp:readonly unknown[];euroArea:readonly unknown[];
 asOf:string;approvedRightsPolicyIds:readonly string[];policy:unknown}){
 const policy=policySchema.parse(input.policy);
 const u=describeUsMacro(input.usMacro,input.asOf,input.approvedRightsPolicyIds);
 const f=describeUsPolicyGdp(input.usPolicyGdp,input.asOf,input.approvedRightsPolicyIds);
 const e=describeEuroAreaMacro(input.euroArea,input.asOf,input.approvedRightsPolicyIds);
 const usGrowth=(v:typeof f.realGdpGrowthAnnualized):Growth|null=>v?.series==="REAL_GDP_QOQ_ANNUALIZED"?
  {value:v.value,period:v.period,revisionId:v.revisionId,unit:v.unit,providerFlag:null}:null;
 const euGrowth=(v:typeof e.realGdpGrowthQoQ):Growth|null=>v?.series==="REAL_GDP_QOQ"?
  {value:v.value,period:v.period,revisionId:v.revisionId,unit:"PERCENT_QOQ",providerFlag:v.providerFlag}:null;
 const ui=u.inflationYoY?{basisPoints:Number(u.inflationYoY.basisPoints),period:u.inflationYoY.period,revisionIds:u.inflationYoY.revisions,providerFlag:null}:null;
 const ei=e.inflationYoY?{basisPoints:e.inflationYoY.value*100,period:e.inflationYoY.period,revisionIds:[e.inflationYoY.revisionId],providerFlag:e.inflationYoY.providerFlag}:null;
 return {scope:"MACRO_CONDITION_SIGNALS_V1" as const,authority:"NONE" as const,asOf:input.asOf,
  us:{...signals(usGrowth(f.realGdpGrowthAnnualized),usGrowth(f.previousRealGdpGrowthAnnualized),ui,policy),
   policyRate:f.policyRate,unemployment:u.unemployment,yieldCurve:u.yieldCurve10YMinus2Y},
  euroArea:{...signals(euGrowth(e.realGdpGrowthQoQ),euGrowth(e.previousRealGdpGrowthQoQ),ei,policy),policyRate:e.ecbDepositRate},
  globalRegime:null,waccBps:null,strategySelection:null,
  limitations:["CURRENT_REVISIONS_NOT_HISTORICAL_VINTAGES","REFERENCE_NOT_CALIBRATED","NO_RECESSION_OR_STAGFLATION_CERTIFICATION",
  "US_GDP_ANNUALIZED_EU_GDP_NOT_ANNUALIZED","NO_PROBABILISTIC_REGIME_MODEL","NO_PORTFOLIO_AUTHORITY"]};
}
