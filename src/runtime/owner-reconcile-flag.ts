import { existsSync, linkSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

/**
 * Persistent "reconcile paid work first" flag in the owner profile directory. While it exists, paid calls are refused
 * in the owner process (owner-paid-fuse.ts) and by the HTTPS gateway (owner-startup-fuse.ts). Only the operator removes
 * it (`syntx-mcp-https reconciled`). Writing it must never fail silently: callers turn a failure into a hard stop.
 */
export const RECONCILE_REQUIRED_FILENAME = ".syntx-owner-reconcile-required";

export function reconcileFlagPath(profileDirectory: string): string { return join(profileDirectory, RECONCILE_REQUIRED_FILENAME); }
export function reconcileRequired(profileDirectory: string): boolean { return existsSync(reconcileFlagPath(profileDirectory)); }

/** Idempotent; throws OWNER_RECONCILE_FLAG_UNWRITABLE when the flag is neither present nor creatable. */
export function writeReconcileFlag(profileDirectory: string, reason: string): void {
  const path = reconcileFlagPath(profileDirectory);
  try { writeFileSync(path, `${JSON.stringify({ reason, at: new Date().toISOString(), pid: process.pid })}\n`, { mode: 0o600, flag: "wx" }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
      try { if (lstatSync(path).isFile()) return; } catch { /* fall through */ }
    }
    throw new Error("OWNER_RECONCILE_FLAG_UNWRITABLE");
  }
}

/** Removal by the operator: renamed aside, re-read and compared, then deleted; a flag changed meanwhile is put back. */
export function removeReconcileFlag(profileDirectory: string): void {
  const path = reconcileFlagPath(profileDirectory);
  let before: string;
  try { before = readFileSync(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return; throw error; }
  const aside = join(profileDirectory, `.syntx-owner-reconcile-required.removing-${randomUUID()}`);
  renameSync(path, aside);
  if (readFileSync(aside, "utf8") !== before) {
    try { linkSync(aside, path); unlinkSync(aside); } catch { /* keep the aside copy for the operator */ }
    throw new Error("OWNER_RECONCILE_FLAG_CHANGED");
  }
  unlinkSync(aside);
}
