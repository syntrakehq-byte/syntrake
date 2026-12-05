import test from "node:test";
import assert from "node:assert/strict";
import {parseIssuerActionDates,readIssuerActionDates,ISSUER_ACTION_RESEARCH_POLICY} from "../issuerActionDates";
const at="2026-12-05T12:00:00.000Z";
const row=(values:string[])=>"<tr>"+values.map(x=>"<td>"+x+"</td>").join("")+"</tr>";
const table=(rows:string[][])=>"<table>"+rows.map(row).join("")+"</table>";
const apple=table([["Declared","Record","Payable","Amount","Type"],["November 2, 2026","November 12, 2026","November 16, 2026","$0.27","Regular Cash"],
 ["July 30, 2020","August 24, 2020","August 31, 2020<sup>*</sup>","N/A","4-for-1 Stock Split"]])+"<p>* Reflects first date shares trade on a split-adjusted basis.</p>";
const msft=table([["Dividend Period","Amount","Announcement Date","Ex-Dividend Date","Record Date","Payable Date"],
 ["Special","$3.00","Jul 20, 2004","Nov 15, 2004","Nov 17, 2004","Dec 2, 2004"]]);
test("preserves explicit effective dates and refuses to equate record date with ex-date",()=>{
 const a=parseIssuerActionDates("AAPL",apple,at);
 assert.equal(a.events[0].exDate,null);assert.equal(a.events[0].recordDate,"2026-11-12");
 assert.equal(a.events[1].exDate,"2020-08-31");assert.equal(a.events[1].newShares,"4");
 assert.equal(a.coverage,null);assert.equal(a.totalReturnAuthority,"NONE");
 const m=parseIssuerActionDates("MSFT",msft,at);assert.equal(m.events[0].exDate,"2004-11-15");
 assert.equal(m.events[0].recordDate,"2004-11-17");assert.equal(m.rights.redistributionAllowed,false);
});
test("unsupported formats and missing split footnote are rejected",()=>{
 assert.throws(()=>parseIssuerActionDates("AAPL",apple.replace("first date shares trade on a split-adjusted basis","unknown"),at));
 assert.throws(()=>parseIssuerActionDates("AAPL",apple.replace("Regular Cash","Unknown"),at));
 assert.throws(()=>parseIssuerActionDates("MSFT",msft.replace("Nov 15, 2004","unknown"),at));
});
test("no requests without research policy and no redirects",async()=>{
 let calls=0;
 const transport:typeof fetch=async(url,init)=>{calls++;assert.equal(url,"https://investor.apple.com/dividend-history/");assert.equal(init?.redirect,"error");return new Response(apple);};
 const blocked=await readIssuerActionDates("AAPL",{approvedRightsPolicyIds:[],transport});
 assert.equal(blocked.status,"LICENSE_BLOCKED");assert.equal(calls,0);
 const accepted=await readIssuerActionDates("AAPL",{approvedRightsPolicyIds:[ISSUER_ACTION_RESEARCH_POLICY],transport,clock:()=>new Date(at)});
 assert.equal(accepted.status,"PARTIAL");assert.equal(calls,1);
});
