import { FilesystemBlobStore } from "../infra/blob/blob-store.js";
import { loadConfig } from "../infra/config/config.js";
import { createDatabase } from "../infra/db/client.js";
import { retainConversationsOnce } from "../modules/conversations/conversation-removal.js";
import { runRetention } from "../modules/executions/retention.service.js";

/** `pnpm nexus retention:run`: one retention + orphan sweep against the configured database and data directory. */
export async function retentionCommand(): Promise<number> {
  const config = loadConfig();
  const { db, pool } = createDatabase(config.databaseUrl, { max: 2 });
  try {
    const blobs = new FilesystemBlobStore(config.dataDir, db);
    const r = await runRetention(db, blobs);
    const chats = await retainConversationsOnce(db, blobs, new Date());
    const lines = [
      `executions: ${String(r.executions)}`,
      `conversations: ${String(chats.conversations)}`,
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
