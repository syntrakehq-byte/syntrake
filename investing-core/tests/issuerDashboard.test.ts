import test from "node:test";
import assert from "node:assert/strict";
import {sampleOffset,findCompanies,lookup,requestSchema,type Company} from "../server/issuerDashboard";
const first:Company={ticker:"AB",issuerName:"First Co",mic:"XNYS",cik:"0000000001"};
const second:Company={ticker:"ABC",issuerName:"Second Group",mic:"XNGS",cik:"0000000002"};
test("issuer search uses approved names and tickers, bounds and strips vendor fields",()=>{
 const rows=[second,{...first,extra:"private"}];
 assert.deepEqual(findCompanies(rows," ab "),[first,second]);
 assert.deepEqual(findCompanies(rows,"gRoUp"),[second]);
 assert.equal(findCompanies(rows,"").length,0);
 assert.equal(findCompanies(Array.from({length:40},(_,i)=>({...first,ticker:"AB"+i})),"AB").length,12);
});
test("reject substituted identities, ambiguous listings and injected parameters",()=>{
 const {ticker,cik,mic}=first;
 assert.deepEqual(lookup([first,second],{ticker,cik,mic}),first);
 assert.throws(()=>lookup([first,first],{ticker,cik,mic}));
 assert.throws(()=>lookup([first],{ticker,cik,mic:"XNGS"}));
 assert.throws(()=>lookup([first],{ticker,cik:second.cik,mic}));
 for(const body of [{search:" "},{search:"a".repeat(65)},{search:"AB",userId:"x"},{ticker,cik,mic,price:"5"},{ticker:"../",cik,mic},{ticker,cik,mic,asOf:"2020-01-01"}])
  assert.equal(requestSchema.safeParse(body).success,false);
});

test("discovery is public data only, bounded and rotates through partial final pages",()=>{
 assert.ok(requestSchema.safeParse({discover:true}).success);
 for(const body of [{discover:true,budget:5000},{discover:true,offset:8},{discover:true,price:"5"},{discover:false}])
  assert.equal(requestSchema.safeParse(body).success,false);
 assert.deepEqual([0,299999,300000,600000,900000].map(t=>sampleOffset(9,t)),[0,0,4,8,0]);
 assert.equal(sampleOffset(4,300000),0);
 assert.throws(()=>sampleOffset(0,0));
});
