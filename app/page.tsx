import { AuditClient } from "./audit-client";

const REPO_URL = "https://github.com/hmm237/apppulse-qa";

export default function HomePage() {
  return (
    <div className="min-h-screen flex flex-col">
      <header className="topbar">
        <div className="mx-auto max-w-5xl px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="brand-mark" aria-hidden="true">A</span>
            <div>
              <p className="font-bold text-lg tracking-tight text-white leading-tight">
                AppPulse <span className="text-[#a5adff]">QA</span>
              </p>
              <p className="text-xs text-[#b7c3db]">
                Open-source zero-install web quality gate
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold px-2.5 py-1 rounded-full bg-[#24304b] text-[#cfd9ee] hover:text-white transition-colors"
            >
              GitHub ↗
            </a>
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-[#24304b] text-[#cfd9ee]">
              MIT · v0.2.0
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl px-5 py-8 flex-1">
        <section className="mb-6">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-[#182339]">
            Audit any web app in seconds.
          </h1>
          <p className="mt-2 text-[#59667c] max-w-2xl">
            Paste a public HTTPS URL or drop an HTML build to check leaked secrets, security headers,
            mobile readiness, and accessibility basics—then copy a ready-to-paste{" "}
            <strong className="text-[#182339]">AI Fix Prompt</strong> or{" "}
            <strong className="text-[#182339]">BRIEF.md</strong>.
          </p>
        </section>

        <AuditClient />
      </main>

      <footer className="border-t border-[#dee5f0] bg-white">
        <div className="mx-auto max-w-5xl px-5 py-4 text-xs text-[#59667c] flex flex-wrap justify-between gap-2">
          <span>Static non-executing audit · Secrets are redacted before display or export.</span>
          <span>
            Includes BYO Playwright CLI &amp; GitHub Action ·{" "}
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-[#182339]"
            >
              GitHub Repository
            </a>
          </span>
        </div>
      </footer>
    </div>
  );
}
