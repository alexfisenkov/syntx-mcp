import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { acknowledgeOwnerReconciled, claimGatewayRun, GATEWAY_RUN_MARKER, inspectOwnerStartupFuse, UNSETTLED_GENERATION_STATES, unsettledGenerationOperations } from "../src/runtime/owner-startup-fuse.js";
import { RECONCILE_REQUIRED_FILENAME, writeReconcileFlag } from "../src/runtime/owner-reconcile-flag.js";
import { OWNER_PAID_FUSE_MESSAGE, ownerPaidWorkUnsettled, resetOwnerPaidActivity, withOwnerPaidFuse } from "../src/runtime/owner-paid-fuse.js";
import { acquireOwnerProfileLease } from "../src/runtime/private-owner-generation-profile.js";
import { RemoteOwnerStdioBridge, type RemoteOwnerChildPort } from "../src/runtime/remote-owner-stdio-bridge.js";
import { SqliteGenerationTransactionStore } from "../src/storage/sqlite-generation-transaction-store.js";
import { closeOnSigterm } from "../src/transports/stdio-owner.js";
import { reconciledCommand } from "../src/transports/https-owner.js";

const MARKER = ".syntx-owner-generation.lock";
const DEAD_PID = 2_000_000_000;   // above any pid_max: never a live process
const marker = (pid: number) => `pid=${pid}\ninstance=00000000-0000-4000-8000-000000000000\n`;
const flagged = (directory: string) => existsSync(join(directory, RECONCILE_REQUIRED_FILENAME));

function profile(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "syntx-startup-fuse-"));
  const directory = join(root, "profile"); mkdirSync(directory, { mode: 0o700 }); chmodSync(directory, 0o700);
  t.after(() => { chmodSync(directory, 0o700); rmSync(root, { recursive: true, force: true }); });
  return directory;
}
function ledger(directory: string, states: string[]): void {
  const database = new DatabaseSync(join(directory, "generation.sqlite"));
  database.exec("CREATE TABLE generation_operations (kind TEXT NOT NULL, state TEXT NOT NULL)");
  const insert = database.prepare("INSERT INTO generation_operations (kind, state) VALUES ('generation', ?)");
  for (const state of states) insert.run(state);
  database.close();
}

// ---- review finding 1a: an uncleanly ended GATEWAY is seen on the next start ----
test("gateway run marker: a run that did not stop cleanly raises the flag on the next start; a clean stop does not", (t) => {
  const directory = profile(t);
  const end = claimGatewayRun(directory);
  assert.equal(existsSync(join(directory, GATEWAY_RUN_MARKER)), true);
  end(false);
  assert.equal(existsSync(join(directory, GATEWAY_RUN_MARKER)), false, "clean stop removes the marker");
  assert.equal(flagged(directory), false);
  writeFileSync(join(directory, GATEWAY_RUN_MARKER), marker(DEAD_PID), { mode: 0o600 });   // gateway killed: marker left
  const next = claimGatewayRun(directory);
  assert.equal(flagged(directory), true, "dead gateway run → reconcile flag before serving");
  next(false);
});

test("gateway: a live gateway refuses a second; a clean stop with the paid circuit open raises the flag", (t) => {
  const directory = profile(t);
  writeFileSync(join(directory, GATEWAY_RUN_MARKER), marker(process.ppid), { mode: 0o600 });
  assert.throws(() => claimGatewayRun(directory), /REMOTE_OWNER_GATEWAY_ALREADY_RUNNING/u);
  rmSync(join(directory, GATEWAY_RUN_MARKER));
  claimGatewayRun(directory)(true);
  assert.equal(flagged(directory), true);
  assert.equal(existsSync(join(directory, GATEWAY_RUN_MARKER)), false);
});

// ---- review finding 1b: the CHILD flags in-memory paid work before releasing its lease on EOF ----
function fakeTransport() {
  const sent: JSONRPCMessage[] = [];
  const inner: Transport = { async start() {}, async close() {}, async send(message) { sent.push(message); } };
  return { inner, sent, deliver: (message: JSONRPCMessage) => inner.onmessage?.(message) };
}

