import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsxCli = path.join(projectRoot, "node_modules", "tsx", "dist", "cli.mjs");
const allTestFiles = [
  "google-auth.test.ts",
  "index.test.ts",
  "quiz.test.ts",
  "e2e-simulation.test.ts",
  "multi-quiz.test.ts",
  "subscription.test.ts",
  "kurs-qobiq.test.ts",
  "kk1-quiz.test.ts",
  "kk2-quiz.test.ts",
  "kk3-quiz.test.ts",
  "kk4-quiz.test.ts",
  "kk5-quiz.test.ts",
  "i3-quiz.test.ts",
  "i4-quiz.test.ts",
  "russian-quiz.test.ts",
  "smart-pause-welcome.test.ts",
  "phase2-storage.test.ts",
  "firestore.test.ts",
  "admin-auth-tracking.test.ts",
  "ak1-quiz.test.ts",
  "d1-quiz.test.ts",
  "d6-quiz.test.ts",
  "dh-quiz.test.ts",
  "t-quiz.test.ts",
  "ok-quiz.test.ts",
  "group-size.test.ts",
  "group-registry.test.ts",
  "admin-modules.test.ts",
  "timer-safety.test.ts",
  "kurs-text-clean.test.ts",
  "private-early-advance.test.ts",
  "multi-course.test.ts",
  "results-analytics.test.ts",
  "student-stats.test.ts",
  "admin-phase5-bff.test.ts",
  "phase6-cohorts-admin.test.ts",
  "vip-public-access.test.ts",
  "audit-fixes.test.ts",
  "phase7-upgrades.test.ts",
];
const requested = process.argv.slice(2);
const testFiles = requested.length ? requested : allTestFiles;
if (testFiles.some((name) => !allTestFiles.includes(name))) {
  throw new Error("Unknown test file requested");
}

for (const testFile of testFiles) {
  const result = spawnSync(process.execPath, [tsxCli, path.join(projectRoot, "test", testFile)], {
    cwd: projectRoot,
    env: { ...process.env, NODE_ENV: "test", FIRESTORE_LOCAL_ENABLED: "false" },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
