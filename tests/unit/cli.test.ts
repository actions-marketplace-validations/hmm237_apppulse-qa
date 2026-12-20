import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SAMPLE_FAILING_HTML } from "../../lib/audit";
import { createSampleBundles } from "../../lib/bundle";

const REPO_ROOT = resolve(process.cwd());
const CLI_PATH = join(REPO_ROOT, "bin", "apppulse-cli.ts");

describe("apppulse-cli", () => {
  it("runs static audit on local HTML, writes outputs, redacts secrets, and exits 1 on blockers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "apppulse-cli-static-"));
    try {
      const htmlPath = join(dir, "sample.html");
      const outPath = join(dir, "report.json");
      const briefPath = join(dir, "BRIEF.md");
      const promptPath = join(dir, "fix.txt");
      await writeFile(htmlPath, SAMPLE_FAILING_HTML, "utf8");

      const proc = spawnSync(
        process.execPath,
        ["--import", "tsx", CLI_PATH, "static", htmlPath, "--out", outPath, "--brief", briefPath, "--prompt", promptPath],
        { cwd: REPO_ROOT, encoding: "utf8" }
      );

      assert.equal(proc.status, 1, `Expected exit 1 on blockers, got ${proc.status}: ${proc.stderr}`);
      const reportJson = await readFile(outPath, "utf8");
      const briefMd = await readFile(briefPath, "utf8");
      const promptTxt = await readFile(promptPath, "utf8");

      assert.equal(reportJson.includes("sk-proj-SYNTHETIC"), false);
      assert.equal(briefMd.includes("sk-proj-SYNTHETIC"), false);
      assert.equal(promptTxt.includes("sk-proj-SYNTHETIC"), false);

      const report = JSON.parse(reportJson) as { readiness: string };
      assert.equal(report.readiness, "BLOCKED");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("compares baseline and candidate bundles, writes diff JSON, and exits 1 on REGRESSION", async () => {
    const dir = await mkdtemp(join(tmpdir(), "apppulse-cli-compare-"));
    try {
      const { baseline, candidate } = createSampleBundles();
      const basePath = join(dir, "baseline.json");
      const candPath = join(dir, "candidate.json");
      const outPath = join(dir, "diff.json");
      await writeFile(basePath, JSON.stringify(baseline), "utf8");
      await writeFile(candPath, JSON.stringify(candidate), "utf8");

      const proc = spawnSync(
        process.execPath,
        ["--import", "tsx", CLI_PATH, "compare", basePath, candPath, "--out", outPath],
        { cwd: REPO_ROOT, encoding: "utf8" }
      );

      assert.equal(proc.status, 1, `Expected exit 1 on REGRESSION, got ${proc.status}: ${proc.stderr}`);
      const diff = JSON.parse(await readFile(outPath, "utf8")) as { verdict: string };
      assert.equal(diff.verdict, "REGRESSION");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
