import { DatabaseSync } from "node:sqlite";
import { closeSync, constants, lstatSync, openSync, readFileSync, unlinkSync } from "node:fs";

/**
 * Kernel-held profile lease: an open SQLite connection that keeps an EXCLUSIVE transaction holds an fcntl lock on the
 * file, and the kernel releases it when the process dies. node:sqlite is synchronous and cross-platform, so the lease
 * stays a synchronous call on Linux and macOS without a native flock binding.
 *
 * POSIX caveat: closing ANY descriptor of a file drops all fcntl locks this process holds on it. So an existing lease
 * file is never opened through node:fs here — only lstat'ed; node:fs creates it only when it does not exist yet.
 */
export interface KernelLease {
  held(): boolean;
  release(): void;
}

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

function isBusy(error: unknown): boolean {
  const code = (error as { errcode?: unknown })?.errcode;
  return code === SQLITE_BUSY || code === SQLITE_LOCKED || /database is locked/u.test(String((error as Error)?.message));
}

function prepareLeaseFile(path: string): void {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw new Error("OWNER_GENERATION_PROFILE_LOCK_FAILED");
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw new Error("OWNER_GENERATION_PROFILE_LOCK_FAILED");
  }
  try { closeSync(openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)); }
  catch (error) {
    // Another starter created it first: treat like an existing file.
    if ((error as NodeJS.ErrnoException)?.code === "EEXIST") return prepareLeaseFile(path);
    throw new Error("OWNER_GENERATION_PROFILE_LOCK_FAILED");
  }
}

export function acquireKernelLease(path: string): KernelLease {
  prepareLeaseFile(path);
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(path);
    database.exec("PRAGMA busy_timeout = 0");
    database.exec("PRAGMA locking_mode = EXCLUSIVE");
    database.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    try { database?.close(); } catch { /* the original error decides */ }
    throw new Error(isBusy(error) ? "OWNER_GENERATION_PROFILE_ALREADY_RUNNING" : "OWNER_GENERATION_PROFILE_LOCK_FAILED");
  }
  const connection = database;
  let open = true;
  return {
    held: () => open && connection.isTransaction,
    release() {
      if (!open) return;
      open = false;
      try { connection.exec("ROLLBACK"); } finally { connection.close(); }
    }
  };
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException)?.code !== "ESRCH"; }
}

/**
 * A marker left by a dead owner (killed before release) is removed; call only while holding the kernel lease.
 * Anything else — a live pid, this pid, unknown content, a non-file — fails closed and is left untouched.
 */
export function removeDeadOwnerMarker(path: string): void {
  let text: string;
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("OWNER_GENERATION_PROFILE_ALREADY_RUNNING");
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw new Error("OWNER_GENERATION_PROFILE_ALREADY_RUNNING");
  }
  const match = /^pid=([1-9][0-9]{0,9})\ninstance=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\n$/u.exec(text);
  const pid = match ? Number(match[1]) : NaN;
  if (!match || pid === process.pid || alive(pid)) throw new Error("OWNER_GENERATION_PROFILE_ALREADY_RUNNING");
  unlinkSync(path);
}
