import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chownSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { deploymentError } from "./private-owner-plan.mjs";

/**
 * Owner local release (rule OWNER_LOCAL_RELEASE_20261015): no GitHub CI receipt exists, so the installer
 * itself proves the exact commit. Evidence is produced here, never accepted from the operator:
 * the release commit must equal origin/main right now, and fixed checks run on the release tree now.
 */
export const OWNER_LOCAL_RELEASE_MODE = "OWNER_LOCAL_RELEASE_20261015";
export const OWNER_LOCAL_RELEASE_STATEMENT = `CI не запускался, режим ${OWNER_LOCAL_RELEASE_MODE}`;
const TSC = ["--max-old-space-size=4096", "node_modules/typescript/bin/tsc", "-p", "tsconfig.json"];
const TESTS = ["deploy/private-owner.test.mjs", "deploy/private-owner-health-readiness.test.mjs",
  "tests/public-source-package-manifest.test.mjs", "dist/tests/remote-owner-https-startup.test.js",
  // Kernel profile lease: fcntl semantics are proven on the target OS, not only on the developer machine.
  "dist/tests/owner-profile-kernel-lease.test.js", "dist/tests/owner-startup-fuse.test.js"];
const UNPRIVILEGED = { uid: 65534, gid: 65534 };
const CHECK_TIMEOUT_S = 1200;
const SUMMARY_FIELDS = ["tests", "pass", "fail", "cancelled", "skipped", "todo"];

export function localReleaseChecks(buildDirectory, summaryFile) {
  return [
    { name: "typecheck", args: [...TSC, "--noEmit"] },
    { name: "build", args: [...TSC, "--outDir", buildDirectory] },
    // The summary goes to its own file. Test stdout is copied there too, so a test may print a fake summary early;
    // counts come from the last matching lines, which the reporter writes after every test has finished.
    { name: "tests", args: ["--test", "--test-reporter=spec", `--test-reporter-destination=${summaryFile}`, "--test-concurrency=1", ...TESTS] }
  ];
}

/** origin/main by exact ref name: ls-remote patterns match ref tails, so a branch "x/refs/heads/main" also matches. */
export function originMainFrom(output) {
  const lines = output.split("\n").map((line) => line.split("\t")).filter((fields) => fields[1] === "refs/heads/main");
  if (lines.length !== 1 || !/^[a-f0-9]{40}$/u.test(lines[0][0])) deploymentError("DEPLOY_LOCAL_RELEASE_NOT_ORIGIN_MAIN");
  return lines[0][0];
}
function defaultLsRemote(release) {
  return execFileSync("git", ["-C", release, "ls-remote", "origin", "refs/heads/main"], { encoding: "utf8", timeout: 60_000,
    env: { PATH: "/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0", LANG: "C" }, stdio: ["ignore", "pipe", "pipe"] });
}

/** Exact commit, no tracked change, no untracked file, and no ignored file where sources live (it would compile into both builds). */
export function assertExactCleanRelease(options, run) {
  if (run("git", ["-C", options.release, "rev-parse", "HEAD"]) !== options.expectedCommit ||
      run("git", ["-C", options.release, "status", "--porcelain", "--untracked-files=all"]) ||
      run("git", ["-C", options.release, "ls-files", "--others", "--ignored", "--exclude-standard", "--", "src", "tests", "tools"])) deploymentError("DEPLOY_RELEASE_COMMIT_OR_DIRTY_MISMATCH");
}

const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
function files(root, directory = root) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name), stat = lstatSync(path);
    if (stat.isDirectory()) return files(root, path);
    if (!stat.isFile()) deploymentError("DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH");   // symlink, fifo, device: never compared as content
    return [relative(root, path)];
  });
}
/** Fresh build and shipped dist must hold the same paths with the same bytes. Source maps embed the build location: skipped on both sides. */
export function compareBuild(freshDirectory, distDirectory) {
  const fresh = files(freshDirectory), shipped = files(distDirectory);
  const code = (list) => list.filter((path) => !path.endsWith(".map")).sort();
  const freshCode = code(fresh), shippedCode = code(shipped);
  if (freshCode.length === 0 || JSON.stringify(freshCode) !== JSON.stringify(shippedCode)) deploymentError("DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH");
  for (const path of freshCode) if (sha(join(distDirectory, path)) !== sha(join(freshDirectory, path))) deploymentError("DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH");
  return { compared: freshCode.length, skippedMaps: fresh.length - freshCode.length };
}

