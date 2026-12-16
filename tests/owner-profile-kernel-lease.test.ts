import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { acquireLocalOwnerProfileLease } from "../src/runtime/durable-owner-generation-runtime.js";
import { currentBootId, inspectOwnerMarker, markerToken, reclaimInspectedMarker, writeOwnerMarker } from "../src/runtime/owner-profile-kernel-lease.js";

const MODULE = new URL("../src/runtime/durable-owner-generation-runtime.js", import.meta.url).href;
const MARKER = ".syntx-owner-generation.lock";
const LEASE = ".syntx-owner-generation.lease";

function profile(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "syntx-kernel-lease-"));
  chmodSync(root, 0o700);
  const directory = join(root, "profile");
  mkdirSync(directory, { mode: 0o700 }); chmodSync(directory, 0o700);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return directory;
}

/** A separate owner process: tries the lease, reports HELD or the error code, then stays alive until killed. */
function owner(directory: string): Promise<{ child: ChildProcess; state: string }> {
  const script = `import { acquireLocalOwnerProfileLease } from ${JSON.stringify(MODULE)};
    try { acquireLocalOwnerProfileLease(${JSON.stringify(directory)}); process.stdout.write("HELD\\n"); }
    catch (error) { process.stdout.write(error.message + "\\n"); }
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "ignore"] });
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("OWNER_FIXTURE_TIMEOUT")); }, 10_000);
    child.stdout!.on("data", (chunk) => {
      out += chunk;
      if (out.includes("\n")) { clearTimeout(timer); resolve({ child, state: out.trim() }); }
    });
  });
}
const killed = (child: ChildProcess) => new Promise<void>((resolve) => { child.once("exit", () => resolve()); child.kill("SIGKILL"); });

test("an owner killed with SIGKILL does not block the next start: the kernel drops its lease, its marker is cleared", { timeout: 30_000 }, async (t) => {
  const directory = profile(t);
  const first = await owner(directory);
  try {
    assert.equal(first.state, "HELD");
    assert.throws(() => acquireLocalOwnerProfileLease(directory), /OWNER_GENERATION_PROFILE_ALREADY_RUNNING/u, "a live owner still excludes");
    assert.match(readFileSync(join(directory, MARKER), "utf8"), new RegExp(`^pid=${first.child.pid}\\n`, "u"));
  } finally { await killed(first.child); }
  assert.equal(existsSync(join(directory, MARKER)), true, "kill -9 leaves the marker behind, as on the server on 10.12.2026");
  const next = acquireLocalOwnerProfileLease(directory);
  try {
    next.assertHeld();
    assert.match(readFileSync(join(directory, MARKER), "utf8"), new RegExp(`^pid=${process.pid}\\n`, "u"));
    const third = await owner(directory);
    try { assert.equal(third.state, "OWNER_GENERATION_PROFILE_ALREADY_RUNNING"); } finally { await killed(third.child); }
  } finally { next.release(); }
  assert.equal(existsSync(join(directory, MARKER)), false);
});

test("a failed second acquire in the same process does not drop the held kernel lock", { timeout: 30_000 }, async (t) => {
  const directory = profile(t);
  const held = acquireLocalOwnerProfileLease(directory);
  try {
    for (let i = 0; i < 3; i++) assert.throws(() => acquireLocalOwnerProfileLease(directory), /OWNER_GENERATION_PROFILE_ALREADY_RUNNING/u);
    held.assertHeld();
    const other = await owner(directory);
    try { assert.equal(other.state, "OWNER_GENERATION_PROFILE_ALREADY_RUNNING", "another process is still excluded"); } finally { await killed(other.child); }
  } finally { held.release(); }
  acquireLocalOwnerProfileLease(directory).release();
});

test("a marker from a live process of an older release still excludes and is never deleted", { timeout: 30_000 }, async (t) => {
  const directory = profile(t);
  const live = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    const marker = `pid=${live.pid}\ninstance=00000000-0000-4000-8000-000000000000\n`;
    writeFileSync(join(directory, MARKER), marker, { mode: 0o600 });
    assert.throws(() => acquireLocalOwnerProfileLease(directory), /OWNER_GENERATION_PROFILE_ALREADY_RUNNING/u);
    assert.equal(readFileSync(join(directory, MARKER), "utf8"), marker);
  } finally { await killed(live); }
  // The same marker once its process is gone is stale: removed, and the lease is granted.
  const lease = acquireLocalOwnerProfileLease(directory);
  lease.release();
});

test("marker judgement: other boot is dead even with a live pid, own pid is dead, old format is judged by pid", (t) => {
  const directory = profile(t);
  const path = join(directory, MARKER);
  const boot = (c: string) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`;
  const write = (text: string) => writeFileSync(path, text, { mode: 0o600 });
  write(`pid=${process.ppid}\nboot=${boot("b")}\ninstance=${boot("c")}\n`);
  assert.equal(inspectOwnerMarker(path, boot("a")).owner, "dead", "written before a reboot: pid number now belongs to someone else");
  assert.equal(inspectOwnerMarker(path, boot("b")).owner, "live", "same boot, live pid");
  assert.equal(inspectOwnerMarker(path, undefined).owner, "live", "no boot id available: judged by pid");
  write(`pid=${process.pid}\ninstance=${boot("c")}\n`);
  assert.equal(inspectOwnerMarker(path, boot("a")).owner, "dead", "our own pid in a marker we do not hold");
  write(`pid=${process.ppid}\ninstance=${boot("c")}\n`);
  assert.equal(inspectOwnerMarker(path, boot("a")).owner, "live", "old format without boot: pid only");
  // macOS: boot time instead of a boot id, compared with a 120 s tolerance.
  write(`pid=${process.ppid}\nbootat=1000000\ninstance=${boot("c")}\n`);
  assert.equal(inspectOwnerMarker(path, undefined, 1000000 + 3600).owner, "dead", "booted an hour later");
  assert.equal(inspectOwnerMarker(path, undefined, 1000000 + 60).owner, "live", "within tolerance: same boot");
  write("pid=1\ninstance=not-a-uuid\n");
  assert.equal(inspectOwnerMarker(path).owner, "invalid");
  assert.equal(inspectOwnerMarker(join(directory, "absent")).owner, "absent");
});