test("child: lease release with a paid call still in flight or an OUTCOME_UNKNOWN result writes the flag first", (t) => {
  for (const scenario of ["in-flight", "unknown"] as const) {
    resetOwnerPaidActivity();
    const directory = profile(t);
    const lease = acquireOwnerProfileLease(directory);
    const { inner, deliver } = fakeTransport();
    const fused = withOwnerPaidFuse(inner, directory);
    const received: JSONRPCMessage[] = [];
    fused.onmessage = (message) => { received.push(message); };
    deliver({ jsonrpc: "2.0", id: 1, method: "tools/list" } as JSONRPCMessage);
    void fused.send({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "syntx_generate", inputSchema: { type: "object" } }] } } as JSONRPCMessage);
    deliver({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "syntx_generate", arguments: {} } } as JSONRPCMessage);
    if (scenario === "unknown") void fused.send({ jsonrpc: "2.0", id: 2, result: { isError: true, content: [{ type: "text", text: "POST_OUTCOME_UNKNOWN" }] } } as JSONRPCMessage);
    assert.equal(ownerPaidWorkUnsettled(), true, scenario);
    lease.release();
    assert.equal(flagged(directory), true, `${scenario}: flag written on release`);
    assert.equal(existsSync(join(directory, MARKER)), false, "own marker still removed after the flag");
  }
  resetOwnerPaidActivity();
  const quiet = profile(t);
  acquireOwnerProfileLease(quiet).release();
  assert.equal(flagged(quiet), false, "no paid work → no flag");
});

// ---- review finding 2: a flag that cannot be written stops the start instead of protecting one run ----
test("unwritable flag with a dead owner marker is a hard stop, both in the gateway fuse and in the lease", (t) => {
  const directory = profile(t);
  resetOwnerPaidActivity();
  writeFileSync(join(directory, MARKER), marker(DEAD_PID), { mode: 0o600 });
  // The flag path is occupied by a directory: the flag cannot be written, while the lease itself still works.
  mkdirSync(join(directory, RECONCILE_REQUIRED_FILENAME));
  assert.throws(() => inspectOwnerStartupFuse(directory), /OWNER_RECONCILE_FLAG_UNWRITABLE/u);
  assert.throws(() => acquireOwnerProfileLease(directory), /OWNER_RECONCILE_FLAG_UNWRITABLE/u);
  const readOnly = profile(t);
  writeFileSync(join(readOnly, MARKER), marker(DEAD_PID), { mode: 0o600 });
  chmodSync(readOnly, 0o500);
  try { assert.throws(() => inspectOwnerStartupFuse(readOnly), /OWNER_RECONCILE_FLAG_UNWRITABLE/u, "read-only profile: the gateway refuses to start"); }
  finally { chmodSync(readOnly, 0o700); }
  assert.equal(readFileSync(join(directory, MARKER), "utf8"), marker(DEAD_PID), "the dead marker is kept for the next start");
});

// ---- review finding 3: local stdio is protected like the gateway (flag on reclaim + refusal in the owner) ----
test("owner process: reclaiming a dead owner's marker writes the flag, and the owner refuses paid calls while it exists", (t) => {
  resetOwnerPaidActivity();
  const directory = profile(t);
  writeFileSync(join(directory, MARKER), marker(DEAD_PID), { mode: 0o600 });
  const lease = acquireOwnerProfileLease(directory);
  assert.equal(flagged(directory), true);
  const { inner, sent, deliver } = fakeTransport();
  const fused = withOwnerPaidFuse(inner, directory);
  const received: JSONRPCMessage[] = [];
  fused.onmessage = (message) => { received.push(message); };
  deliver({ jsonrpc: "2.0", id: 1, method: "tools/list" } as JSONRPCMessage);
  void fused.send({ jsonrpc: "2.0", id: 1, result: { tools: [
    { name: "syntx_read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
    { name: "syntx_generate", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } }] } } as JSONRPCMessage);
  deliver({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "syntx_generate", arguments: {} } } as JSONRPCMessage);
  deliver({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "syntx_never_listed", arguments: {} } } as JSONRPCMessage);
  deliver({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "syntx_read", arguments: {} } } as JSONRPCMessage);
  const forwarded = received.filter((m) => "method" in m && m.method === "tools/call").map((m) => (m as { id: number }).id);
  assert.deepEqual(forwarded, [4], "only the read-only call reaches the server");
  const refusals = sent.filter((m) => "id" in m && (m.id === 2 || m.id === 3));
  assert.equal(refusals.length, 2);
  for (const refusal of refusals) assert.equal(JSON.stringify(refusal).includes(OWNER_PAID_FUSE_MESSAGE.slice(0, 40)), true);
  assert.equal(ownerPaidWorkUnsettled(), false, "refused calls are not paid work");
  lease.release();
  resetOwnerPaidActivity();
});

