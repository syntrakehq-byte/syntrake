import test from "node:test";
import assert from "node:assert/strict";
import {parseEurostatMacro,parseEcbDepositRate,EUROSTAT_POLICY,ECB_POLICY,readEuroAreaMacro} from "../../market-data-core/euroAreaMacro";
import {describeEuroAreaMacro} from "../intelligence/euroAreaMacroIntelligence";
const at="2026-12-05T12:00:00.000Z",rights=[EUROSTAT_POLICY,ECB_POLICY];
function fixture(gdp=false){
 const dims=gdp?{freq:"Q",unit:"CLV_PCH_PRE",s_adj:"SCA",na_item:"B1GQ",geo:"EA21"}:{freq:"M",unit:"RCH_A",coicop18:"TOTAL",geo:"EA21"};
 return {class:"dataset",id:[...Object.keys(dims),"time"],size:[...Object.keys(dims).map(()=>1),1],dimension:{...Object.fromEntries(Object.entries(dims).map(([k,v])=>[k,{category:{index:{[v]:0}}}])),time:{category:{index:{[gdp?"2026-Q3":"2026-11"]:0}}}},value:{"0":gdp?-0.2:3.1},status:{"0":"p"}};
}
const csv="KEY,TIME_PERIOD,OBS_VALUE\nFM.D.U2.EUR.4F.KR.DFR.LEV,2026-09-16,2.50";
test("Euro area validates exact series, time index and provisional flag, without inferring WACC",()=>{
 const e=[...parseEurostatMacro(fixture(),"HICP_YOY",at),...parseEurostatMacro(fixture(true),"REAL_GDP_QOQ",at),...parseEcbDepositRate(csv,at)];
 const a=describeEuroAreaMacro(e,at,rights);assert.equal(a.inflationYoY?.value,3.1);assert.equal(a.realGdpGrowthQoQ?.value,-0.2);assert.equal(a.ecbDepositRate?.value,2.5);
 assert.equal(a.inflationYoY?.providerFlag,"p");assert.equal(a.waccBps,null);assert.equal(e[0].publishedAt,undefined);
 assert.equal(describeEuroAreaMacro(e,at,[]).status,"UNAVAILABLE");
 assert.throws(()=>parseEurostatMacro(fixture(true),"HICP_YOY",at));
 assert.throws(()=>parseEcbDepositRate(csv.replace("2026-09-16","2027-01-01"),at));
});
test("source failure is independent and unapproved sources make no requests",async()=>{
 let calls=0;const transport:typeof fetch=async(url)=>{calls++;return String(url).includes("prc_hicp_minr")?Response.json(fixture()):new Response("",{status:429});};
 const r=await readEuroAreaMacro({approvedRightsPolicyIds:rights,clock:()=>new Date(at),transport});
 assert.equal(calls,3);assert.equal(r.sources[0].status,"AVAILABLE");assert.equal(r.sources[1].reason,"MACRO_HTTP_429");
 calls=0;await readEuroAreaMacro({approvedRightsPolicyIds:[],clock:()=>new Date(at),transport});assert.equal(calls,0);
});
