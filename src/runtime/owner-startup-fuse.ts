import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { GENERATION_TRANSACTION_KIND } from "../storage/generation-transaction-store.js";
import { inspectOwnerMarker, markerToken, reclaimInspectedMarker, writeOwnerMarker } from "./owner-profile-kernel-lease.js";
import { reconcileRequired, removeReconcileFlag, writeReconcileFlag } from "./owner-reconcile-flag.js";

/**
 * Startup paid-call fuse for the HTTPS gateway, decided BEFORE the owner child starts.
 *
 * The bridge's paid circuit lives in process memory, and most paid owner flows keep their unknown outcomes only in
 * memory too (chat-http-client phases). Any process of the pair that ended uncleanly may have left such work behind,
 * so the persistent reconcile flag (owner-reconcile-flag.ts) is written when:
 *   - the gateway's own run marker (GATEWAY_RUN_MARKER) is left from a run that did not stop cleanly;
 *   - the owner child's profile marker belongs to a dead owner or is unreadable;
 *   - (in the child) the lease is released while paid work is unsettled (owner-paid-fuse.ts);
 *   - (in the gateway) a clean stop happens with the paid circuit open.
 * The flag, or unsettled durable ledger rows, open the paid circuit from the first request. A flag that cannot be
 * written stops the start (OWNER_RECONCILE_FLAG_UNWRITABLE) instead of protecting only one run.
 */
export const UNSETTLED_GENERATION_STATES = Object.freeze([
  "CHAT_CREATING", "CHAT_RECONCILING", "CHAT_CREATE_OUTCOME_UNKNOWN",
  "GENERATION_DISPATCHING", "GENERATION_RECONCILING", "GENERATION_OUTCOME_UNKNOWN"
]);
export const GATEWAY_RUN_MARKER = ".syntx-gateway-running";
const OWNER_MARKER = ".syntx-owner-generation.lock";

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

/**
 * Marks a gateway run. A marker left by a run that did not stop cleanly writes the reconcile flag first (a failure
 * stops the start); a live gateway refuses. Returns the clean-stop function: with the paid circuit open it writes the
 * flag; only after that (or when nothing is unsettled) the marker is removed. A failed flag write keeps the marker.
 */
export function claimGatewayRun(profileDirectory: string): (paidCircuitOpen: boolean) => void {
  const path = join(profileDirectory, GATEWAY_RUN_MARKER);
  const seen = inspectOwnerMarker(path);
  if (seen.owner === "live") throw new Error("REMOTE_OWNER_GATEWAY_ALREADY_RUNNING");
  if (seen.owner === "dead" || seen.owner === "invalid") {
    writeReconcileFlag(profileDirectory, "GATEWAY_PREVIOUS_RUN_ENDED_UNCLEANLY");
    if (seen.owner === "dead") reclaimInspectedMarker(path, seen);
    else unlinkSync(path);
  }
  const token = markerToken();
  writeOwnerMarker(path, token);
  let ended = false;
  return (paidCircuitOpen) => {
    if (ended) return;
    ended = true;
    if (paidCircuitOpen) {
      try { writeReconcileFlag(profileDirectory, "GATEWAY_STOPPED_WITH_PAID_CIRCUIT_OPEN"); } catch { return; }
    }
    try { if (readFileSync(path, "utf8") === token) unlinkSync(path); } catch { /* keep whatever is there */ }
  };
}

export function inspectOwnerStartupFuse(profileDirectory: string): OwnerStartupFuse {
  const reasons: string[] = [];
  const marker = inspectOwnerMarker(join(profileDirectory, OWNER_MARKER)).owner;
  const unclean = marker === "dead" ? "OWNER_PREVIOUS_RUN_ENDED_UNCLEANLY" : marker === "invalid" ? "OWNER_PREVIOUS_RUN_MARKER_INVALID" : undefined;
  if (unclean !== undefined) { writeReconcileFlag(profileDirectory, unclean); reasons.push(unclean); }
  if (reconcileRequired(profileDirectory)) reasons.push("OWNER_RECONCILE_REQUIRED");
  try { if (unsettledGenerationOperations(join(profileDirectory, "generation.sqlite")) > 0) reasons.push("OWNER_UNSETTLED_GENERATION_OPERATIONS"); }
  catch { reasons.push("OWNER_STARTUP_LEDGER_UNREADABLE"); }
  return Object.freeze({ open: reasons.length > 0, reasons: Object.freeze(reasons) });
}

/**
 * Operator acknowledgement after reconciliation, with the service stopped: refused while either run marker exists
 * (a running service, or a run that ended uncleanly and has not been started and stopped cleanly since) or while the
 * ledger holds unsettled operations. The flag is renamed aside, re-read and only then deleted.
 */
export function acknowledgeOwnerReconciled(profileDirectory: string): void {
  for (const name of [GATEWAY_RUN_MARKER, OWNER_MARKER]) {
    const owner = inspectOwnerMarker(join(profileDirectory, name)).owner;
    if (owner === "live") throw new Error("OWNER_RECONCILE_REFUSED_SERVICE_RUNNING");
    if (owner !== "absent") throw new Error("OWNER_RECONCILE_REFUSED_UNCLEAN_MARKER_PRESENT");
  }
  if (unsettledGenerationOperations(join(profileDirectory, "generation.sqlite")) > 0) throw new Error("OWNER_UNSETTLED_GENERATION_OPERATIONS");
  removeReconcileFlag(profileDirectory);
}
