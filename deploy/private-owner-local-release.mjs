import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chownSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
  "tests/public-source-package-manifest.test.mjs", "dist/tests/remote-owner-https-startup.test.js"];
const UNPRIVILEGED = { uid: 65534, gid: 65534 };

export function localReleaseChecks(buildDirectory) {
  return [
    { name: "typecheck", args: [...TSC, "--noEmit"] },
    { name: "build", args: [...TSC, "--outDir", buildDirectory] },
    // spec reporter explicitly: the pass/fail counts below are parsed from its summary lines.
    { name: "tests", args: ["--test", "--test-reporter=spec", "--test-concurrency=1", ...TESTS] }
  ];
}

const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
function files(root, directory = root) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
    ? files(root, join(directory, entry.name)) : [relative(root, join(directory, entry.name))]);
}
/** Fresh build must equal the shipped dist byte for byte. Source maps embed the build location and are skipped. */
export function compareBuild(freshDirectory, distDirectory) {
  let compared = 0, skippedMaps = 0;
  for (const path of files(freshDirectory)) {
    if (path.endsWith(".map")) { skippedMaps++; continue; }
    const shipped = join(distDirectory, path);
    if (!existsSync(shipped) || sha(shipped) !== sha(join(freshDirectory, path))) deploymentError("DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH");
    compared++;
  }
  if (compared === 0) deploymentError("DEPLOY_LOCAL_RELEASE_BUILD_MISMATCH");
  return { compared, skippedMaps };
}

const count = (output, label) => Number((output.match(new RegExp(`^ℹ ${label} (\\d+)$`, "mu")) ?? [])[1] ?? NaN);
function defaultSpawn(file, args, options) {
  return spawnSync(file, args, { ...options, ...UNPRIVILEGED, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 20 * 60_000 });
}

export function verifyOwnerLocalRelease(options, deps = {}) {
  const run = deps.run, spawn = deps.spawn ?? defaultSpawn, now = deps.now ?? (() => new Date());
  const originLine = run("git", ["-C", options.release, "ls-remote", "origin", "refs/heads/main"]);
  const originMain = originLine.split(/\s+/u)[0];
  if (!/^[a-f0-9]{40}$/u.test(originMain) || originMain !== options.expectedCommit) deploymentError("DEPLOY_LOCAL_RELEASE_NOT_ORIGIN_MAIN");
  const originCheckedAt = now().toISOString();
  const work = deps.workDirectory ?? mkdtempSync("/var/tmp/syntx-local-release-");
  try {
    if (!deps.workDirectory) chownSync(work, UNPRIVILEGED.uid, UNPRIVILEGED.gid);
    const build = join(work, "build");
    const environment = { PATH: "/usr/bin:/bin", HOME: work, TMPDIR: work, LANG: "C", NODE_ENV: "test",
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" };
    const checks = [];
    for (const check of localReleaseChecks(build)) {
      const started = now();
      const result = spawn(options.node, check.args, { cwd: options.release, env: environment });
      const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
      const record = { name: check.name, command: ["node", ...check.args.map((arg) => arg === build ? "<temporary>" : arg)].join(" "),
        exit_code: result.status, started_at: started.toISOString(), duration_ms: now() - started };
      if (check.name === "tests") Object.assign(record, { pass: count(output, "pass"), fail: count(output, "fail") });
      checks.push(record);
      if (result.status !== 0 || (check.name === "tests" && (record.fail !== 0 || !(record.pass > 0)))) deploymentError("DEPLOY_LOCAL_RELEASE_CHECK_FAILED");
    }
    const buildComparison = compareBuild(build, join(options.release, "dist"));
    return { mode: OWNER_LOCAL_RELEASE_MODE, statement: OWNER_LOCAL_RELEASE_STATEMENT, commit: options.expectedCommit,
      origin_main: originMain, origin_main_checked_at: originCheckedAt, checks_ran_as: "uid 65534 (read-only release tree)",
      checks, build_compared_files: buildComparison.compared, build_skipped_source_maps: buildComparison.skippedMaps,
      finished_at: now().toISOString() };
  } finally { if (!deps.workDirectory) rmSync(work, { recursive: true, force: true }); }
}
