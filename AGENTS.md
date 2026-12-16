# Dolphin Website Agent Rules

These local rules apply to this Dolphin Centrifuge Astro website repo.

## Deployment Route (confirmed 2026-07-16)

Quick line: Cloudflare Workers + Pages serves the live site; this repo is the deploy source.

- Live site dolphincentrifuge.com = Cloudflare Pages (project `dolphin-centrifuge-website`)
  + Worker `dolphin-contact-form` + D1 `dolphin-submissions`.
- Deploy route: edit files -> commit -> push. `wrangler` is available for direct
  Workers/Pages operations.
- Netlify was retired. Any Netlify reference in old docs, legacy redo repos, or
  archived reports is historical only - never a deploy target.

## API-First Platform Rule

Quick line: API first, browser second.

For any task with Sanjay that involves an external platform, SaaS dashboard, analytics tool, CRM, email service, Cloudflare, StatCounter, Google service, Google Ads, or similar system:

1. Check whether an official API, CLI, MCP connector, export endpoint, webhook, or SDK exists before using browser/dashboard automation.
2. Check whether safe local credentials, environment variables, or connected tools are already available without exposing secrets.
3. If an API path exists but credentials are missing, offer Sanjay the API path and ask whether he wants to provide or create the needed credential.
4. Use browser automation only when no API path exists, the API cannot answer the task, Sanjay chooses the browser path, or visual/login verification is required.
5. Do not store API keys, passwords, tokens, or secret credentials in this repo, Obsidian, GitHub, or chat.

## Gmail Rule (permanent, added 2026-07-04)

Quick line: Gmail goes through `gmail-helper.mjs`, never through the Codex Desktop Gmail connector.

1. For ANY Gmail task (health check, search, read, labels, drafts), use the local helper:
   `node gmail-helper.mjs profile|search|read|thread|labels|label|create-draft` (see `--help`).
   It uses direct Gmail API access with out-of-repo OAuth tokens under `%APPDATA%\gcloud`.
   For ANY dolphincentrifuge.com mailbox (jkraft@, devans@, sprabhu@, future addresses),
   add `--mailbox EMAIL` - domain-wide-delegated service account, no consent clicks needed.
2. Do NOT build workflows on the Codex Gmail connector. It has a known, recurring
   `codex_apps` session/handshake failure class (see `docs/codex-gmail-connector-diagnostics.md`
   and `GMAIL_HELPER_HANDOFF_CODEX.md`). The connector may be used opportunistically for
   interactive reads, but every scripted/scheduled/multi-step Gmail flow must use the helper.
3. If the connector fails (`token_expired`, `failed to get client`, `MCP startup failed`,
   `wham/apps` errors): do NOT loop on reconnecting Gmail. Restart Codex Desktop once, and
   continue the task via `gmail-helper.mjs`. Never hand a reconnect-click loop back to Sanjay.
4. The helper is drafts-only by design - it has no send command. Do not add one without
   Sanjay's explicit approval.
5. `gmail-helper.mjs` changes only through its own dedicated commits, never inside website content merges.

## Content rules (owner order 2026-11-29, binding on every agent)

The full text is in `LEGACY-BODY-FIDELITY.md` ("STANDING OWNER RULES"). In short: his body text is kept word for word, no paraphrase; nothing is added that his old site (LW.xml, legacy-content) or a recorded owner ruling does not have; no guarantee of any sort except the 6-month mechanical warranty ("6-month mechanical warranty, per the Guarantee of Warranty attached to the proposal"); the word "certified" is not used; hazardous areas only through the line "Centrifuges for hazardous areas. Please read more on this page."; no food claims; no ships; no payback, savings or result promises; no free-work, time, availability or 24/7 promises; no repair prices of any kind (owner ruling 2026-11-30, rule 5 in the file above); service-kit and parts prices stay only as "typical prices, not a quote" with generic size names and no model number beside a price (owner ruling 2026-11-30, rule 6). Check a sentence against his old text before removing it.

## Ship log (added 2026-12-16)

Whenever a change that could move Google or AI visibility goes live (a merged PR, a Cloudflare rule, a Google Business Profile or listing edit), add one line to `src/data/site-changes.mjs` with the live date. The admin dashboard's Search & AI view draws each line as a marker on the Search Console trend and compares equal windows before and after it. The weekly ranking check also copies the Bing AI Performance numbers into `WEEKLY_VISIBILITY` there. Google positions come from Search Console (`/admin/api/seo-trend`), not from browser searches.
