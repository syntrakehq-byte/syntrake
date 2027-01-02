import {z} from "zod";
import {readSecIssuerCatalog} from "../../market-data-core/secIssuerCatalog";
import {readNasdaqDirectory,screenNasdaqResearchUniverse} from "../../market-data-core/nasdaqResearchUniverse";
import {readOtherListedDirectory,screenNyseCommonStock} from "../../market-data-core/filteredCommonStockDiscovery";
import {OPENFIGI_POLICY} from "../../market-data-core/openFigiEvidence";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {researchNasdaqIssuerBatch,researchNyseIssuerBatch} from "../intelligence/issuerResearch";

const selection=z.object({ticker:z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/),cik:z.string().regex(/^\d{10}$/),mic:z.enum(["XNGS","XNYS"])}).strict();
export const requestSchema=z.union([z.object({search:z.string().trim().min(1).max(64)}).strict(),selection]);
type Selector=z.infer<typeof selection>;
export type Company=Selector&{issuerName:string};
type Batch=Awaited<ReturnType<typeof researchNasdaqIssuerBatch>>|Awaited<ReturnType<typeof researchNyseIssuerBatch>>;
export function findCompanies(rows:readonly Company[],search:string){
 const key=search.trim().toUpperCase();
 if(!key)return [];
 const score=(r:Company)=>r.ticker===key?0:r.ticker.startsWith(key)?1:r.issuerName.toUpperCase().startsWith(key)?2:3;
 return rows.filter(r=>r.ticker.includes(key)||r.issuerName.toUpperCase().includes(key))
  .sort((a,b)=>score(a)-score(b)||a.ticker.localeCompare(b.ticker)||a.mic.localeCompare(b.mic))
  .slice(0,12).map(({ticker,cik,mic,issuerName})=>({ticker,cik,mic,issuerName}));
}
export function lookup(rows:readonly Company[],key:Selector){
 const matches=rows.filter(x=>x.ticker===key.ticker&&x.mic===key.mic);
 if(matches.length!==1||matches[0].cik!==key.cik)throw Error("IDENTITY_CHANGED");
 const {ticker,cik,mic,issuerName}=matches[0];
 return {ticker,cik,mic,issuerName};
}
// Whitelist SEC-derived data. Keep vendor payloads, private portfolios and
// hypothetical prices out of the web response.
export function report(company:Company,batch:Batch,at:string){
 const rows=batch.rows.filter(r=>r.cik===company.cik&&r.mic===company.mic&&r.ticker===company.ticker);
 if(rows.length!==1)throw Error("IDENTITY_CHANGED");
 const row=rows[0],f=row.financials,queue=batch.researchQueue;
 const task=queue.queue?.find(t=>t.cik===company.cik&&t.ticker===company.ticker);
 const base={company,at,authority:"NONE" as const,decision:"ABSTAIN" as const};
 if(!f)return {...base,reason:row.status,annual:null};
 const age=Date.parse(at)-Date.parse(f.apiObservedAt);
 const uri="https://www.sec.gov/Archives/edgar/data/"+String(Number(company.cik))+"/"+f.accession.replaceAll("-","")+"/"+f.accession+"-index.htm";
 if(!Number.isFinite(age)||age<0||age>300000||f.observedAt>at||!/^\d{10}-\d{2}-\d{6}$/.test(f.accession)||uri!==f.sourceUri||
  !task||f.thesis.status!=="RESEARCH_THESIS"||task.thesisRevisionId!==f.thesis.revisionId)
  return {...base,reason:"EVIDENCE_UNAVAILABLE",annual:null};
 const m=f.metrics;
 const reason=task.stage!=="VALUATION_RESEARCH"?task.reason:
  row.status!=="RESEARCH_METRICS_AVAILABLE"?"INCOMPLETE_FUNDAMENTALS":
  f.industryApplicability.status==="UNAVAILABLE"||f.industryApplicability.dcfApplicability==="SPECIALIZED_MODEL_REQUIRED"?
   "SECTOR_MODEL_REVIEW_REQUIRED":"REVIEWED_INPUTS_REQUIRED";
 return {...base,reason,annual:{period:f.periodEnd,observedAt:f.observedAt,currency:f.reportingCurrency,
  source:uri,accession:f.accession,revision:task.thesisRevisionId,
  metrics:{operatingMargin:m.operatingMargin.value,netMargin:m.netMargin.value,revenueGrowth:m.revenueGrowth.value,
   cashFlowMargin:m.freeCashFlowMargin.value,freeCashFlow:m.freeCashFlow.value,currentRatio:m.currentRatio.value,netDebt:m.netDebt.value},
  observations:f.thesis.observations.map(o=>({metric:o.metric,direction:o.direction,evidence:o.evidence,previous:o.previousValue})),
  partial:row.status!=="RESEARCH_METRICS_AVAILABLE"}};
}
export type ResearchReport=ReturnType<typeof report>;
const userAgent="SYNTRAKE Registry Research security@syntrake.com";
async function directory(){
 const [sec,nasdaq,nyse]=await Promise.all([readSecIssuerCatalog({userAgent}),readNasdaqDirectory(),readOtherListedDirectory()]);
 const asOf=new Date().toISOString();
 const rows=[...screenNasdaqResearchUniverse(sec,nasdaq,asOf).candidates,...screenNyseCommonStock(sec,nyse,asOf).candidates];
 return {sec,nasdaq,nyse,rows};
}
// Only shared public directories, no search terms or customer data.
let snapshot:ReturnType<typeof directory>|undefined,until=0;
export async function researchRequest(command:z.infer<typeof requestSchema>){
 if(!snapshot||Date.now()>=until){
  until=Date.now()+60000;
  snapshot=directory().catch(e=>{snapshot=undefined;throw e;});
 }
 const {sec,nasdaq,nyse,rows}=await snapshot;
 if("search" in command)return {matches:findCompanies(rows,command.search),total:rows.length};
 const company=lookup(rows,command);
 const options={asOf:new Date().toISOString(),userAgent,tickers:[company.ticker],
   approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY]};
 const batch=company.mic==="XNGS"?await researchNasdaqIssuerBatch(sec,nasdaq,options):await researchNyseIssuerBatch(sec,nyse,options);
 return {report:report(company,batch,new Date().toISOString())};
}
