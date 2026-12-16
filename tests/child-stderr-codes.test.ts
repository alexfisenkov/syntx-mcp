import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { relayChildStderrCodes } from "../src/runtime/child-stderr-codes.js";
import { remoteOwnerFailureDiagnostic, stableCodesIn } from "../src/transports/failure-diagnostic.js";

test("only UPPER_SNAKE codes with an underscore are taken from free text", () => {
  assert.deepEqual(stableCodesIn("Error: open /var/lib/x/auth.key EACCES OWNER_GENERATION_PROFILE_ALREADY_RUNNING token=AbC_dEf SYNTX_OWNER_AUTH_KEY_FILE=/p"),
    ["OWNER_GENERATION_PROFILE_ALREADY_RUNNING", "SYNTX_OWNER_AUTH_KEY_FILE"]);
  assert.deepEqual(stableCodesIn("a_B_C lower_case EACCES X_ Y__Z"), []);
});

test("child stderr relay keeps the last 16 distinct codes across chunk borders and logs no free text", async () => {
  const stream = new PassThrough();
  const log: string[] = [];
  const relay = relayChildStderrCodes(stream, (line) => log.push(line));
  stream.write("Error: /secret/path value=hunter2 FIRST_CO");
  stream.write("DE_ONE\nnoise\n");
  for (let i = 0; i < 20; i++) stream.write(`CODE_${i}_X\n`);
  stream.write("CODE_19_X again\n");
  stream.end("LAST_PARTIAL_CODE");
  await relay.settled(1000);
  const codes = relay.codes();
  assert.equal(codes.length, 16);
  assert.equal(codes.at(-1), "LAST_PARTIAL_CODE");
  assert.equal(codes.includes("FIRST_CODE_ONE"), false, "oldest dropped once more than 16 are seen");
  assert.equal(codes.filter((code) => code === "CODE_19_X").length, 1);
  relay.report("REMOTE_OWNER_CHILD_START_FAILED");
  assert.equal(log.length, 1);
  assert.match(log[0]!, /^REMOTE_OWNER_CHILD_START_FAILED child_codes=[A-Z0-9_,]+$/u);
  for (const leaked of ["/secret", "hunter2", "value", "noise"]) assert.equal(log[0]!.includes(leaked), false, leaked);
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
