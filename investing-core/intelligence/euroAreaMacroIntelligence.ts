import {z} from "zod";
import {validateEnvelope} from "../../market-data-core/contracts";
import {euroMacroSchema,EUROSTAT_POLICY,ECB_POLICY,type EuroMacroValue} from "../../market-data-core/euroAreaMacro";
export function describeEuroAreaMacro(raw:readonly unknown[],asOf:string,approvedRightsPolicyIds:readonly string[]){
 z.iso.datetime({precision:3}).parse(asOf);
 const rows=raw.flatMap(x=>{try{
 const e=validateEnvelope(x,(v):v is EuroMacroValue=>euroMacroSchema.safeParse(v).success);
 if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length||e.publishedAt!==undefined||!e.rights.display||e.firstSeenAt!==e.asKnownAt||e.ingestedAt!==e.asKnownAt||
 Date.parse(e.asKnownAt)>Date.parse(asOf)||Date.parse(asOf)-Date.parse(e.asKnownAt)>300000||(e.rights.retentionUntil!==null&&Date.parse(e.rights.retentionUntil)<=Date.parse(asOf)))return [];
 const v=e.value,ecb=v.series==="ECB_DEPOSIT_RATE",policy=ecb?ECB_POLICY:EUROSTAT_POLICY;
 if(e.rights.policyId!==policy||!approvedRightsPolicyIds.includes(policy)||!e.sourceRefs.every(s=>s.provider===(ecb?"ECB":"EUROSTAT"))||
 v.geography!==(ecb?"ECB_CHANGING_COMPOSITION":"EA21")||v.period>asOf.slice(0,10))return [];
 if(!ecb){const start=new Date(v.period+"T00:00:00Z");if(!v.period.endsWith("-01")||(v.series==="REAL_GDP_QOQ"&&start.getUTCMonth()%3!==0))return [];
 start.setUTCMonth(start.getUTCMonth()+(v.series==="HICP_YOY"?1:3));if(start.toISOString().slice(0,10)>asOf.slice(0,10))return [];}
 return [{...v,revisionId:e.revisionId,observedAt:e.asKnownAt}];
 }catch{return [];}});
 const latest=(s:EuroMacroValue["series"],maxAge:number|null)=>{
 const found=rows.filter(x=>x.series===s).sort((a,b)=>b.period.localeCompare(a.period));
 if(new Set(found.map(x=>x.period)).size!==found.length)return null;
 const v=found[0];return v&&(maxAge===null||(Date.parse(asOf.slice(0,10))-Date.parse(v.period))/86400000<=maxAge)?v:null;
 };
 const inflation=latest("HICP_YOY",75),gdp=latest("REAL_GDP_QOQ",180),depositRate=latest("ECB_DEPOSIT_RATE",null);
 const previousPeriod=gdp?new Date(gdp.period+"T00:00:00Z"):null;
 if(previousPeriod)previousPeriod.setUTCMonth(previousPeriod.getUTCMonth()-3);
 const priorRows=previousPeriod?rows.filter(x=>x.series==="REAL_GDP_QOQ"&&x.period===previousPeriod.toISOString().slice(0,10)):[];
 const previousGdp=priorRows.length===1?priorRows[0]:null;
 return {status:inflation||gdp||depositRate?"PARTIAL" as const:"UNAVAILABLE" as const,authority:"NONE" as const,asOf,
 inflationYoY:inflation,realGdpGrowthQoQ:gdp,previousRealGdpGrowthQoQ:previousGdp,ecbDepositRate:depositRate,waccBps:null,regimeProbability:null,
 limitations:["CURRENT_REVISION_ONLY","PROVIDER_FLAGS_RETAINED","ECB_CHANGE_DATE_NOT_OBSERVATION_DATE","NO_WACC_OR_REGIME_CALIBRATION"]};
}
