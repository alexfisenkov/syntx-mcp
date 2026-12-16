import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDeploymentArguments, renderDeploymentPlan, systemdQuote, BODY_BYTES } from "./private-owner-plan.mjs";
import { currentTarget, assertTargetCAS, sha256 } from "./private-owner-preflight.mjs";
import { verifyOwnerLocalRelease, compareBuild, originMainFrom, assertExactCleanRelease, assertPreflightUnchanged, OWNER_LOCAL_RELEASE_STATEMENT } from "./private-owner-local-release.mjs";

const args = ["--release", "/opt/syntx/releases/public-0123", "--expected-commit", "a".repeat(40), "--node", "/opt/node24/bin/node",
  "--ffmpeg", "/usr/bin/ffmpeg", "--ffprobe", "/usr/bin/ffprobe", "--vhost", "/etc/nginx/sites-available/example", "--expected-vhost-sha256", "b".repeat(64)];
const environment = { SYNTX_OWNER_MEDIA_PROFILE: "all-supported", SYNTX_MEDIA_FFPROBE_PATH: "/usr/bin/ffprobe", SYNTX_MEDIA_FFMPEG_PATH: "/usr/bin/ffmpeg" };
test("deployment planner is inert by default and confines nginx to namespace plus two exact metadata locations", () => {
  const options = parseDeploymentArguments(args), plan = renderDeploymentPlan(options, environment);
  assert.equal(options.apply, false); assert.equal(options.port, 8860); assert.equal(options.domain, "mcp.example.com");
  assert.equal(plan.config.maxBodyBytes, BODY_BYTES); assert.equal(plan.config.child.environment.SYNTX_STDIO_MAX_BUFFER_BYTES, String(BODY_BYTES));
  assert.equal(plan.config.child.environment.SYNTX_OWNER_AUTH_KEY_FILE, "/var/lib/syntx-mcp/auth.key");
  assert.deepEqual([...plan.nginx.matchAll(/^location ([^{]+)\{/gmu)].map((m) => m[1].trim()), ["^~ /syntx-ai/", "= /.well-known/oauth-authorization-server/syntx-ai", "= /.well-known/oauth-protected-resource/syntx-ai/mcp"]);
  assert.equal((plan.nginx.match(/auth_request off;/gu) ?? []).length, 3); assert.equal((plan.nginx.match(/access_log off;/gu) ?? []).length, 3);
  assert.equal((plan.nginx.match(/proxy_intercept_errors off;/gu) ?? []).length, 3);
  assert.equal((plan.nginx.match(/proxy_pass_request_headers on;/gu) ?? []).length, 3);
  assert.equal((plan.nginx.match(/proxy_set_header Authorization \$http_authorization;/gu) ?? []).length, 3);
  assert.match(plan.nginx, /proxy_set_header X-Forwarded-For "";/u); assert.match(plan.nginx, /client_max_body_size 192M;/u);
  assert.match(plan.unit, /MemoryMax=3G/u); assert.match(plan.unit, /CPUQuota=100%/u); assert.match(plan.unit, /TimeoutStopSec=960/u);
  assert.match(plan.unit, /^WorkingDirectory=\/opt\/syntx\/releases\/public-0123$/mu);
  assert.match(plan.unit, /^ReadWritePaths=\/var\/lib\/syntx-mcp$/mu);
  assert.match(plan.unit, /^KillMode=mixed$/mu); assert.doesNotMatch(plan.unit, /KillMode=control-group/u);
  // A failure burst must not lock the upstream quickly (backoff), but a persistent fault must end in "failed".
  assert.match(plan.unit, /^StartLimitIntervalSec=2h$/mu); assert.match(plan.unit, /^StartLimitBurst=10$/mu);
  assert.match(plan.unit, /^Restart=on-failure$/mu); assert.match(plan.unit, /^RestartSteps=8$/mu); assert.match(plan.unit, /^RestartMaxDelaySec=15min$/mu);
  assert.doesNotMatch(plan.unit, /^RestartMode=direct$/mu);
  assert.match(plan.unit, /User=syntx-mcp/u); assert.match(plan.unit, /ProtectSystem=strict/u); assert.equal(plan.unit.includes("@@"), false);
});
test("deployment arguments reject route/header/command injection, unknown flags and apply without CI receipt", () => {
  for (const tail of [["--domain", "example.com;inject"], ["--base-path", "/"], ["--port", "80"], ["--user", "root;id"],
    ["--expected-unit-sha256", "force"], ["--apply"], ["--unknown", "x"]]) assert.throws(() => parseDeploymentArguments([...args, ...tail]));
  const options = parseDeploymentArguments([...args, "--apply", "--ci-run-url", "https://github.com/alexfisenkov/syntx-mcp/actions/runs/123"]);
  assert.equal(options.apply, true); assert.equal(options.expectedUnitSha256, "absent");
  assert.throws(() => renderDeploymentPlan(options, { ...environment, SYNTX_API_KEY: "not-allowed" }));
  assert.throws(() => renderDeploymentPlan(options, { ...environment, SYNTX_MEDIA_FFMPEG_PATH: "<placeholder>" }));
});
test("systemd quotes trusted paths with spaces/percent/backslashes without interpreting specifiers", () => {
  assert.equal(systemdQuote('/opt/a b/100%/"node"'), '"/opt/a b/100%%/\\"node\\""');
  const options = parseDeploymentArguments(args);
  assert.throws(() => renderDeploymentPlan({ ...options, release: "/opt/a b" }, environment), /DEPLOY_SYSTEMD_PATH_UNSUPPORTED/u);
});
test("deployment CAS rejects drift and symlinks before any writer is reached", () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "syntx-deploy-cas-"));
  try {
    const path = join(directory, "namespace.conf"); assert.equal(currentTarget(path).sha256, "absent"); assertTargetCAS(path, "absent");
    writeFileSync(path, "old\n", { mode: 0o600 }); const old = sha256(readFileSync(path)); assertTargetCAS(path, old);
    writeFileSync(path, "changed\n"); assert.throws(() => assertTargetCAS(path, old), /DEPLOY_TARGET_CHANGED/u);
    const symlink = join(directory, "link.conf"); symlinkSync(path, symlink); assert.throws(() => currentTarget(symlink), /DEPLOY_TARGET_UNSAFE/u);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("owner local release is an explicit mode: exclusive with a CI URL, never on rollback, apply without either still refused", () => {
  assert.equal(parseDeploymentArguments([...args, "--apply", "--owner-local-release"]).ownerLocalRelease, true);
  assert.equal(parseDeploymentArguments(args).ownerLocalRelease, false);
  assert.throws(() => parseDeploymentArguments([...args, "--apply", "--owner-local-release", "--ci-run-url", "https://github.com/alexfisenkov/syntx-mcp/actions/runs/1"]), /DEPLOY_ARGUMENTS_INVALID/u);
  assert.throws(() => parseDeploymentArguments([...args, "--apply"]), /DEPLOY_OWNER_CI_RECEIPT_REQUIRED/u);
  assert.throws(() => parseDeploymentArguments(["--rollback", "/var/backups/syntx-mcp-https/x", "--apply", "--owner-local-release"]), /DEPLOY_ARGUMENTS_INVALID/u);
});

function localRelease(overrides = {}) {
  const work = mkdtempSync(join(realpathSync(tmpdir()), "syntx-local-release-"));
  const release = join(work, "release"); mkdirSync(join(release, "dist", "src"), { recursive: true });
  writeFileSync(join(release, "dist", "src", "a.js"), "export const a = 1;\n");
  const calls = [];
  let clock = Date.parse("2026-12-16T10:00:00Z");
  const clean = "ℹ tests 9\nℹ suites 0\nℹ pass 9\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\n";
  const deps = { workDirectory: work, now: () => new Date(clock += 1000), uidBusy: () => overrides.uidBusy ?? false,
    lsRemote: (release) => { calls.push(["ls-remote", release]); return overrides.origin ?? `${"a".repeat(40)}\trefs/heads/main\n`; },
    spawn: (file, argv) => {
      calls.push([file, ...argv]);
      const outDir = argv[argv.indexOf("--outDir") + 1];
      if (argv.includes("--outDir")) { mkdirSync(join(outDir, "src"), { recursive: true }); writeFileSync(join(outDir, "src", "a.js"), overrides.built ?? "export const a = 1;\n"); writeFileSync(join(outDir, "src", "a.js.map"), "{}"); }
      if (argv.includes("--test")) {
        const destination = argv.find((arg) => arg.startsWith("--test-reporter-destination=")).split("=")[1];
        if (overrides.report !== null) writeFileSync(destination, overrides.report ?? clean);
        // A test may print anything to stdout; it must never be taken for the summary.
        return { status: overrides.testStatus ?? 0, stdout: "ℹ tests 99\nℹ pass 99\nℹ fail 0\n", stderr: "" };
      }
      return { status: overrides.status?.[argv.includes("--noEmit") ? "typecheck" : "build"] ?? 0, stdout: "", stderr: "" };
    } };
  return { work, release, calls, run: () => verifyOwnerLocalRelease({ release, node: "/opt/node24/bin/node", expectedCommit: "a".repeat(40) }, deps) };
}

test("owner local release evidence is produced by the installer: origin/main, three checks, rebuild equals dist, explicit no-CI statement", () => {
  const f = localRelease();
  try {
    const evidence = f.run();
    assert.equal(evidence.statement, "CI не запускался, режим OWNER_LOCAL_RELEASE_20261015");
    assert.equal(evidence.statement, OWNER_LOCAL_RELEASE_STATEMENT);
    assert.equal(evidence.commit, "a".repeat(40)); assert.equal(evidence.origin_main, "a".repeat(40));
    assert.deepEqual(evidence.checks.map((check) => [check.name, check.exit_code]), [["typecheck", 0], ["build", 0], ["tests", 0]]);
    assert.deepEqual(evidence.checks[2].summary, { tests: 9, pass: 9, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
    assert.equal(evidence.build_compared_files, 1); assert.equal(evidence.build_skipped_source_maps, 1);
    assert.equal(JSON.stringify(evidence).includes(f.work), false, "temporary paths stay out of the receipt");
    assert.deepEqual(f.calls[0], ["ls-remote", f.release]);
  } finally { rmSync(f.work, { recursive: true, force: true }); }
});

test("owner local release refuses a commit that is not origin/main before running any check", () => {
  const sha = (c) => c.repeat(40);
  for (const origin of [`${sha("c")}\trefs/heads/main\n`, "",
    // Bait: ls-remote patterns match ref tails, so a branch ending in refs/heads/main is listed first.
    `${sha("a")}\trefs/heads/x/refs/heads/main\n${sha("c")}\trefs/heads/main\n`,
    `${sha("a")}\trefs/heads/x/refs/heads/main\n`,
    `${sha("a")}\trefs/heads/main\n${sha("a")}\trefs/heads/main\n`]) {
    const f = localRelease({ origin });
    try { assert.throws(f.run, /DEPLOY_LOCAL_RELEASE_NOT_ORIGIN_MAIN/u, JSON.stringify(origin)); assert.equal(f.calls.length, 1); }
    finally { rmSync(f.work, { recursive: true, force: true }); }
  }
  assert.equal(originMainFrom(`${sha("c")}\trefs/heads/x/refs/heads/main\n${sha("a")}\trefs/heads/main\n`), sha("a"), "exact ref is picked, not the first line");
});

test("owner local release refuses to start while any process runs as uid 65534", () => {
  const f = localRelease({ uidBusy: true });
  try { assert.throws(f.run, /DEPLOY_LOCAL_RELEASE_UID_BUSY/u); assert.equal(f.calls.length, 0, "nothing runs, not even ls-remote"); }
  finally { rmSync(f.work, { recursive: true, force: true }); }
});

test("owner local release fails closed on a failed check, an unclean or missing summary, or a rebuild that differs from dist", () => {
  const report = (fields) => Object.entries({ tests: 9, pass: 9, fail: 0, cancelled: 0, skipped: 0, todo: 0, ...fields }).map(([k, v]) => `ℹ ${k} ${v}`).join("\n");
  for (const [overrides, code] of [[{ status: { typecheck: 2 } }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u], [{ status: { build: 1 } }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u],
    [{ testStatus: 1 }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u], [{ report: report({ pass: 8, fail: 1 }) }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u],
    [{ report: report({ skipped: 1, pass: 8 }) }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u], [{ report: report({ todo: 1, pass: 8 }) }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u],
    [{ report: report({ cancelled: 1, pass: 8 }) }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u], [{ report: "no summary" }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u],
    [{ report: null }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u], [{ report: report({ tests: 0, pass: 0 }) }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u],
    // Bait inside the report: a test printing a clean summary early; the reporter's own last lines decide.
    [{ report: `${report({})}\n${report({ pass: 8, fail: 1 })}` }, /DEPLOY_LOCAL_RELEASE_CHECK_FAILED/u],
    [{ built: "export const a = 2;\n" }, /DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH/u]]) {
    const f = localRelease(overrides);
    const errors = []; const original = console.error; console.error = (line) => errors.push(String(line));
    try { assert.throws(f.run, code, JSON.stringify(overrides)); } finally { console.error = original; rmSync(f.work, { recursive: true, force: true }); }
    if (code.source.includes("CHECK_FAILED")) assert.match(errors[0], /"local_release_check_failed":"(typecheck|build|tests)","exit_code":/u, "failure names the check and its exit code");
  }
});

test("clean release: tracked change, untracked file or ignored file under src/tests/tools is refused", () => {
  const options = { release: "/r", expectedCommit: "a".repeat(40) };
  const fake = (answers) => (file, argv) => argv.includes("rev-parse") ? answers.head ?? "a".repeat(40)
    : argv.includes("status") ? answers.status ?? "" : answers.ignored ?? "";
  assertExactCleanRelease(options, fake({}));
  for (const answers of [{ head: "b".repeat(40) }, { status: "?? src/extra.ts" }, { ignored: "src/generated.ts" }]) {
    assert.throws(() => assertExactCleanRelease(options, fake(answers)), /DEPLOY_RELEASE_COMMIT_OR_DIRTY_MISMATCH/u, JSON.stringify(answers));
  }
  const calls = []; assertExactCleanRelease(options, (file, argv) => { calls.push(argv.join(" ")); return argv.includes("rev-parse") ? "a".repeat(40) : ""; });
  assert.ok(calls.includes("-C /r ls-files --others --ignored --exclude-standard -- src tests tools"));
});

test("preflight re-read after checks must match: service activity, enablement, listener, vhost, targets and plan", () => {
  const base = { active: true, enabled: true, vhostSha256: "v", listenerPids: [10], plan: { unit: "u", nginx: "n", config: { a: 1 } },
    targets: [{ path: "/etc/x", expected: "e", content: "c" }] };
  assertPreflightUnchanged(base, structuredClone(base));
  for (const change of [{ active: false }, { enabled: false }, { vhostSha256: "w" }, { listenerPids: [11] }, { listenerPids: [] },
    { targets: [{ path: "/etc/x", expected: "f", content: "c" }] }, { plan: { ...base.plan, unit: "u2" } }]) {
    assert.throws(() => assertPreflightUnchanged(base, { ...structuredClone(base), ...change }), /DEPLOY_LOCAL_RELEASE_STATE_CHANGED_DURING_CHECKS/u, JSON.stringify(change));
  }
});

test("rebuild comparison: a file missing from dist fails, source maps are skipped, an empty build is not a pass", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "syntx-build-compare-"));
  try {
    const fresh = join(root, "fresh"), dist = join(root, "dist");
    mkdirSync(fresh); mkdirSync(dist);
    assert.throws(() => compareBuild(fresh, dist), /DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH/u);
    writeFileSync(join(fresh, "x.js.map"), "{\"sources\":[\"/elsewhere\"]}"); writeFileSync(join(dist, "x.js.map"), "{}");
    writeFileSync(join(fresh, "x.js"), "1"); assert.throws(() => compareBuild(fresh, dist), /DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH/u);
    writeFileSync(join(dist, "x.js"), "1"); assert.deepEqual(compareBuild(fresh, dist), { compared: 1, skippedMaps: 1 });
    writeFileSync(join(dist, "stale.js"), "old"); assert.throws(() => compareBuild(fresh, dist), /DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH/u, "extra file in dist");
    rmSync(join(dist, "stale.js")); writeFileSync(join(dist, "only-map.js.map"), "{}"); assert.deepEqual(compareBuild(fresh, dist).compared, 1, "maps excluded on both sides");
    symlinkSync(join(dist, "x.js"), join(fresh, "link.js")); assert.throws(() => compareBuild(fresh, dist), /DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH/u, "symlink is never compared as content");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
