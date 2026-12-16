import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acknowledgeOwnerReconciled, inspectOwnerStartupFuse, RECONCILE_REQUIRED_FILENAME, UNSETTLED_GENERATION_STATES, unsettledGenerationOperations } from "../src/runtime/owner-startup-fuse.js";
import { RemoteOwnerStdioBridge, type RemoteOwnerChildPort } from "../src/runtime/remote-owner-stdio-bridge.js";
import { SqliteGenerationTransactionStore } from "../src/storage/sqlite-generation-transaction-store.js";

const MARKER = ".syntx-owner-generation.lock";
const DEAD_PID = 2_000_000_000;   // above any pid_max: never a live process
const marker = (pid: number) => `pid=${pid}\ninstance=00000000-0000-4000-8000-000000000000\n`;

function profile(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "syntx-startup-fuse-"));
  const directory = join(root, "profile"); mkdirSync(directory, { mode: 0o700 }); chmodSync(directory, 0o700);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return directory;
}
function ledger(directory: string, states: string[]): void {
  const database = new DatabaseSync(join(directory, "generation.sqlite"));
  database.exec("CREATE TABLE generation_operations (kind TEXT NOT NULL, state TEXT NOT NULL)");
  const insert = database.prepare("INSERT INTO generation_operations (kind, state) VALUES ('generation', ?)");
  for (const state of states) insert.run(state);
  database.close();
}

test("clean profile: fuse closed, nothing written", (t) => {
  const directory = profile(t);
  assert.deepEqual(inspectOwnerStartupFuse(directory), { open: false, reasons: [] });
  assert.equal(existsSync(join(directory, RECONCILE_REQUIRED_FILENAME)), false);
});

test("a dead owner's marker opens the fuse and persists it across later clean starts until the operator acknowledges", (t) => {
  const directory = profile(t);
  writeFileSync(join(directory, MARKER), marker(DEAD_PID), { mode: 0o600 });
  const first = inspectOwnerStartupFuse(directory);
  assert.equal(first.open, true);
  assert.deepEqual(first.reasons, ["OWNER_PREVIOUS_RUN_ENDED_UNCLEANLY", "OWNER_RECONCILE_REQUIRED"]);
  rmSync(join(directory, MARKER));   // the next owner reclaimed it and later stopped cleanly
  assert.deepEqual(inspectOwnerStartupFuse(directory).reasons, ["OWNER_RECONCILE_REQUIRED"], "a clean restart alone does not close it");
  acknowledgeOwnerReconciled(directory);
  assert.deepEqual(inspectOwnerStartupFuse(directory), { open: false, reasons: [] });
});

test("an unreadable marker opens the fuse; a live owner's marker does not (the child refuses to start anyway)", (t) => {
  const directory = profile(t);
  writeFileSync(join(directory, MARKER), "garbage", { mode: 0o600 });
  assert.equal(inspectOwnerStartupFuse(directory).reasons.includes("OWNER_PREVIOUS_RUN_MARKER_INVALID"), true);
  const live = profile(t);
  writeFileSync(join(live, MARKER), marker(process.ppid), { mode: 0o600 });
  assert.deepEqual(inspectOwnerStartupFuse(live), { open: false, reasons: [] });
});

test("unsettled ledger rows keep the fuse open and block the acknowledgement; settled rows do not", (t) => {
  const directory = profile(t);
  ledger(directory, ["SUCCEEDED", "TERMINAL_UNRESOLVED", "REJECTED_NO_COMMIT"]);
  assert.deepEqual(inspectOwnerStartupFuse(directory), { open: false, reasons: [] });
  for (const state of UNSETTLED_GENERATION_STATES) {
    const one = profile(t); ledger(one, [state]);
    assert.deepEqual(inspectOwnerStartupFuse(one).reasons, ["OWNER_UNSETTLED_GENERATION_OPERATIONS"], state);
    assert.throws(() => acknowledgeOwnerReconciled(one), /OWNER_UNSETTLED_GENERATION_OPERATIONS/u);
  }
  const broken = profile(t); writeFileSync(join(broken, "generation.sqlite"), "not a database");
  assert.deepEqual(inspectOwnerStartupFuse(broken).reasons, ["OWNER_STARTUP_LEDGER_UNREADABLE"], "unreadable ledger fails closed");
});

test("the real transaction store schema is read: an empty store counts zero", (t) => {
  const directory = profile(t);
  const store = new SqliteGenerationTransactionStore(join(directory, "generation.sqlite"));
  store.close();
  assert.equal(unsettledGenerationOperations(join(directory, "generation.sqlite")), 0);
});

test("bridge with the startup fuse open refuses paid calls before dispatch and still serves read-only reconciliation", async () => {
  const calls: string[] = [];
  const port: RemoteOwnerChildPort = {
    async listTools() { return { tools: [{ name: "syntx_test_read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
      { name: "syntx_test_generate", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } }] }; },
    async listResources() { return { resources: [] }; }, async readResource() { return { contents: [] }; },
    async callTool(name) { calls.push(name); return { content: [{ type: "text", text: "ok" }] }; }, async close() {}
  } as RemoteOwnerChildPort;
  const bridge = new RemoteOwnerStdioBridge(async () => port);
  bridge.openPaidCircuitAtStart();
  try {
    assert.match(JSON.stringify(await bridge.callTool("syntx_test_generate", {})), /OUTCOME_UNKNOWN/u);
    assert.deepEqual(calls, [], "the paid call never reached the child");
    await bridge.callTool("syntx_test_read", {});
    assert.deepEqual(calls, ["syntx_test_read"]);
  } finally { await bridge.close(); }
});
