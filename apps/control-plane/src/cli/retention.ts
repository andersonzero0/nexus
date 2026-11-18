import { FilesystemBlobStore } from "../infra/blob/blob-store.js";
import { loadConfig } from "../infra/config/config.js";
import { createDatabase } from "../infra/db/client.js";
import { runRetention } from "../modules/executions/retention.service.js";

/** `pnpm nexus retention:run`: one retention + orphan sweep against the configured database and data directory. */
export async function retentionCommand(): Promise<number> {
  const config = loadConfig();
  const { db, pool } = createDatabase(config.databaseUrl, { max: 2 });
  try {
    const r = await runRetention(db, new FilesystemBlobStore(config.dataDir, db));
    const lines = [
      `executions: ${String(r.executions)}`,
      `visual captures: ${String(r.visualCaptures)}`,
      `model captures: ${String(r.modelCaptures)}`,
      `other blobs: ${String(r.otherBlobs)}`,
      `orphan files: ${String(r.orphanFiles)}`,
      `orphan rows: ${String(r.orphanRows)}`,
    ];
    console.log(`retention run complete\n${lines.join("\n")}`);
    return 0;
  } finally {
    await pool.end();
  }
}
