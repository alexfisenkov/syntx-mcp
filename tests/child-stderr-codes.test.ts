import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { CHILD_DIAGNOSTIC_PREFIXES, relayChildStderrCodes } from "../src/runtime/child-stderr-codes.js";
import { remoteOwnerFailureDiagnostic, stableCodesIn } from "../src/transports/failure-diagnostic.js";

const P = CHILD_DIAGNOSTIC_PREFIXES[0]!;

test("only UPPER_SNAKE codes with an underscore are taken from a line", () => {
  assert.deepEqual(stableCodesIn("Error: open /var/lib/x/auth.key EACCES OWNER_GENERATION_PROFILE_ALREADY_RUNNING token=AbC_dEf SYNTX_OWNER_AUTH_KEY_FILE=/p"),
    ["OWNER_GENERATION_PROFILE_ALREADY_RUNNING", "SYNTX_OWNER_AUTH_KEY_FILE"]);
  assert.deepEqual(stableCodesIn("a_B_C lower_case EACCES X_ Y__Z"), []);
});

test("codes come only from lines with a known diagnostic prefix; any other line is drained and dropped", async () => {
  const stream = new PassThrough();
  const log: string[] = [];
  const relay = relayChildStderrCodes(stream, (line) => log.push(line));
  stream.write("Error: /secret/path value=hunter2 SOME_INNOCENT_LOOKING_CODE\n");
  stream.write(`  ${P}INDENTED_IS_NOT_A_PREFIX\n`);
  stream.write(`${P.slice(0, 10)}`);
  stream.write(`${P.slice(10)}name=Error reason=OWNER_GENERATION_PROFILE_ALREADY_RUNNING\n`);
  for (let i = 0; i < 20; i++) stream.write(`${P}reason=CODE_${i}_X\n`);
  stream.end(`${P}reason=LAST_PARTIAL_CODE`);
  await relay.settled(1000);
  const codes = relay.codes();
  assert.equal(codes.includes("SOME_INNOCENT_LOOKING_CODE"), false, "unprefixed line ignored");
  assert.equal(codes.includes("INDENTED_IS_NOT_A_PREFIX"), false);
  assert.equal(codes.length, 16, "capped at 16 distinct codes");
  assert.equal(codes.at(-1), "LAST_PARTIAL_CODE", "a final line without newline still counts");
  assert.equal(codes.includes("OWNER_GENERATION_PROFILE_ALREADY_RUNNING"), false, "oldest dropped once more than 16 are seen");
  relay.report("REMOTE_OWNER_CHILD_START_FAILED");
  assert.equal(log.length, 1);
  assert.match(log[0]!, /^REMOTE_OWNER_CHILD_START_FAILED child_codes=[A-Z0-9_,]+$/u);
  for (const leaked of ["/secret", "hunter2", "value", "name=", "reason="]) assert.equal(log[0]!.includes(leaked), false, leaked);
});

test("report: 'none' without codes; onlyIfCodes stays silent; a missing stream settles at once", async () => {
  const log: string[] = [];
  const relay = relayChildStderrCodes(undefined, (line) => log.push(line));
  await relay.settled(5_000);
  relay.report("REMOTE_OWNER_CHILD_EXITED", true);
  relay.report("REMOTE_OWNER_CHILD_START_FAILED");
  assert.deepEqual(log, ["REMOTE_OWNER_CHILD_START_FAILED child_codes=none"]);
});

test("failure diagnostic follows the first error of an AggregateError (profile startup cleanup wraps the reason)", () => {
  const wrapped = new AggregateError([new Error("OWNER_GENERATION_PROFILE_ALREADY_RUNNING"), new Error("cleanup /x")], "Private owner auth profile startup cleanup failed.");
  assert.equal(remoteOwnerFailureDiagnostic(wrapped), "name=AggregateError <- name=Error reason=OWNER_GENERATION_PROFILE_ALREADY_RUNNING");
});
