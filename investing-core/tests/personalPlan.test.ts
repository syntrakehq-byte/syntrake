import test from "node:test";
import assert from "node:assert/strict";
import {reviewPlan,type Plan} from "../portfolio/personalPlan";
const today="2027-01-01";
const base:Plan={version:"syntrake-plan-1",currency:"EUR",date:today,cash:"100",deposit:"100",
 lines:[{label:"A",value:"700",target:"50",fall:"30"},{label:"B",value:"200",target:"40",fall:"10"}]};
function good(plan:Plan){
 const r=reviewPlan(plan,today);assert.ok(r.ok);return r;
}
test("no selling, proportional deficits, residual cash and simultaneous shock",()=>{
 const r=good(base);
 assert.equal(r.current,100000n);assert.equal(r.after,110000n);
 assert.deepEqual(r.rows.map(x=>x.addition),[0n,9600n,400n]);
 assert.equal(r.loss,23000n);assert.equal(r.afterLoss,23960n);
 assert.equal(r.shortfall,15000n);assert.equal(r.orders,null);
 assert.deepEqual(good(JSON.parse(JSON.stringify(r.plan))),r);
});
test("no capital yet, tie breaks by name, three decimals and indivisible units",()=>{
 const p={...base,cash:"0",deposit:"0,01",lines:base.lines.map(x=>({...x,value:"0",target:"50"}))};
 assert.equal(good(p).rows[0].weight,null);
 assert.equal(good(p).rows[0].addition,1n);
 assert.equal(good({...p,lines:[...p.lines].reverse()}).rows[1].addition,1n);
 assert.equal(good({...p,currency:"KWD",deposit:"0.001"}).after,1n);
 assert.equal(reviewPlan({...p,currency:"JPY"},today).ok,false);
 assert.equal(good({...p,currency:"JPY",deposit:"1"}).after,1n);
});
test("invalid plans and unexpected imported fields are rejected",()=>{
 for(const patch of [{date:"2027-01-02"},{date:"2026-02-29"},{currency:"XXX"},{cash:"-1"},{cash:"1e2"},{deposit:"0.001"},{lines:[]},{orders:[]},{version:"other"},
 {lines:[base.lines[0],{...base.lines[1],label:" a "}]},{lines:base.lines.map(l=>({...l,target:"50.01"}))},
 {lines:[{...base.lines[0],fall:"100.01"}]}])assert.equal(reviewPlan({...base,...patch},today).ok,false);
});
test("capital and weights reconcile through 300 allocations across all supported currencies",()=>{
 for(let i=1;i<=300;i++){
  const currency=(["EUR","USD","KWD","JPY","GBP","CHF"] as const)[i%6];
  const r=good({...base,currency,cash:String(i%13),deposit:String(i%19),lines:Array.from({length:10},(_,j)=>({
   label:"X"+j,value:String(i*j%37),target:String((i+j)%11),fall:String(i*j%101)}))});
  const total=(key:"addition"|"next"|"projected"|"gap")=>r.rows.reduce((s,x)=>s+x[key],0n);
  assert.equal(total("next"),10000n);assert.equal(total("gap"),0n);
  assert.equal(total("addition"),r.deposit);assert.equal(total("projected"),r.after);
  assert.ok(r.rows.every(x=>x.addition>=0n&&x.afterLoss<=x.projected&&x.projected>=x.value));
 }
});
