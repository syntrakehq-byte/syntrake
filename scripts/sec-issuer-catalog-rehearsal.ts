import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Client} from "pg";
import {randomUUID,createHash} from "node:crypto";
import {parseSecIssuerCatalog,readSecIssuerCatalog,persistSecCatalogCandidates,SEC_CATALOG_URL,SEC_CATALOG_POLICY} from "../market-data-core/secIssuerCatalog";
async function main(){
 // Fixed disposable CI database. Never point this bootstrap at a hosted database.
 if(process.env.RUN_SEC_CATALOG_DISPOSABLE!=="1")throw Error("DISPOSABLE_PG17_REQUIRED");
 const db=new Client({host:"127.0.0.1",port:5432,user:"postgres",password:"postgres",database:"sec_catalog_test"});
 await db.connect();
 try{
  assert.match((await db.query("show server_version")).rows[0].server_version,/^17[.]/);
  assert.equal((await db.query("select to_regnamespace('market_core') as n")).rows[0].n,null);
  for(const path of ["supabase/release-candidates/20261031150000_r3b_market_core_candidate.sql","supabase/release-candidates/20261101110000_r3d1_registry_identifiers_candidate.sql","supabase/release-candidates/20261205053000_sec_catalog_ingest_readback.sql"])
   await db.query(await readFile(path,"utf8"));
  const provider=randomUUID(),policy=randomUUID(),source=randomUUID();
  await db.query("insert into market_core.providers(provider_id,provider_key,status) values($1,'SEC_EDGAR','ACTIVE')",[provider]);
  await db.query("insert into market_core.license_policies(rights_policy_id,policy_key,cache_allowed,display_allowed,retention_until) values($1,$2,true,false,null)",[policy,SEC_CATALOG_POLICY]);
  await db.query("insert into market_core.catalog_sources(source_id,provider_id,source_key,catalog_kind,rights_policy_id,storage_allowed,sharing_allowed,source_uri,created_at) values($1,$2,'SEC_ISSUER_ASSOCIATIONS','IDENTIFIERS',$3,true,false,$4,clock_timestamp())",[source,provider,policy,SEC_CATALOG_URL]);
  const write=async(snapshot:ReturnType<typeof parseSecIssuerCatalog>,sourceId=source)=>{
   await db.query("set role market_core_catalog_ingest");
   try{return await persistSecCatalogCandidates({query:(sql,params)=>db.query(sql,params)},snapshot,sourceId);}
   finally{await db.query("reset role");}
  };
  const fixture=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[1,"Synthetic issuer","SYNTH","Fixture"]]}),new Date().toISOString());
  await assert.rejects(write(fixture,randomUUID()),/SEC_CATALOG_SOURCE_UNAPPROVED/);
  const a=await write(fixture);assert.equal(a.status,"INSERTED");assert.equal(a.inserted,1);
  assert.equal((await write(fixture)).status,"REPLAY");
  await db.query("set role market_core_catalog_ingest");
  await assert.rejects(db.query("insert into market_core.issuers(issuer_id,legal_name) values($1,'Forbidden')",[randomUUID()]));
  await db.query("reset role");
  console.log("SEC_CATALOG_PG17_FIXTURE_PASS");
  const live=await readSecIssuerCatalog({userAgent:"SYNTRAKE Registry Research security@syntrake.com"});
  assert.ok(live.rows.some(r=>r.cik==="0000320193"&&r.ticker==="AAPL"));
  assert.ok(live.rows.some(r=>r.cik==="0000789019"&&r.ticker==="MSFT"));
  const result=await write(live);assert.equal(result.status,"INSERTED");assert.equal(result.inserted,live.rows.length);
  assert.equal((await write(live)).status,"REPLAY");
  const counts=(await db.query("select (select count(*)::int from market_core.catalog_candidates where snapshot_id=$1) candidates,(select count(*)::int from market_core.catalog_candidate_identifiers where snapshot_id=$1 and not verified) identifiers,(select count(*)::int from market_core.issuers) issuers,(select count(*)::int from market_core.instruments) instruments,(select count(*)::int from market_core.listings) listings",[result.status==="INSERTED"?result.snapshotId:null])).rows[0];
  assert.deepEqual(counts,{candidates:live.rows.length,identifiers:live.rows.length,issuers:0,instruments:0,listings:0});
  console.log("SEC_CATALOG_LIVE_PG17_PASS",JSON.stringify({observedAt:live.observedAt,contentHash:live.contentHash,inputCount:live.inputCount,accepted:live.rows.length,rejected:live.rejected,ambiguous:live.ambiguous,duplicates:live.duplicates,...counts}));
  // Transfer only public source facts, never credentials, generated registry IDs or fixtures.
  // Numbered chunks and an exact compact payload digest enable independent readback.
  if(process.env.EXPORT_SEC_CATALOG_TRANSFER==="1"){
  const exportRows=live.rows.map(r=>[r.cik,r.name,r.ticker,r.exchange]);
  const payload=JSON.stringify(exportRows);
  console.log("SEC_CATALOG_TRANSFER_META "+JSON.stringify({version:1,observedAt:live.observedAt,sourceUri:live.sourceUri,contentHash:live.contentHash,payloadHash:createHash("sha256").update(payload).digest("hex"),count:exportRows.length,chunks:Math.ceil(exportRows.length/200)}));
  for(let i=0;i<exportRows.length;i+=200)console.log("SEC_CATALOG_TRANSFER_CHUNK "+JSON.stringify({index:i/200,rows:exportRows.slice(i,i+200)}));
  }
 }finally{await db.end();}
}
main().catch(e=>{console.error("SEC_CATALOG_REHEARSAL_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
