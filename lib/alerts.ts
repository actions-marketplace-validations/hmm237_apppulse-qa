export type AlertChannel = "none" | "discord" | "slack" | "email";

export interface WatchdogAlertPayload {
  channel: AlertChannel;
  target: string;
  monitorName: string;
  url: string;
  score: number;
  previousScore: number | null;
  readiness: string;
  blockers: number;
  warnings: number;
  appBaseUrl?: string;
  resendApiKey?: string;
  resendFrom?: string;
}

export function validateAlertTarget(channel: AlertChannel, rawTarget: string): string {
  const target = rawTarget.trim();
  if (channel === "none") return "";
  if (!target) throw new Error(`Enter a destination for ${channel} alerts.`);

  if (channel === "email") {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target) || target.length > 200) {
      throw new Error("Enter a valid alert email address.");
    }
    return target;
  }

  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    throw new Error(`Enter a valid HTTPS ${channel} webhook URL.`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Webhook URL must use HTTPS.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (channel === "discord" && host !== "discord.com" && host !== "discordapp.com" && !host.endsWith(".discord.com")) {
    throw new Error("Discord webhook must use a discord.com HTTPS URL.");
  }
  if (channel === "slack" && host !== "hooks.slack.com") {
    throw new Error("Slack webhook must use hooks.slack.com.");
  }
  return parsed.toString();
}

export function buildAlertMessage(payload: WatchdogAlertPayload): {
  title: string;
  summary: string;
  discordBody: Record<string, unknown>;
  slackBody: Record<string, unknown>;
  emailHtml: string;
} {
  const deltaText =
    payload.previousScore !== null
      ? ` (${payload.score - payload.previousScore >= 0 ? "+" : ""}${payload.score - payload.previousScore} vs previous ${payload.previousScore})`
      : "";
  const title = `AppPulse QA Alert: ${payload.monitorName} — ${payload.readiness} (${payload.score}/100)`;
  const summary = `Target: ${payload.url}\nScore: ${payload.score}/100${deltaText}\nFindings: ${payload.blockers} blocker(s), ${payload.warnings} warning(s)`;
  const dashboardUrl = payload.appBaseUrl ?? "https://tanhk-apppulse-qa.vercel.app";

  const color = payload.blockers > 0 ? 0xc0392b : 0xd48806;
  const discordBody = {
    username: "AppPulse QA Watchdog",
    embeds: [
      {
        title,
        description: `${summary}\n\n[Open AppPulse QA](${dashboardUrl})`,
        color,
        timestamp: new Date().toISOString()
      }
    ]
  };

  const slackBody = {
    text: `${title}\n${summary}\nDashboard: ${dashboardUrl}`
  };

  const emailHtml = `
    <div style="font-family:system-ui,sans-serif;max-width:560px">
      <h2>${title}</h2>
      <p><strong>Target:</strong> ${payload.url}</p>
      <p><strong>Score:</strong> ${payload.score}/100${deltaText}</p>
      <p><strong>Findings:</strong> ${payload.blockers} blocker(s), ${payload.warnings} warning(s)</p>
      <p><a href="${dashboardUrl}">Open AppPulse QA Dashboard</a></p>
    </div>
  `.trim();

  return { title, summary, discordBody, slackBody, emailHtml };
}

export async function dispatchWatchdogAlert(
  payload: WatchdogAlertPayload
): Promise<{ ok: boolean; detail: string }> {
  if (payload.channel === "none") {
    return { ok: false, detail: "No alert channel configured." };
  }
  const safeTarget = validateAlertTarget(payload.channel, payload.target);
  const formatted = buildAlertMessage(payload);

  if (payload.channel === "discord") {
    const res = await fetch(safeTarget, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formatted.discordBody)
    });
    return res.ok
      ? { ok: true, detail: "Discord alert delivered." }
      : { ok: false, detail: `Discord webhook returned HTTP ${res.status}.` };
  }

  if (payload.channel === "slack") {
    const res = await fetch(safeTarget, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formatted.slackBody)
    });
    return res.ok
      ? { ok: true, detail: "Slack alert delivered." }
      : { ok: false, detail: `Slack webhook returned HTTP ${res.status}.` };
  }

  if (payload.channel === "email") {
    const apiKey = payload.resendApiKey ?? process.env.RESEND_API_KEY;
    if (!apiKey) {
      return { ok: false, detail: "RESEND_API_KEY is not configured; email alert skipped." };
    }
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: payload.resendFrom ?? process.env.RESEND_FROM ?? "AppPulse QA <alerts@apppulse.dev>",
        to: [safeTarget],
        subject: formatted.title,
        html: formatted.emailHtml
      })
    });
    return res.ok
      ? { ok: true, detail: "Email alert delivered via Resend." }
      : { ok: false, detail: `Resend API returned HTTP ${res.status}.` };
  }

  return { ok: false, detail: "Unsupported alert channel." };
}
