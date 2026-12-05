import test from "node:test";
import assert from "node:assert/strict";
import {NYFED_POLICY,BEA_POLICY,parseNyFedRates,parseBeaGdp,readUsPolicyGdp} from "../../market-data-core/usPolicyGdp";
import {describeUsPolicyGdp} from "../intelligence/usPolicyGdpIntelligence";
const at="2026-12-05T12:00:00.000Z",rights=[NYFED_POLICY,BEA_POLICY];
const fed={refRates:[{effectiveDate:"2026-12-03",type:"EFFR",percentRate:3.88,targetRateFrom:3.75,targetRateTo:4,revisionIndicator:""}]};
const row={TableName:"T10101",SeriesCode:"A191RL",LineNumber:"1",LineDescription:"Gross domestic product",TimePeriod:"2026Q3",DataValue:"-0.8",CL_UNIT:"Percent change",UNIT_MULT:"0"};
const bea={BEAAPI:{Results:{Data:[row]}}};
test("distinguishes effective rate from target bounds and retains GDP annualization",()=>{
 const data=[...parseNyFedRates(fed,at),...parseBeaGdp(bea,at)];
 const a=describeUsPolicyGdp(data,at,rights);
 assert.equal(a.status,"AVAILABLE");assert.equal(a.policyRate?.series,"FED_FUNDS");
 if(a.policyRate?.series==="FED_FUNDS"){assert.equal(a.policyRate.effectiveRate,3.88);assert.equal(a.policyRate.targetUpper,4);}
 if(a.realGdpGrowthAnnualized?.series==="REAL_GDP_QOQ_ANNUALIZED"){assert.equal(a.realGdpGrowthAnnualized.value,-0.8);assert.equal(a.realGdpGrowthAnnualized.unit,"PERCENT_ANNUALIZED");}
 assert.equal(a.waccBps,null);assert.equal(data[0].publishedAt,undefined);
 assert.equal(describeUsPolicyGdp(data,at,[]).status,"UNAVAILABLE");
});
test("rejects inverted range, future or wrong GDP series and periods",()=>{
 assert.throws(()=>parseNyFedRates({refRates:[{...fed.refRates[0],targetRateFrom:5}]},at));
 for(const changes of [{SeriesCode:"WRONG"},{TimePeriod:"2026Q4"},{CL_UNIT:"Dollars"}]){
 assert.throws(()=>parseBeaGdp({BEAAPI:{Results:{Data:[{...row,...changes}]}}},at));
 }
});
test("credential is optional and never included in evidence or diagnostics",async()=>{
 let calls=0;
 const transport:typeof fetch=async(url)=>{calls++;return String(url).includes("newyorkfed.org")?Response.json(fed):Response.json(bea);};
 const partial=await readUsPolicyGdp({approvedRightsPolicyIds:rights,clock:()=>new Date(at),transport});
 assert.equal(calls,1);assert.equal(partial.sources[1].reason,"BEA_KEY_NOT_CONFIGURED");
 const key="11111111-1111-4111-8111-111111111111";
 const result=await readUsPolicyGdp({approvedRightsPolicyIds:rights,beaApiKey:key,clock:()=>new Date(at),transport});
 assert.equal(calls,3);assert.equal(result.evidence.length,2);assert.ok(!JSON.stringify(result).includes(key));
 calls=0;await readUsPolicyGdp({approvedRightsPolicyIds:[],beaApiKey:key,clock:()=>new Date(at),transport});assert.equal(calls,0);
});