test("own-pid marker (pid reused after a reboot) is reclaimed instead of blocking the start", (t) => {
  const directory = profile(t);
  writeFileSync(join(directory, MARKER), `pid=${process.pid}\ninstance=00000000-0000-4000-8000-000000000000\n`, { mode: 0o600 });
  const lease = acquireLocalOwnerProfileLease(directory);
  try { assert.doesNotMatch(readFileSync(join(directory, MARKER), "utf8"), /00000000-0000-4000-8000-000000000000/u); } finally { lease.release(); }
});

test("a marker replaced between inspection and removal is put back, not deleted", (t) => {
  const directory = profile(t);
  const path = join(directory, MARKER);
  writeFileSync(path, `pid=${process.pid}\ninstance=00000000-0000-4000-8000-000000000000\n`, { mode: 0o600 });
  const seen = inspectOwnerMarker(path);
  assert.equal(seen.owner, "dead");
  rmSync(path);
  const fresh = `pid=${process.ppid}\ninstance=11111111-1111-4111-8111-111111111111\n`;
  writeFileSync(path, fresh, { mode: 0o600 });
  assert.throws(() => reclaimInspectedMarker(path, seen), /OWNER_GENERATION_PROFILE_ALREADY_RUNNING/u);
  assert.equal(readFileSync(path, "utf8"), fresh);
  assert.deepEqual(readdirSync(directory).filter((name) => name.includes("stale")), [], "no aside copy left behind");
});

test("marker is written complete or not at all: temporary name plus link, EEXIST keeps the existing one", (t) => {
  const directory = profile(t);
  const path = join(directory, MARKER);
  writeOwnerMarker(path, "pid=1\ninstance=00000000-0000-4000-8000-000000000000\n");
  assert.throws(() => writeOwnerMarker(path, "other"), (error: unknown) => (error as NodeJS.ErrnoException).code === "EEXIST");
  assert.equal(readFileSync(path, "utf8"), "pid=1\ninstance=00000000-0000-4000-8000-000000000000\n");
  assert.deepEqual(readdirSync(directory), [MARKER], "no temporary file left behind");
  if (currentBootId() !== undefined) assert.match(markerToken(), /^pid=\d+\nboot=[0-9a-f-]{36}\ninstance=/u);
  else assert.match(markerToken(), /^pid=\d+\nbootat=\d+\ninstance=/u, "no boot id (macOS): boot time from os.uptime()");
});

test("the lease file name appears in src only where it is defined or rejected as a key path", () => {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (readFileSync(path, "utf8").includes(".syntx-owner-generation.lease")) found.push(relative(process.cwd(), path));
    }
  };
  walk(join(process.cwd(), "src"));
  assert.deepEqual(found.sort(), ["src/auth/private-owner-auth-profile.ts", "src/runtime/private-owner-generation-profile.ts"],
    "any new use must keep the no-node:fs-I/O rule of owner-profile-kernel-lease.ts; add it here deliberately");
});

test("unsafe lease file fails closed: group-readable or symlink", (t) => {
  const directory = profile(t);
  writeFileSync(join(directory, LEASE), "", { mode: 0o644 }); chmodSync(join(directory, LEASE), 0o644);
  assert.throws(() => acquireLocalOwnerProfileLease(directory), /OWNER_GENERATION_PROFILE_LOCK_FAILED/u);
  rmSync(join(directory, LEASE));
  symlinkSync(join(directory, "elsewhere"), join(directory, LEASE));
  assert.throws(() => acquireLocalOwnerProfileLease(directory), /OWNER_GENERATION_PROFILE_LOCK_FAILED/u);
  assert.equal(existsSync(join(directory, MARKER)), false, "no marker is written when the kernel lease is refused");
});
