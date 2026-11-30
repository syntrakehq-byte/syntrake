import assert from "node:assert/strict";
import { isPortfolioObservationReady, makeImportPool } from "../investing-core/server/importPreviewRuntime";
import { assertPreviewImportCatalogReady } from "../investing-core/server/verifyPreviewImportCatalog";

let stage = "config";
async function main() {
  const env = process.env;
  if (env.VERCEL_ENV !== "preview" || !env.INVESTING_OBSERVATION_APPROVED_SHA ||
      env.INVESTING_OBSERVATION_APPROVED_SHA !== env.VERCEL_GIT_COMMIT_SHA) return;
  assert.ok(isPortfolioObservationReady(env), "IC1_PREVIEW_CONFIG_INCOMPLETE");
  const pool = makeImportPool(env);
  try {
    stage = "connection";
    const { rows } = await pool.query(
      "select session_user as login, current_user as active");
    stage = "identity";
    assert.equal(rows.length, 1);
    assert.equal(rows[0].login, "investing_import_preview_login");
    assert.equal(rows[0].active, rows[0].login);
    stage = "catalog";
    await assertPreviewImportCatalogReady(pool);
    stage = "receipt-rights";
    const db = await pool.connect();
    try {
      await db.query("begin read only");
      await db.query("set local role investing_import_writer");
      const rights = await db.query(
        "select has_table_privilege(current_user,'investing.observation_receipts','INSERT') as append," +
        " has_table_privilege(current_user,'investing.observation_receipts','UPDATE,DELETE') as rewrite," +
        " has_table_privilege(current_user,'investing.ledger_entries','INSERT,UPDATE,DELETE') as book");
      assert.deepEqual(rights.rows, [{append:true,rewrite:false,book:false}]);
      await db.query("select snapshot_id from investing.observation_receipts limit 0");
    } finally { await db.query("rollback").finally(() => db.release()); }
    console.log("IC1_PREVIEW_TLS_LOGIN_CATALOG_PASS", env.VERCEL_GIT_COMMIT_SHA);
  } finally { await pool.end(); }
}
main().catch((error: unknown) => {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  console.error("IC1_PREVIEW_DB_CHECK_FAILED", stage, /^[A-Z0-9_]{3,48}$/.test(code) ? code : "UNCLASSIFIED");
  process.exitCode = 1;
});
