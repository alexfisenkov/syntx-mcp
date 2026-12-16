import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLocalOwnerProfileLease } from "../src/runtime/durable-owner-generation-runtime.js";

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

test("unsafe lease file fails closed: group-readable or symlink", (t) => {
  const directory = profile(t);
  writeFileSync(join(directory, LEASE), "", { mode: 0o644 }); chmodSync(join(directory, LEASE), 0o644);
  assert.throws(() => acquireLocalOwnerProfileLease(directory), /OWNER_GENERATION_PROFILE_LOCK_FAILED/u);
  rmSync(join(directory, LEASE));
  symlinkSync(join(directory, "elsewhere"), join(directory, LEASE));
  assert.throws(() => acquireLocalOwnerProfileLease(directory), /OWNER_GENERATION_PROFILE_LOCK_FAILED/u);
  assert.equal(existsSync(join(directory, MARKER)), false, "no marker is written when the kernel lease is refused");
});
