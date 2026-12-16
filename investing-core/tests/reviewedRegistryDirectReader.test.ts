import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import type {Pool} from "pg";
import {readReviewedPreviewRegistry,makeReviewedRegistryPool} from "../../market-data-core/readReviewedPreviewRegistry";
const sha="a".repeat(40);
const env={VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:"fix/investing-consolidation-20261206",VERCEL_GIT_COMMIT_SHA:sha,SYNTRAKE_REGISTRY_PREVIEW_PROJECT_REF:"gehlmcjctcfdbtzlyswm",SYNTRAKE_REGISTRY_READER_APPROVED_SHA:sha};
const raw=JSON.parse(readFileSync("docs/investing/evidence/preview-registry-readback-20261206.json","utf8"));
const at=raw.observedAt;
function fixture(login="syntrake_registry_preview_reader"){
 const seen:string[]=[];
 const client={query:async(sql:string)=>{seen.push(sql);if(sql.startsWith("SELECT session_user"))return {rows:[{login,active:login,readonly:"on"}]};
 if(sql.startsWith("SELECT jsonb_build_object('observedAt'"))return {rows:[{registry:{observedAt:raw.observedAt,aliases:raw.aliases,policies:raw.policies}}]};
 if(sql.startsWith("SELECT jsonb_build_object('identifiers'"))return {rows:[{registry:{identifiers:raw.identifiers,reviews:raw.reviews}}]};
 return {rows:[]};},release:()=>{seen.push("RELEASE");}};
 return {seen,pool:{connect:async()=>client} as unknown as Pick<Pool,"connect">};
}
test("gated reader executes scoped readonly transaction and rejects admin before catalog queries",async()=>{
 const good=fixture();assert.deepEqual(await readReviewedPreviewRegistry(good.pool,env,()=>new Date(at)),raw);
 assert.equal(good.seen[0],"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
 assert.ok(good.seen.includes("SET LOCAL ROLE market_core_reader"));assert.ok(good.seen.includes("SET LOCAL ROLE market_core_registry_reviewer"));
 assert.deepEqual(good.seen.slice(-2),["COMMIT","RELEASE"]);
 const bad=fixture("postgres");await assert.rejects(readReviewedPreviewRegistry(bad.pool,env,()=>new Date(at)),/WRONG_LOGIN/);
 assert.equal(bad.seen.some(x=>x.startsWith("SET LOCAL ROLE")),false);assert.deepEqual(bad.seen.slice(-2),["ROLLBACK","RELEASE"]);
 const wrong=fixture();await assert.rejects(readReviewedPreviewRegistry(wrong.pool,{...env,VERCEL_ENV:"production"}),/NOT_AUTHORIZED/);assert.equal(wrong.seen.length,0);
});
test("TLS connection gate refuses missing CA, other project/login, arbitrary hosts and query options",()=>{
 const e={...env,SYNTRAKE_REGISTRY_PREVIEW_POOLER_HOST:"aws-0-eu-west-3.pooler.supabase.com",SYNTRAKE_REGISTRY_PREVIEW_CA_PEM:"-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----",SYNTRAKE_REGISTRY_PREVIEW_DSN:"postgresql://syntrake_registry_preview_reader.gehlmcjctcfdbtzlyswm:fixture@aws-0-eu-west-3.pooler.supabase.com:5432/postgres"};
 for(const bad of [{...e,SYNTRAKE_REGISTRY_PREVIEW_CA_PEM:""},{...e,SYNTRAKE_REGISTRY_PREVIEW_DSN:e.SYNTRAKE_REGISTRY_PREVIEW_DSN.replace("syntrake_registry_preview_reader","postgres")},{...e,SYNTRAKE_REGISTRY_PREVIEW_DSN:e.SYNTRAKE_REGISTRY_PREVIEW_DSN+"?sslmode=disable"},{...e,SYNTRAKE_REGISTRY_PREVIEW_POOLER_HOST:"example.com"}])assert.throws(()=>makeReviewedRegistryPool(bad),/CONNECTION_INVALID/);
});
