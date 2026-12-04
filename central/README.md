# Central

Staff page: https://dolphincentrifuge.com/central/

## Hosted service

Central's production answer engine runs in the Cloudflare Worker and Durable Object queue named dolphin-central. Questions use the private dolphin-central-knowledge D1 database (eastern North America) and the existing authenticated Claude API account. Neither the laptop nor the NAS is involved in serving a cloud answer. The public website serves only the application shell.

The seven private source files are CENTRIFUGE_BRAIN.md, CENTRIFUGE_SKILLS.md, CENTRIFUGE_WIKI.json, SITE_KNOWLEDGE.json, TECHNICAL_CATALOG.json, SANJAY_WRITING_STYLE.md, and SANJAY_WORDING_LIBRARY.json. A versioned private database archive preserves the full files as gzip/base64 chunks (sourceArchiveEncoding in the release metadata); its search index supplies selected factual passages. Writing examples are separate from factual citations, and historical factual slots remain masked. No source archives, credentials, or customer records belong in Git, public assets, or a public bucket. The public WebMCP catalog continues to use only published product information.

Staff access uses the existing shared password, signed twelve-hour HttpOnly/Secure/SameSite cookies, origin checks, login throttling, and session-scoped question results. It is staff access, not a customer account. Future customer access needs a separately authorized view. Central and descendants are registered noindex and excluded from sitemaps; authentication provides privacy.

The model receives only selected private passages and supplied customer context. It has no browser, email, filesystem, inventory, or external tools. Claude API processing is a cloud service, not offline processing. No email is sent. Responses include supporting sources and staff follow-ups for missing facts. Quotes, inventory and private project decisions are never inferred from old examples.

Cloud alarms run queued questions, update progress, remove the original question/context on completion, and expire results after thirty minutes. Staff-submitted feedback is saved in the private cloud database, survives question expiry, and is not automatically promoted into factual knowledge. Apply workers/central/0001-feedback.sql to the named knowledge database before deploying this route. The browser keeps conversation history in memory only. New inquiries are read from the existing dolphin-submissions database with staff authentication; the initial list defaults to U.S. forms. Reconnecting customer context is pasted by staff.

## Knowledge updates

central/publish-knowledge.mjs reads the approved seven-file source directory supplied by CENTRAL_KNOWLEDGE_ROOT (the NAS is only an update source). It uploads a new private release, verifies the indexed passage count and all seven archived file hashes, then switches the active release. Previous releases stay available. An interrupted publication never replaces the active release. Credentials are consumed from the existing Cloudflare environment without printing them. Publication records go under the existing private local Central runtime folder.

The old local agent remains as a compatibility owner console until retired. In cloud mode its claim operation receives no jobs. The hosted application works independently of that console and the Dolphin Central Windows task. The encrypted local credential record can still be used to recover staff access; it is not needed by Hudson's browser.

## Deploy and verify

Run the website build and Central tests, then the Worker dry run with workers/central/wrangler.jsonc. The Worker requires the existing authentication secrets plus ANTHROPIC_API_KEY, the two explicitly named D1 bindings, CLOUD_ENABLED=true, and CENTRAL_MODEL. Deploy the Worker only after a verified active knowledge release exists. Publish the website through master and verify the exact source commit. Confirm unauthorized requests are rejected, a signed-in real answer completes with hosting=cloud, and it still completes with the local engine stopped.

## Library Central (Ask Central in the Drawing Catalog)

The Drawing Catalog page has an "Ask Central" panel for staff maintenance questions. It uses this same Worker, queue, knowledge release and model: `ask` with `mode: "library"` runs `central/library-answer.mjs` (manual notes first, machine-model discipline, safety cautions, an honest "not covered", internal part numbers shown only when the cited note holds them; numbers of part-number shape that are in no note are flagged). The library's LAN origins (`LIBRARY_ORIGINS` in `workers/central/index.mjs`) call the Worker directly with CORS; their login returns the same signed twelve-hour session as a bearer token instead of a cookie, and they reach only the login, session, health, ask, result and feedback routes (not inquiries). The panel code lives in the catalog pipeline (`work\ask-central.js`).

