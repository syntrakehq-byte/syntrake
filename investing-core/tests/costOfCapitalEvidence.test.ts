import test from "node:test";
import assert from "node:assert/strict";
import {parsePublishedImpliedErp,validatePublishedImpliedErp,readPublishedImpliedErp,IMPLIED_ERP_RESEARCH_POLICY,IMPLIED_ERP_SOURCE} from "../../market-data-core/publishedImpliedErp";
import {assessCostOfCapitalEvidence} from "../intelligence/costOfCapitalEvidence";
const at="2026-12-05T15:40:00.000Z";
const html="<p>Implied ERP on December 1, 2026 = <b>4.62%</b> (Trailing 12 month, with adjusted payout); 3.97% (Trailing 12 month cash yield) (with the US treasury rate of 4.96% used as the riskfree rate in US dollars; increase each of the premiums by the default spread)</p><p>Implied ERP in previous month = 4.41% (Trailing 12 month, with adjusted payout) (with the US treasury rate of 4.94% used as the riskfree rate in US dollars)</p>";
test("monthly implied ERP preserves the author's matched riskfree pair and refuses to authorize WACC",()=>{
 const e=parsePublishedImpliedErp(html,at);
 assert.equal(e.equityRiskPremiumBps,462);assert.equal(e.pairedTreasuryBps,496);
 assert.equal(e.estimateDate,"2026-12-01");assert.equal(e.authority,"NONE");
 const r=assessCostOfCapitalEvidence(e,at,[IMPLIED_ERP_RESEARCH_POLICY]);
 assert.equal(r.status,"PARTIAL");assert.equal(r.waccBps,null);assert.equal(r.reviewedIssuerBeta,null);
 assert.equal("equityRiskPremiumBps" in (r.impliedErpEvidence??{}),false);
 assert.equal(validatePublishedImpliedErp({...e,pairedTreasuryBps:508},at,[IMPLIED_ERP_RESEARCH_POLICY]),null);
 assert.equal(validatePublishedImpliedErp(e,at,[]),null);
 assert.equal(validatePublishedImpliedErp(e,"2026-12-05T15:46:00.000Z",[IMPLIED_ERP_RESEARCH_POLICY]),null);
 for(const bad of [html+html,html.replace("December 1, 2026","January 1, 2027"),html.replace("December 1, 2026","October 1, 2026"),html.replace("4.96% used","4.96% not used"),html.replace("Trailing 12 month, with adjusted payout","Normalized Earnings & Payout")])assert.throws(()=>parsePublishedImpliedErp(bad,at));
});
test("no request without explicit research-only policy; fixed URL, no redirect, no retries",async()=>{
 let calls=0;
 const options={clock:()=>new Date(at),transport:async(url:RequestInfo|URL,init?:RequestInit)=>{calls++;assert.equal(url,IMPLIED_ERP_SOURCE);assert.equal(init?.redirect,"error");return new Response(html);}};
 assert.equal(await readPublishedImpliedErp({...options,approvedRightsPolicyIds:[]}),null);assert.equal(calls,0);
 assert.ok(await readPublishedImpliedErp({...options,approvedRightsPolicyIds:[IMPLIED_ERP_RESEARCH_POLICY]}));assert.equal(calls,1);
});
