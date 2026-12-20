import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createSignedToken, deriveWorkspaceId, verifySignedToken } from "../../lib/auth";
import { buildAlertMessage, validateAlertTarget } from "../../lib/alerts";
import { PLANS, verifyStripeWebhookSignature } from "../../lib/billing";
import { createSampleBundles } from "../../lib/bundle";
import {
  approveCloudBaseline,
  createWatchdogMonitor,
  deleteCloudBaseline,
  deleteWatchdogMonitor,
  listCloudBaselines,
  listWatchdogMonitors,
  loadCloudBaselineBundle,
  recordWatchdogRun,
  saveCloudBaseline
} from "../../lib/cloud-store";
import { signR2Request } from "../../lib/r2";

describe("alerts validation & formatting", () => {
  it("enforces safe Discord, Slack, and email alert destinations", () => {
    assert.equal(
      validateAlertTarget("discord", "https://discord.com/api/webhooks/123/abc"),
      "https://discord.com/api/webhooks/123/abc"
    );
    assert.equal(
      validateAlertTarget("slack", "https://hooks.slack.com/services/T0/B0/XX"),
      "https://hooks.slack.com/services/T0/B0/XX"
    );
    assert.equal(validateAlertTarget("email", "ops@example.com"), "ops@example.com");

    assert.throws(() => validateAlertTarget("discord", "https://evil.example.com/hook"), /discord\.com/i);
    assert.throws(() => validateAlertTarget("slack", "http://hooks.slack.com/services/1"), /HTTPS/i);
    assert.throws(() => validateAlertTarget("email", "not-an-email"), /valid alert email/i);
  });

  it("builds structured Discord, Slack, and email payloads", () => {
    const msg = buildAlertMessage({
      channel: "discord",
      target: "https://discord.com/api/webhooks/123/abc",
      monitorName: "Prod Site",
      url: "https://example.com",
      score: 72,
      previousScore: 100,
      readiness: "BLOCKED",
      blockers: 1,
      warnings: 1
    });
    assert.match(msg.title, /Prod Site/);
    assert.match(msg.summary, /-28 vs previous 100/);
    assert.ok(Array.isArray(msg.discordBody.embeds));
  });
});

describe("stripe billing & webhook verification", () => {
  it("defines Free, Pro, and Team tiers and validates Stripe HMAC-SHA256 signatures", () => {
    assert.equal(PLANS.free.priceMonthlyUsd, 0);
    assert.equal(PLANS.pro.priceMonthlyUsd, 19);
    assert.equal(PLANS.team.priceMonthlyUsd, 79);

    const secret = "whsec_test_secret_123";
    const payload = JSON.stringify({ type: "checkout.session.completed" });
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", secret).update(`${ts}.${payload}`).digest("hex");

    assert.equal(verifyStripeWebhookSignature(payload, `t=${ts},v1=${sig}`, secret), true);
    assert.equal(verifyStripeWebhookSignature(payload, `t=${ts},v1=${"0".repeat(64)}`, secret), false);
    assert.equal(verifyStripeWebhookSignature(payload, null, secret), false);
  });
});

describe("session auth & Cloudflare R2 SigV4 signing", () => {
  it("signs and verifies session tokens and rejects tampered or expired tokens", () => {
    const wsId = deriveWorkspaceId("Founder@Example.com");
    assert.equal(wsId, deriveWorkspaceId("founder@example.com"));

    const token = createSignedToken(
      { workspaceId: wsId, email: "founder@example.com", name: "Founder", provider: "email", plan: "pro" },
      3600,
      "unit-test-secret-key-12345"
    );
    const verified = verifySignedToken(token, "unit-test-secret-key-12345");
    assert.equal(verified?.workspaceId, wsId);
    assert.equal(verified?.plan, "pro");

    assert.equal(verifySignedToken(`${token}x`, "unit-test-secret-key-12345"), null);
    const expired = createSignedToken(
      { workspaceId: wsId, email: "founder@example.com", name: "Founder", provider: "email", plan: "free" },
      -10,
      "unit-test-secret-key-12345"
    );
    assert.equal(verifySignedToken(expired, "unit-test-secret-key-12345"), null);
  });

  it("produces AWS SigV4 Authorization headers for Cloudflare R2", () => {
    const signed = signR2Request({
      config: {
        accountId: "acc123",
        bucketName: "apppulse-qa-bundles",
        accessKeyId: "AKTEST",
        secretAccessKey: "SKTEST"
      },
      method: "PUT",
      key: "bundles/ws1/demo/main/b1.json",
      body: '{"ok":true}',
      contentType: "application/json",
      now: new Date("2026-04-01T00:00:00Z")
    });
    assert.equal(
      signed.url,
      "https://acc123.r2.cloudflarestorage.com/apppulse-qa-bundles/bundles/ws1/demo/main/b1.json"
    );
    assert.match(signed.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKTEST\/20260401\/auto\/s3\/aws4_request/);
    assert.ok(signed.headers["x-amz-content-sha256"]);
  });
});

describe("cloud baselines & watchdog store (multi-tenant isolation)", () => {
  it("isolates workspaces, archives prior baseline on 1-click approve, and loads bundles for diffing", async () => {
    const wsA = "ws-tenant-a";
    const wsB = "ws-tenant-b";
    const { baseline, candidate } = createSampleBundles();
    const first = await saveCloudBaseline({
      workspaceId: wsA,
      projectName: "demo-app",
      branch: "main",
      bundle: baseline,
      approveImmediately: true
    });
    const second = await saveCloudBaseline({
      workspaceId: wsA,
      projectName: "demo-app",
      branch: "main",
      bundle: candidate,
      approveImmediately: false
    });
    assert.equal(first.status, "approved");
    assert.equal(second.status, "candidate");

    // Tenant B cannot see or approve Tenant A's baselines
    assert.equal((await listCloudBaselines(wsB)).length, 0);
    await assert.rejects(() => approveCloudBaseline(wsB, second.id), /not found/i);

    const loaded = await loadCloudBaselineBundle(wsA, second.id);
    assert.equal(loaded.bundle.targetUrl, candidate.targetUrl);

    const promoted = await approveCloudBaseline(wsA, second.id);
    assert.equal(promoted.status, "approved");

    const all = await listCloudBaselines(wsA);
    const oldItem = all.find(b => b.id === first.id);
    assert.equal(oldItem?.status, "archived");

    await deleteCloudBaseline(wsA, first.id);
    await deleteCloudBaseline(wsA, second.id);

    const monitor = await createWatchdogMonitor({
      workspaceId: wsA,
      name: "Prod",
      url: "https://example.com/",
      intervalHours: 6,
      minScore: 90,
      alertChannel: "none",
      alertTarget: ""
    });
    await recordWatchdogRun({
      monitorId: monitor.id,
      score: 100,
      readiness: "READY",
      blockers: 0,
      warnings: 0,
      alertSent: false,
      alertDetail: "OK",
      summary: "READY (100/100)"
    });
    const tenantAData = await listWatchdogMonitors(wsA);
    const tenantBData = await listWatchdogMonitors(wsB);
    assert.ok(tenantAData.monitors.some(m => m.id === monitor.id && m.lastScore === 100));
    assert.ok(tenantAData.runs.some(r => r.monitorId === monitor.id));
    assert.equal(tenantBData.monitors.length, 0);
    await deleteWatchdogMonitor(wsA, monitor.id);
  });
});