// ---- review finding 4: SIGTERM closes like EOF ----
test("SIGTERM triggers the same orderly close as stdin EOF", () => {
  const input = new PassThrough();
  const signals = new EventEmitter();
  let ended = 0;
  input.on("end", () => { ended++; });
  closeOnSigterm(input, signals as unknown as NodeJS.Process);
  signals.emit("SIGTERM");
  assert.equal(ended, 1);
});

// ---- review finding 5: `reconciled` is an operator action on a stopped, clean service ----
test("reconciled: needs a terminal and the typed word; refused while running, after an unclean end, or with unsettled rows", async (t) => {
  const directory = profile(t);
  writeReconcileFlag(directory, "TEST");
  const io = (answer: string, isTTY = true) => {
    const input = Object.assign(new PassThrough(), { isTTY });
    const output = new PassThrough(); output.resume();
    setImmediate(() => input.end(`${answer}\n`));
    return { input, output };
  };
  await assert.rejects(reconciledCommand(directory, io("reconciled", false)), /OWNER_RECONCILE_REQUIRES_TERMINAL/u);
  await assert.rejects(reconciledCommand(directory, io("yes")), /OWNER_RECONCILE_NOT_CONFIRMED/u);
  for (const [name, pid, code] of [[GATEWAY_RUN_MARKER, process.ppid, /SERVICE_RUNNING/u], [MARKER, process.ppid, /SERVICE_RUNNING/u],
    [GATEWAY_RUN_MARKER, DEAD_PID, /UNCLEAN_MARKER_PRESENT/u], [MARKER, DEAD_PID, /UNCLEAN_MARKER_PRESENT/u]] as const) {
    writeFileSync(join(directory, name), marker(pid), { mode: 0o600 });
    await assert.rejects(reconciledCommand(directory, io("reconciled")), code, `${name} ${pid}`);
    rmSync(join(directory, name));
  }
  const unsettled = profile(t); writeReconcileFlag(unsettled, "TEST"); ledger(unsettled, ["GENERATION_OUTCOME_UNKNOWN"]);
  await assert.rejects(reconciledCommand(unsettled, io("reconciled")), /OWNER_UNSETTLED_GENERATION_OPERATIONS/u);
  assert.equal(flagged(directory), true, "nothing removed so far");
  assert.equal(await reconciledCommand(directory, io("reconciled")), 0);
  assert.equal(flagged(directory), false);
  assert.deepEqual(readdirSync(directory), [], "no aside copy left");
});

test("gateway stop flags only paid work this run: not a start fuse alone, not a child lost before any paid dispatch", async () => {
  const tools = { tools: [{ name: "syntx_test_generate", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } }] };
  const base = { async listTools() { return tools; }, async listResources() { return { resources: [] }; }, async readResource() { return { contents: [] }; }, async close() {} };
  const fused = new RemoteOwnerStdioBridge(async () => ({ ...base, async callTool() { return { content: [] }; } }) as unknown as RemoteOwnerChildPort);
  fused.openPaidCircuitAtStart();
  assert.equal(fused.unsettledPaidWorkThisRun(), false, "start fuse alone: nothing dispatched this run");
  await fused.close();
  const unknown = new RemoteOwnerStdioBridge(async () => ({ ...base, async callTool() { throw new Error("connection lost"); } }) as unknown as RemoteOwnerChildPort);
  assert.match(JSON.stringify(await unknown.callTool("syntx_test_generate", {})), /OUTCOME_UNKNOWN/u);
  assert.equal(unknown.unsettledPaidWorkThisRun(), true, "dispatched paid call with unknown outcome");
  await unknown.close();
  const ok = new RemoteOwnerStdioBridge(async () => ({ ...base, async callTool() { return { content: [] }; } }) as unknown as RemoteOwnerChildPort);
  await ok.callTool("syntx_test_generate", {});
  assert.equal(ok.unsettledPaidWorkThisRun(), false, "dispatched and answered: settled");
  await ok.close();
});

