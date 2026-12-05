import {z} from "zod";
import {validateEnvelope} from "../../market-data-core/contracts";
import {usPolicyGdpSchema,NYFED_POLICY,BEA_POLICY,type UsPolicyGdpValue} from "../../market-data-core/usPolicyGdp";
export function describeUsPolicyGdp(raw:readonly unknown[],asOf:string,approvedRightsPolicyIds:readonly string[]){
 z.iso.datetime({precision:3}).parse(asOf);
 const accepted=raw.flatMap(x=>{try{
 const e=validateEnvelope(x,(v):v is UsPolicyGdpValue=>usPolicyGdpSchema.safeParse(v).success);
 if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length||e.publishedAt!==undefined||!e.rights.display||
 e.firstSeenAt!==e.asKnownAt||e.ingestedAt!==e.asKnownAt||Date.parse(e.asKnownAt)>Date.parse(asOf)||Date.parse(asOf)-Date.parse(e.asKnownAt)>300000||
 (e.rights.retentionUntil!==null&&Date.parse(e.rights.retentionUntil)<=Date.parse(asOf)))return [];
 const v=e.value,fed=v.series==="FED_FUNDS",policy=fed?NYFED_POLICY:BEA_POLICY;
 if(e.rights.policyId!==policy||!approvedRightsPolicyIds.includes(policy)||!e.sourceRefs.every(s=>s.provider===(fed?"NYFED":"US_BEA"))||v.period>=asOf.slice(0,10))return [];
 if(v.series==="FED_FUNDS"){if(v.targetLower>v.targetUpper)return [];}
 else{const d=new Date(v.period+"T00:00:00Z");if(!v.period.endsWith("-01")||d.getUTCMonth()%3!==0)return [];d.setUTCMonth(d.getUTCMonth()+3);if(d.toISOString().slice(0,10)>asOf.slice(0,10))return [];}
 return [{...v,revisionId:e.revisionId,observedAt:e.asKnownAt}];
 }catch{return [];}});
 const latest=(s:UsPolicyGdpValue["series"],max:number)=>{
 const rows=accepted.filter(x=>x.series===s).sort((a,b)=>b.period.localeCompare(a.period));
 if(new Set(rows.map(x=>x.period)).size!==rows.length)return null;
 const v=rows[0];return v&&(Date.parse(asOf.slice(0,10))-Date.parse(v.period))/86400000<=max?v:null;
 };
 const policyRate=latest("FED_FUNDS",7),gdp=latest("REAL_GDP_QOQ_ANNUALIZED",180);
 const previousPeriod=gdp?new Date(gdp.period+"T00:00:00Z"):null;
 if(previousPeriod)previousPeriod.setUTCMonth(previousPeriod.getUTCMonth()-3);
 const priorRows=previousPeriod?accepted.filter(x=>x.series==="REAL_GDP_QOQ_ANNUALIZED"&&x.period===previousPeriod.toISOString().slice(0,10)):[];
 const previousGdp=priorRows.length===1?priorRows[0]:null;
 return {status:policyRate&&gdp?"AVAILABLE" as const:policyRate||gdp?"PARTIAL" as const:"UNAVAILABLE" as const,
 authority:"NONE" as const,asOf,policyRate,realGdpGrowthAnnualized:gdp,previousRealGdpGrowthAnnualized:previousGdp,waccBps:null,regimeProbability:null,
 limitations:["CURRENT_REVISION_ONLY","TARGET_RANGE_AS_OF_EFFECTIVE_DATE","GDP_ANNUALIZED_NOT_DIRECTLY_COMPARABLE_WITH_UNANNUALIZED_QOQ","NO_WACC_OR_REGIME_CALIBRATION"]};
}
