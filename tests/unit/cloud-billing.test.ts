import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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
  recordWatchdogRun,
  saveCloudBaseline
} from "../../lib/cloud-store";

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

describe("cloud baselines & watchdog store (preview adapter)", () => {
  it("saves candidates, archives prior baseline on 1-click approve, and tracks watchdog runs", async () => {
    const { baseline, candidate } = createSampleBundles();
    const first = await saveCloudBaseline({
      projectName: "demo-app",
      branch: "main",
      bundle: baseline,
      approveImmediately: true
    });
    const second = await saveCloudBaseline({
      projectName: "demo-app",
      branch: "main",
      bundle: candidate,
      approveImmediately: false
    });
    assert.equal(first.status, "approved");
    assert.equal(second.status, "candidate");

    const promoted = await approveCloudBaseline(second.id);
    assert.equal(promoted.status, "approved");

    const all = await listCloudBaselines();
    const oldItem = all.find(b => b.id === first.id);
    assert.equal(oldItem?.status, "archived");

    await deleteCloudBaseline(first.id);
    await deleteCloudBaseline(second.id);

    const monitor = await createWatchdogMonitor({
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
    const { monitors, runs } = await listWatchdogMonitors();
    assert.ok(monitors.some(m => m.id === monitor.id && m.lastScore === 100));
    assert.ok(runs.some(r => r.monitorId === monitor.id));
    await deleteWatchdogMonitor(monitor.id);
  });
});
