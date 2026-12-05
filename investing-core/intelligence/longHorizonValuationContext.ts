import {createHash} from "node:crypto";
import {z} from "zod";
import {describeUsMacro} from "./usMacroIntelligence";
import {SPF_POLICY,spfSurveyYear} from "../../market-data-core/spfLongHorizon";
const time=z.iso.datetime({precision:3}),bps=z.number().int().min(-1000).max(3000);
const survey=z.object({scope:z.literal("US_Q1_TEN_YEAR_SURVEY_MEDIANS"),authority:z.literal("NONE"),
 year:z.number().int().min(1992).max(2100),horizonEndYear:z.number().int(),releaseDate:z.iso.date(),observedAt:time,sourceUri:z.string(),
 sourceHash:z.string().regex(/^[a-f0-9]{64}$/),policyId:z.literal(SPF_POLICY),realGdpBps:bps,cpiBps:bps,pceBps:bps,stockReturnBps:bps,treasuryYieldBps:bps,billReturnBps:bps,
 revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/)}).strict();
const hash=(x:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(x)).digest("hex");
/** Market-wide anchors, not firm-level assumptions. A difference of survey
 * medians is not the median of respondent risk premia, and bond yield is not
 * a realized or expected total bond return. Do not feed into CAPM automatically. */
export function describeLongHorizonValuationContext(raw:unknown,macro:readonly unknown[],asOf:string,rights:readonly string[]){
 const unavailable={status:"UNAVAILABLE" as const,authority:"NONE" as const,waccBps:null,equityRiskPremiumBps:null,terminalGrowthBps:null,companyGrowthBps:null};
 if(!time.safeParse(asOf).success||!rights.includes(SPF_POLICY))return unavailable;
 const p=survey.safeParse(raw);if(!p.success)return unavailable;
 const {revisionId,...v}=p.data;
 if(hash(v)!==revisionId||v.year!==spfSurveyYear(asOf)||v.horizonEndYear!==v.year+9||v.sourceUri!=="https://www.philadelphiafed.org/surveys-and-data/real-time-data-research/spf-q1-"+v.year||
 v.releaseDate.slice(0,4)!==String(v.year)||v.releaseDate>v.observedAt.slice(0,10)||v.observedAt>asOf||Date.parse(asOf)-Date.parse(v.observedAt)>300000||
 Date.parse(asOf.slice(0,10))-Date.parse(v.releaseDate)>450*86400000)return unavailable;
 const treasury=describeUsMacro(macro,asOf,rights).treasury10Year;
 const result={status:"PARTIAL" as const,authority:"NONE" as const,asOf,survey:p.data,currentTreasuryParYield:treasury,
  realGrowthPlusCpiIllustrativeBps:Math.round(((10000+v.realGdpBps)*(10000+v.cpiBps)-100000000)/10000),
  surveyStockMinusBillBps:v.stockReturnBps-v.billReturnBps,
  surveyStockMinusTreasuryYieldBps:v.stockReturnBps-v.treasuryYieldBps,
  waccBps:null,equityRiskPremiumBps:null,terminalGrowthBps:null,companyGrowthBps:null,
  limitations:["Q1_SURVEY_MEDIANS_NOT_FED_POLICY_FORECAST","CPI_NOT_GDP_DEFLATOR","COMPOUNDING_MEDIANS_NOT_MEDIAN_NOMINAL_GDP","DIFFERENCE_OF_MEDIANS_NOT_CAPM_ERP","TREASURY_YIELD_NOT_BOND_TOTAL_RETURN","NO_COMPANY_GROWTH_OR_WACC_CALIBRATION"]};
 return {...result,revisionId:hash(result)};
}
