import type { Pool } from "pg";

type Command = Readonly<{ actor: string; snapshotId: string; observationId: string }>;
type Receipt = Readonly<{ cutoff: string; sourceSha: string; coverage: Record<string, unknown> }>;

/** Under READ COMMITTED a losing concurrent insert reads the winning receipt.
 * The caller has independently read the finalized snapshot under a verified actor. */
export async function observationReceipt(pool: Pool, command: Command, result?: Receipt) {
  const db = await pool.connect();
  try {
    await db.query("begin");
    await db.query("set local role investing_import_writer");
    await db.query("select set_config('syntrake.actor_user_id',$1,true)", [command.actor]);
    const ids = [command.snapshotId, command.observationId];
    let inserted = false;
    if (result) {
      const write = await db.query(
        "insert into investing.observation_receipts(snapshot_id,observation_id,cutoff,source_sha,coverage) " +
        "values ($1,$2,$3,$4,$5) on conflict (snapshot_id,observation_id) do nothing",
        [...ids,result.cutoff,result.sourceSha,JSON.stringify(result.coverage)]);
      inserted = write.rowCount === 1;
    }
    const read = await db.query<Receipt>(
      "select to_char(cutoff at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') as cutoff,source_sha as \"sourceSha\",coverage from investing.observation_receipts where snapshot_id=$1 and observation_id=$2", ids);
    if (result && !read.rows[0]) throw new Error("OBSERVATION_WRITE_UNCONFIRMED");
    await db.query("commit");
    return { receipt: read.rows[0] ?? null, inserted };
  } catch (error) {
    await db.query("rollback").catch(() => undefined);
    throw error;
  } finally { db.release(); }
}
