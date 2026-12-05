import test from "node:test";
import assert from "node:assert/strict";
import {BLS_MACRO_POLICY,TREASURY_MACRO_POLICY,parseBlsMacro,parseTreasuryMacro,readUsMacroEvidence} from "../../market-data-core/usMacroEvidence";
import {describeUsMacro} from "../intelligence/usMacroIntelligence";
const at="2026-12-05T12:00:00.000Z",rights=[BLS_MACRO_POLICY,TREASURY_MACRO_POLICY];
const bls={status:"REQUEST_SUCCEEDED",Results:{series:[{seriesID:"CUUR0000SA0",data:[{year:"2026",period:"M10",value:"312"},{year:"2025",period:"M10",value:"300"}]},
 {seriesID:"LNS14000000",data:[{year:"2026",period:"M10",value:"4.2"}]}]}};
const treasury="Date,2 Yr,10 Yr\n12/04/2026,4.00,4.50\n12/03/2026,3.90,4.40";
test("US macro describes actual period changes and same-date curve, not WACC",()=>{
 const e=[...parseBlsMacro(bls,at),...parseTreasuryMacro(treasury,at,2026)];
 const r=describeUsMacro(e,at,rights);
 assert.equal(r.inflationYoY?.basisPoints,"400");assert.equal(r.yieldCurve10YMinus2Y?.basisPoints,"50");
 assert.equal(r.unemployment?.value,"4.2");assert.equal(r.treasury10Year?.value,"4.50");
 assert.equal(r.waccBps,null);assert.equal(r.realGdpGrowth,null);assert.equal(r.authority,"NONE");
 assert.equal(e[0].publishedAt,undefined);assert.equal(e[0].asKnownAt,at);
 assert.equal(describeUsMacro(e,at,[]).status,"UNAVAILABLE");
 assert.equal(describeUsMacro(e,"2026-12-05T11:59:59.000Z",rights).status,"UNAVAILABLE");
 assert.equal(describeUsMacro(e,"2026-12-05T12:06:00.000Z",rights).status,"UNAVAILABLE");
});
test("rejects malformed, future and duplicate observations and preserves absent current data",()=>{
 assert.throws(()=>parseTreasuryMacro(treasury+"\n12/06/2026,4,5",at,2026));
 assert.throws(()=>parseTreasuryMacro(treasury+"\n12/04/2026,4,5",at,2026));
 assert.throws(()=>parseBlsMacro({...bls, status:"REQUEST_FAILED"},at));
 const e=parseTreasuryMacro("Date,2 Yr,10 Yr\n12/05/2026,4,5\n12/04/2026,N/A,4.5",at,2026);
 assert.equal(e.length,1);assert.equal(describeUsMacro(e,at,rights).yieldCurve10YMinus2Y,null);
});
test("fixed sources are rights gated and isolated on failure",async()=>{
 const calls:string[]=[];
 const transport:typeof fetch=async(url,init)=>{calls.push(String(url));assert.equal(init?.redirect,"error");
 return String(url).includes("api.bls.gov")?new Response(JSON.stringify(bls)):new Response("",{status:429});};
 const result=await readUsMacroEvidence({approvedRightsPolicyIds:rights,clock:()=>new Date(at),transport});
 assert.equal(calls.length,2);assert.equal(result.sources[0].status,"AVAILABLE");assert.equal(result.sources[1].reason,"MACRO_HTTP_429");
 assert.equal(result.evidence.length,3);
 calls.length=0;await readUsMacroEvidence({approvedRightsPolicyIds:[],clock:()=>new Date(at),transport});assert.equal(calls.length,0);
});

test("missing prior-year CPI leaves latest change unavailable and labels older comparable data",()=>{
 const missing={...bls,Results:{series:[{seriesID:"CUUR0000SA0",data:[
 {year:"2026",period:"M10",value:"312"},{year:"2025",period:"M10",value:"-"},
 {year:"2026",period:"M09",value:"309"},{year:"2025",period:"M09",value:"300"}]},bls.Results.series[1]]}};
 const r=describeUsMacro(parseBlsMacro(missing,at),at,rights);
 assert.equal(r.inflationYoY,null);assert.equal(r.latestCpiPeriod,"2026-10-01");
 assert.equal(r.latestComparableInflationYoY?.period,"2026-09-01");assert.equal(r.latestComparableInflationYoY?.basisPoints,"300");
});