export function testSummary(text) {
  const summary = {};
  for (const field of SUMMARY_FIELDS) {
    const all = [...text.matchAll(new RegExp(`^ℹ ${field} (\\d+)$`, "gmu"))];
    summary[field] = all.length ? Number(all[all.length - 1][1]) : NaN;
  }
  return summary;
}
const summaryClean = (s) => s.pass > 0 && s.tests === s.pass && ["fail", "cancelled", "skipped", "todo"].every((field) => s[field] === 0);

/** timeout(1) leads its own process group and signals the whole group, so children of a hung check die too. */
function defaultSpawn(file, args, options) {
  return spawnSync("/usr/bin/timeout", ["--kill-after=30", String(CHECK_TIMEOUT_S), file, ...args],
    { ...options, ...UNPRIVILEGED, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}
function failCheck(record, output) {
  const tail = output.split("\n").slice(-40).join("\n");
  console.error(JSON.stringify({ local_release_check_failed: record.name, exit_code: record.exit_code, summary: record.summary }));
  console.error(tail);
  deploymentError("DEPLOY_LOCAL_RELEASE_CHECK_FAILED");
}

/** Any process already running as uid 65534 (a check left after Ctrl-C, or another service) could touch the work tree. */
function defaultUidBusy() {
  const result = spawnSync("pgrep", ["-u", String(UNPRIVILEGED.uid)], { encoding: "utf8", timeout: 10_000 });
  if (result.status === 1) return false;
  if (result.status === 0) return true;
  deploymentError("DEPLOY_LOCAL_RELEASE_UID_CHECK_FAILED");
}

export function verifyOwnerLocalRelease(options, deps = {}) {
  const spawn = deps.spawn ?? defaultSpawn, now = deps.now ?? (() => new Date());
  if ((deps.uidBusy ?? defaultUidBusy)()) deploymentError("DEPLOY_LOCAL_RELEASE_UID_BUSY");
  const originMain = originMainFrom((deps.lsRemote ?? defaultLsRemote)(options.release));
  if (originMain !== options.expectedCommit) deploymentError("DEPLOY_LOCAL_RELEASE_NOT_ORIGIN_MAIN");
  const originCheckedAt = now().toISOString();
  const work = deps.workDirectory ?? mkdtempSync("/var/tmp/syntx-local-release-");
  try {
    if (!deps.workDirectory) chownSync(work, UNPRIVILEGED.uid, UNPRIVILEGED.gid);
    const build = join(work, "build"), summaryFile = join(work, "tests-summary.txt");
    const environment = { PATH: "/usr/bin:/bin", HOME: work, TMPDIR: work, LANG: "C", NODE_ENV: "test",
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" };
    const checks = [];
    for (const check of localReleaseChecks(build, summaryFile)) {
      const started = now();
      const result = spawn(options.node, check.args, { cwd: options.release, env: environment });
      let output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
      const record = { name: check.name, command: ["node", ...check.args.map((arg) => arg.replace(work, "<temporary>"))].join(" "),
        exit_code: result.status, started_at: started.toISOString(), duration_ms: now() - started };
      checks.push(record);
      if (check.name === "tests") {
        const report = existsSync(summaryFile) ? readFileSync(summaryFile, "utf8") : "";
        output = `${report}\n${output}`;
        record.summary = testSummary(report);
        if (!summaryClean(record.summary)) failCheck(record, output);
      }
      if (result.status !== 0) failCheck(record, output);
    }
    const buildComparison = compareBuild(build, join(options.release, "dist"));
    return { mode: OWNER_LOCAL_RELEASE_MODE, statement: OWNER_LOCAL_RELEASE_STATEMENT, commit: options.expectedCommit,
      origin_main: originMain, origin_main_checked_at: originCheckedAt, checks_ran_as: "uid 65534 (read-only release tree)",
      checks, build_compared_files: buildComparison.compared, build_skipped_source_maps: buildComparison.skippedMaps,
      finished_at: now().toISOString() };
  } finally { if (!deps.workDirectory) rmSync(work, { recursive: true, force: true }); }
}

/**
 * Checks take minutes: the service, port and targets seen by the first preflight must still hold after them.
 * The second preflight re-runs every CAS (target hashes equal --expected-*), so equal expected values mean equal current hashes.
 */
export function assertPreflightUnchanged(before, after) {
  const view = (p) => JSON.stringify({ active: p.active, enabled: p.enabled, vhost: p.vhostSha256, listener: p.listenerPids,
    targets: p.targets.map((target) => [target.path, target.expected, sha256Of(target.content)]),
    unit: p.plan.unit, nginx: p.plan.nginx, config: p.plan.config });
  if (view(before) !== view(after)) deploymentError("DEPLOY_LOCAL_RELEASE_STATE_CHANGED_DURING_CHECKS");
}
const sha256Of = (content) => createHash("sha256").update(content).digest("hex");