// ---- fuse basics ----
test("clean profile: fuse closed, nothing written", (t) => {
  const directory = profile(t);
  assert.deepEqual(inspectOwnerStartupFuse(directory), { open: false, reasons: [] });
  assert.equal(flagged(directory), false);
});

test("a dead owner's marker opens the fuse and the flag persists across clean starts until acknowledged", (t) => {
  const directory = profile(t);
  writeFileSync(join(directory, MARKER), marker(DEAD_PID), { mode: 0o600 });
  assert.deepEqual(inspectOwnerStartupFuse(directory).reasons, ["OWNER_PREVIOUS_RUN_ENDED_UNCLEANLY", "OWNER_RECONCILE_REQUIRED"]);
  rmSync(join(directory, MARKER));
  assert.deepEqual(inspectOwnerStartupFuse(directory).reasons, ["OWNER_RECONCILE_REQUIRED"]);
  acknowledgeOwnerReconciled(directory);
  assert.deepEqual(inspectOwnerStartupFuse(directory), { open: false, reasons: [] });
});

test("unreadable marker opens the fuse; a live owner's marker does not", (t) => {
  const directory = profile(t);
  writeFileSync(join(directory, MARKER), "garbage", { mode: 0o600 });
  assert.equal(inspectOwnerStartupFuse(directory).reasons.includes("OWNER_PREVIOUS_RUN_MARKER_INVALID"), true);
  const live = profile(t);
  writeFileSync(join(live, MARKER), marker(process.ppid), { mode: 0o600 });
  assert.deepEqual(inspectOwnerStartupFuse(live), { open: false, reasons: [] });
});

test("unsettled ledger rows open the fuse; settled rows do not; unreadable ledger fails closed", (t) => {
  const directory = profile(t);
  ledger(directory, ["SUCCEEDED", "TERMINAL_UNRESOLVED", "REJECTED_NO_COMMIT"]);
  assert.deepEqual(inspectOwnerStartupFuse(directory), { open: false, reasons: [] });
  for (const state of UNSETTLED_GENERATION_STATES) {
    const one = profile(t); ledger(one, [state]);
    assert.deepEqual(inspectOwnerStartupFuse(one).reasons, ["OWNER_UNSETTLED_GENERATION_OPERATIONS"], state);
  }
  const broken = profile(t); writeFileSync(join(broken, "generation.sqlite"), "not a database");
  assert.deepEqual(inspectOwnerStartupFuse(broken).reasons, ["OWNER_STARTUP_LEDGER_UNREADABLE"]);
});

test("the real transaction store schema is read: an empty store counts zero", (t) => {
  const directory = profile(t);
  new SqliteGenerationTransactionStore(join(directory, "generation.sqlite")).close();
  assert.equal(unsettledGenerationOperations(join(directory, "generation.sqlite")), 0);
});

test("gateway bridge with the startup fuse open refuses paid calls before dispatch, serves read-only, reports open", async () => {
  const calls: string[] = [];
  const port = {
    async listTools() { return { tools: [{ name: "syntx_test_read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
      { name: "syntx_test_generate", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } }] }; },
    async listResources() { return { resources: [] }; }, async readResource() { return { contents: [] }; },
    async callTool(name: string) { calls.push(name); return { content: [{ type: "text", text: "ok" }] }; }, async close() {}
  } as unknown as RemoteOwnerChildPort;
  const bridge = new RemoteOwnerStdioBridge(async () => port);
  assert.equal(bridge.paidCircuitIsOpen(), false);
  bridge.openPaidCircuitAtStart();
  try {
    assert.match(JSON.stringify(await bridge.callTool("syntx_test_generate", {})), /OUTCOME_UNKNOWN/u);
    assert.deepEqual(calls, []);
    await bridge.callTool("syntx_test_read", {});
    assert.deepEqual(calls, ["syntx_test_read"]);
    assert.equal(bridge.paidCircuitIsOpen(), true);
  } finally { await bridge.close(); }
});
