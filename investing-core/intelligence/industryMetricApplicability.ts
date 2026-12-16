import {z} from "zod";
const time=z.iso.datetime({precision:3});
/** Conservative metric applicability gate, not a sector valuation or peer rank.
 * SEC SIC 6000–6799 covers finance, insurance and real estate broadly;
 * the classification is current-only and cannot establish historical peers.
 * No general-purpose FCFF model is approved by this gate. */
export function assessIndustryMetricApplicability(raw:unknown,context:{cik:string;asOf:string}){
 const parsed=z.object({scope:z.literal("SEC_CURRENT_ISSUER_CLASSIFICATION"),authority:z.literal("NONE"),cik:z.string().regex(/^[0-9]{10}$/),
 observedAt:time,sic:z.string().regex(/^[0-9]{4}$/).nullable(),description:z.string().min(1).max(256).nullable(),
 revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/),sourceUri:z.string(),status:z.enum(["REPORTED","UNAVAILABLE"])}).strict().safeParse(raw);
 const blocked=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,industry:null,peerRanking:null,dcfApplicability:"REVIEW_REQUIRED" as const,operatingCapitalApplicability:"REVIEW_REQUIRED" as const});
 if(!parsed.success||!time.safeParse(context.asOf).success)return blocked("INDUSTRY_EVIDENCE_INVALID");
 const e=parsed.data;
 if(e.cik!==context.cik||e.sourceUri!=="https://data.sec.gov/submissions/CIK"+context.cik+".json"||e.observedAt>context.asOf||
 Date.parse(context.asOf)-Date.parse(e.observedAt)>86400000||e.status!=="REPORTED"||!e.sic||e.sic==="0000"||!e.description)return blocked("INDUSTRY_EVIDENCE_UNAVAILABLE");
 const code=Number(e.sic),financialOrRealEstate=code>=6000&&code<=6799;
 return {status:"RESEARCH_ONLY" as const,authority:"NONE" as const,industry:{sic:e.sic,description:e.description,revisionId:e.revisionId},
 reason:financialOrRealEstate?"FINANCE_INSURANCE_REAL_ESTATE_REQUIRES_SPECIALIZED_MODEL":"INDUSTRY_REVIEW_REQUIRED",
 peerRanking:null,dcfApplicability:financialOrRealEstate?"SPECIALIZED_MODEL_REQUIRED" as const:"REVIEW_REQUIRED" as const,
 operatingCapitalApplicability:financialOrRealEstate?"SPECIALIZED_MODEL_REQUIRED" as const:"REVIEW_REQUIRED" as const};
}
