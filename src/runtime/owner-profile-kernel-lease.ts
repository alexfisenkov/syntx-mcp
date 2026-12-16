import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fsyncSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { uptime } from "node:os";

/**
 * Kernel-held profile lease: an open SQLite connection that keeps an EXCLUSIVE transaction holds an fcntl lock on the
 * lease file, and the kernel releases it when the process dies. node:sqlite is synchronous and cross-platform, so the
 * lease stays a synchronous call on Linux and macOS without a native flock binding.
 *
 * NO node:fs I/O ON THE LEASE FILE (open, read, write, stat-by-descriptor, copy, chmod — nothing that opens it).
 * Closing ANY descriptor of a file drops all fcntl locks this process holds on it, silently ending the lease.
 * Only `lstat` (no descriptor) is allowed, and node:fs creates the file only when it does not exist yet.
 * tests/owner-profile-kernel-lease.test.ts pins where the lease file name may appear in src.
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

/** Linux boot id; elsewhere none (a marker without boot is judged by its pid only). */
export function currentBootId(read: (path: string) => string = (path) => readFileSync(path, "utf8")): string | undefined {
  try {
    const id = read("/proc/sys/kernel/random/boot_id").trim();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(id) ? id : undefined;
  } catch { return undefined; }
}

/** Where no boot id exists (macOS): boot time in whole seconds from os.uptime(); compared with BOOT_AT_TOLERANCE_S. */
export function currentBootAt(now: number = Date.now(), uptimeSeconds: number = uptime()): number {
  return Math.round(now / 1000 - uptimeSeconds);
}
const BOOT_AT_TOLERANCE_S = 120;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const MARKER = new RegExp(`^pid=([1-9][0-9]{0,9})\\n(?:boot=(${UUID})\\n|bootat=([1-9][0-9]{0,11})\\n)?instance=${UUID}\\n$`, "u");

export function markerToken(bootId: string | undefined = currentBootId(), bootAt: number = currentBootAt()): string {
  return `pid=${process.pid}\n${bootId ? `boot=${bootId}\n` : `bootat=${bootAt}\n`}instance=${randomUUID()}\n`;
}

export type MarkerOwner = "absent" | "dead" | "live" | "invalid";
export interface MarkerInspection { owner: MarkerOwner; text?: string; ino?: number; }

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException)?.code !== "ESRCH"; }
}

/**
 * Who wrote the profile marker. "dead": another boot, this process's own pid (only reachable after a reboot reused it),
 * or a pid that no longer exists. "live": a running process of this boot (e.g. an older release). "invalid": not a
 * regular file or unknown content — always handled fail-closed.
 */
export function inspectOwnerMarker(path: string, bootId: string | undefined = currentBootId(), bootAt: number = currentBootAt()): MarkerInspection {
  let text: string, ino: number;
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) return { owner: "invalid" };
    text = readFileSync(path, "utf8"); ino = stat.ino;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? { owner: "absent" } : { owner: "invalid" };
  }
  const match = MARKER.exec(text);
  if (!match) return { owner: "invalid", text, ino };
  const pid = Number(match[1]), markerBoot = match[2], markerBootAt = match[3] === undefined ? undefined : Number(match[3]);
  if (markerBoot !== undefined && bootId !== undefined && markerBoot !== bootId) return { owner: "dead", text, ino };
  if (markerBootAt !== undefined && bootId === undefined && Math.abs(markerBootAt - bootAt) > BOOT_AT_TOLERANCE_S) return { owner: "dead", text, ino };
  if (pid === process.pid) return { owner: "dead", text, ino };
  return { owner: alive(pid) ? "live" : "dead", text, ino };
}

/**
 * A marker left by a dead owner is removed; call only while holding the kernel lease. It is first renamed away and
 * re-read, so a marker replaced between inspection and removal is put back instead of deleted. Anything but a dead
 * owner's marker fails closed and is left untouched. Returns true when a dead owner's marker was reclaimed.
 */
export function removeDeadOwnerMarker(path: string, bootId: string | undefined = currentBootId()): boolean {
  return reclaimInspectedMarker(path, inspectOwnerMarker(path, bootId));
}

/** Second half of removeDeadOwnerMarker, separate so the replaced-in-between case is testable. */
export function reclaimInspectedMarker(path: string, seen: MarkerInspection): boolean {
  if (seen.owner === "absent") return false;
  if (seen.owner !== "dead") throw new Error("OWNER_GENERATION_PROFILE_ALREADY_RUNNING");
  const aside = join(dirname(path), `.syntx-owner-generation.stale-${randomUUID()}`);
  try { renameSync(path, aside); }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return false;
    throw new Error("OWNER_GENERATION_PROFILE_LOCK_FAILED");
  }
  let same = false;
  try { const stat = lstatSync(aside); same = stat.isFile() && stat.ino === seen.ino && readFileSync(aside, "utf8") === seen.text; }
  catch { same = false; }
  if (!same) {
    try { linkSync(aside, path); unlinkSync(aside); } catch { /* leave the aside copy for the operator */ }
    throw new Error("OWNER_GENERATION_PROFILE_ALREADY_RUNNING");
  }
  unlinkSync(aside);
  return true;
}

/** The marker appears complete or not at all: written to a temporary name, then hard-linked into place (EEXIST-safe). */
export function writeOwnerMarker(path: string, token: string): void {
  const temporary = join(dirname(path), `.syntx-owner-generation.new-${randomUUID()}`);
  const descriptor = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try { writeSync(descriptor, token); fsyncSync(descriptor); } finally { closeSync(descriptor); }
    linkSync(temporary, path);
  } finally { try { unlinkSync(temporary); } catch { /* already gone */ } }
}