## Search cost (search index, 2026-12-03)

A knowledge search does not run the FTS5 `MATCH ... ORDER BY bm25` query when the active release has a search index. That query read every passage holding any query word, 32k to 51k D1 rows a search, and Central's searches used up the account's free 5M-rows-a-day allowance on 2026-12-03. `central/search-index.mjs` builds the index at publish time with SQLite's own FTS5 tokenizer. For every term and passage kind, it stores every passage holding the term with its exact bm25 inputs (the term's idf and the passage's term-frequency part, columns weighted 3/2/1 as in the query). It goes in `knowledge_postings` (release, bucket, part, content), about 1,070 rows for 20k passages, recorded under `knowledge_meta` key `search:<release>`.

The Worker (`workers/central/knowledge.mjs`) maps query words to index terms with `central/stem.mjs`, a port of FTS5's porter stemmer that matches SQLite on every word of the corpus. It reads one index row per query word, sums the contributions, and fetches the best passages by rowid. On a local copy of release 6f305aedaa700967e8f4, 100 test searches returned the same passages in the same order, at about 100 rows read each instead of about 18k. BM25 statistics are the active release's own; on the live table the FTS5 query also counted older releases' passages.

`publish-knowledge.mjs` uploads the index before switching a new release active. Run against an already-active release that has no index, it adds the index and exits. The passage count comes from the upload itself (no `count(*)` scan). Test batches run on a local copy (Miniflare D1), never on the live database.

## Daily D1 shares (2026-12-04)

The Cloudflare free plan gives the whole account 5,000,000 D1 rows read, 100,000 rows written and 100,000 Worker requests a day (UTC). The email tracker and the forms share them, so Central keeps to fixed shares:

- **No full-text fallback.** The Worker searches only through the search index. A release without one answers "Central's search is being prepared" after reading the two meta rows that say so.
- **Reads: 1,500,000 rows a UTC day.** Every D1 query the Worker makes goes through `workers/central/meter.mjs`, which adds D1's own `meta.rows_read` to a per-day record in the Durable Object's storage and refuses the next query at the share. People asking get one plain line until 00:00 UTC (7 PM Eastern). `/central/api/health` shows the day's count (`d1Today`).
- **Publishing: 40,000 rows written and 1,000,000 rows read a UTC day.** Before writing, `publish-knowledge.mjs` publishes the release into a throwaway local D1 (`central/local-d1.mjs`) and counts every step's rows read and written (`--plan` prints the count and stops). It then writes to Cloudflare step by step, records D1's own per-statement counts in `%LOCALAPPDATA%\Dolphin\Central\cloud-publish\write-ledger.json`, and stops before a step that would take the day past either share. The same command continues after 00:00 UTC. A full publish of release 6f305aedaa700967e8f4 (20,416 passages) writes 23,933 rows, of which the search index is 2,145; Cloudflare counted 21,782 for the same publish without the index on 2026-12-03.
  The local count of writes matches Cloudflare; its count of reads does not. Cloudflare also counts the full-text table's own reads while it inserts, which the local engine does not: on 2026-12-03 the two full publishes read 325,269 and 1,291,677 rows in Cloudflare, mostly in the insert steps, which read 1 row each on a local copy. So a step's reads are never planned below a quarter more than the largest step the live database has taken (`_largestStep` in the ledger), and the share counts the real figures as they come back. The check for a rowid clash between releases writes its bounds into the statement: with bound parameters the full-text table reads every row of every release.
- **Requests.** The local agent (`central/agent.mjs`) checks the Worker every 10 minutes while the Worker answers in the cloud, instead of every 6 seconds (14,400 requests a day). After a failed call it waits 12 s, 24 s, 48 s ... doubling up to 10 minutes, and goes back to normal on the first success (`central/agent-schedule.mjs`); a failing Worker costs about 150 calls a day instead of about 15,800.

Old releases stay in the database; nothing deletes them.
