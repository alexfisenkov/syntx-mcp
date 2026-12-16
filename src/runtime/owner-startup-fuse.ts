import { DatabaseSync } from "node:sqlite";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GENERATION_TRANSACTION_KIND } from "../storage/generation-transaction-store.js";
import { inspectOwnerMarker } from "./owner-profile-kernel-lease.js";

/**
 * Startup paid-call fuse for the HTTPS gateway, decided BEFORE the owner child starts (it would reclaim the marker).
 *
 * The bridge's paid circuit lives in process memory, and most paid owner flows keep their unknown outcomes only in
 * memory too (chat-http-client phases). A process that died without releasing its profile lease may have left such
 * work behind; the kernel lease lets the next start succeed by itself, so the circuit must start OPEN instead:
 *   - the profile marker belongs to a dead owner (killed, OOM, host restart) or is unreadable;
 *   - the durable ledger still holds operations whose outcome is not settled (in flight or *_OUTCOME_UNKNOWN).
 * Read-only reconciliation stays available; paid calls are refused until the operator acknowledges (see below) and the
 * ledger holds no unsettled rows.
 */
export const UNSETTLED_GENERATION_STATES = Object.freeze([
  "CHAT_CREATING", "CHAT_RECONCILING", "CHAT_CREATE_OUTCOME_UNKNOWN",
  "GENERATION_DISPATCHING", "GENERATION_RECONCILING", "GENERATION_OUTCOME_UNKNOWN"
]);

export interface OwnerStartupFuse { readonly open: boolean; readonly reasons: readonly string[]; }

export function unsettledGenerationOperations(databasePath: string): number {
  if (!existsSync(databasePath)) return 0;
  const database = new DatabaseSync(databasePath);
  try {
    const table = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'generation_operations'").get();
    if (!table) return 0;
    const row = database.prepare(`SELECT COUNT(*) AS n FROM generation_operations WHERE kind = ? AND state IN (${UNSETTLED_GENERATION_STATES.map(() => "?").join(", ")})`)
      .get(GENERATION_TRANSACTION_KIND, ...UNSETTLED_GENERATION_STATES) as { n?: unknown } | undefined;
    const count = Number(row?.n);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("OWNER_STARTUP_LEDGER_UNREADABLE");
    return count;
  } finally { database.close(); }
}

/** Persistent "reconcile first" flag: survives later clean restarts (e.g. an automatic restart after upgrades). */
export const RECONCILE_REQUIRED_FILENAME = ".syntx-owner-reconcile-required";

/**
 * An unclean previous run is recorded in RECONCILE_REQUIRED_FILENAME, so the fuse stays open across restarts until the
 * operator, after reconciling, runs `syntx-mcp-https reconciled` in the trusted terminal. Never model-callable.
 */
export function inspectOwnerStartupFuse(profileDirectory: string): OwnerStartupFuse {
  const reasons: string[] = [];
  const flag = join(profileDirectory, RECONCILE_REQUIRED_FILENAME);
  const marker = inspectOwnerMarker(join(profileDirectory, ".syntx-owner-generation.lock")).owner;
  const unclean = marker === "dead" ? "OWNER_PREVIOUS_RUN_ENDED_UNCLEANLY" : marker === "invalid" ? "OWNER_PREVIOUS_RUN_MARKER_INVALID" : undefined;
  if (unclean !== undefined && !existsSync(flag)) {
    try { writeFileSync(flag, `${JSON.stringify({ reason: unclean, at: new Date().toISOString() })}\n`, { mode: 0o600, flag: "wx" }); }
    catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") reasons.push("OWNER_RECONCILE_FLAG_UNWRITABLE"); }
  }
  if (unclean !== undefined) reasons.push(unclean);
  if (existsSync(flag)) reasons.push("OWNER_RECONCILE_REQUIRED");
  try { if (unsettledGenerationOperations(join(profileDirectory, "generation.sqlite")) > 0) reasons.push("OWNER_UNSETTLED_GENERATION_OPERATIONS"); }
  catch { reasons.push("OWNER_STARTUP_LEDGER_UNREADABLE"); }
  return Object.freeze({ open: reasons.length > 0, reasons: Object.freeze(reasons) });
}

/** Operator acknowledgement after reconciliation. Refuses while the ledger still holds unsettled operations. */
export function acknowledgeOwnerReconciled(profileDirectory: string): void {
  if (unsettledGenerationOperations(join(profileDirectory, "generation.sqlite")) > 0) throw new Error("OWNER_UNSETTLED_GENERATION_OPERATIONS");
  try { unlinkSync(join(profileDirectory, RECONCILE_REQUIRED_FILENAME)); }
  catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error; }
}
