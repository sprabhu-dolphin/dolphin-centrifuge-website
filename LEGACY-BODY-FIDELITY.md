# Legacy Body Fidelity - Dolphin Centrifuge

**Last updated:** 2026-04-19 by Sanjay / CoWork
**Scope:** Body content of every `.astro` page migrated from the legacy WordPress site
## STANDING OWNER RULES (2026-11-29, they override everything below)

Sanjay's order, which every agent follows: "Take my words only. Do not let any AI created garbage slop be there." This file used to say the opposite for body text (paraphrase allowed, light rewording allowed). That is withdrawn.

1. His body text is kept word for word: paragraphs, headings, lists, table cells, blockquotes, FAQ questions and FAQ answers. No paraphrase, no "light rewording", no merging or splitting of sentences, no modernised units, no corrected typos. If a layout needs a paragraph split, split only at a sentence boundary and change no word.
2. Nothing is added: no claim, number, promise, FAQ item, summary or answer box, "Key Benefits" or "Why Choose Us" block, sales line, call to action in body copy, testimonial, or schema text that his old site (LW.xml, legacy-content) does not have. New text comes only from his dictation or from a recorded owner ruling (the "Settled" entries in the vault note "Website Consistency - Questions for Sanjay", or a commit message that says "owner").
3. Standing liability rules: Dolphin gives no guarantee of any sort except the 6-month mechanical warranty (12-month optional), worded only "6-month mechanical warranty, per the Guarantee of Warranty attached to the proposal"; the site describes no warranty coverage or exclusions. The word "certified" (and certification, certificate) is not used about Dolphin equipment. Hazardous areas are mentioned only through the line "Centrifuges for hazardous areas. Please read more on this page." linking to /explosion-proof-centrifuge/; never Class I, Division, C1D1, C1D2, ATEX, IECEx or "explosion-proof configuration" availability for a Dolphin model. No food, sanitary or human-consumption claims. No sales to ships or vessels (offshore oil and gas platforms are not ships). No payback, ROI or savings promises, no results stated as fact, no free-work offers, no time or availability promises, no 24/7 or unattended promises, no invented customer voices.
4. Before removing or changing any sentence, compare it with LW.xml and legacy-content (ignoring Class 1 / Class I, Div / Division, hyphens, dashes, entities, case). If the sentence is his, it stays.
5. No repair prices on the website (owner ruling 2026-11-30, answering the Chief of staff's question whether the repair prices on the live repair page were still right): "You know what? I don't even know if this needs to be on the website at all. Nobody in the world gives this information. We shouldn't either. Find a way to get this out of the website totally, because this is very confusing and the numbers are way too low as it is." No page, table, FAQ answer, structured data, llms file, data file, tool answer or meta text may state what a repair, rebuild, overhaul, service visit, bowl balancing or inspection costs, including any "recent repair order" amount. This overrides rule 4 for those figures even where they are his old words. Machine prices, rental, sample-test fees and parts prices are not part of this ruling.
6. Service-kit prices and parts prices may stay, only as typical prices with generic size names (owner ruling 2026-11-30). The Chief of staff asked: "Do the service kit prices (1) and the parts prices (2) come off your website too?" His answer: "Both can stay, but keep it with wriggle room, saying these are typical prices, not that somebody can call and say, hey, you quoted this price on the website. Keep it generic. Don't mention model numbers or small, just say small manual clean instead of MAP 103, or medium size self cleaner, or large size self cleaner WHPX 513." Read back as the line "These are typical prices, not a quote." with the column names Small Manual Clean, Medium Size Self-Cleaner and Large Size Self-Cleaner, he answered: "Yes, publish it". So: the line sits as its own plain-text paragraph directly above the service-kit table on /disc-stack-centrifuge/ and above the parts price table on /disc-stack-centrifuge-parts/; those columns carry the three generic names, with no model number beside a price (the electricity table on /disc-stack-centrifuge/ uses the same three names); the agent-written FAQ answer "How much does a typical disc centrifuge wear part cost?" is removed. This overrides rule 4 for those header cells.
7. If anything below conflicts with these rules, these rules win.

---

**Authority:** This document is the source of truth for BODY content fidelity. It supersedes the body-related rows in the "GOLDEN RULE: LEGACY CONTENT ALWAYS WINS" table inside `SEO-AND-STANDARDS.md`.

> **Pair this file with:**
> - `SEO-AND-STANDARDS.md` for SEO-sensitive fields (title, h1, meta, image filenames, alt text)
> - `PAGE_APPEARANCE_LOOK.md` for layout rules
> - `LW.xml` at repo root - the authoritative legacy content database

---

## The split: what is body content, what is not

This file governs **body content**:
- Paragraphs
- Section headings `<h2>`, `<h3>`, `<h4>`
- Bullet and numbered lists
- Tables (data, structure, cell values)
- Blockquotes, callouts
- FAQ content and FAQ schema

This file does NOT govern:
- `<title>` tag - verbatim, see SEO-AND-STANDARDS.md
- `<h1>` heading - verbatim, see SEO-AND-STANDARDS.md
- `<meta name="description">` - verbatim, see SEO-AND-STANDARDS.md
- Image filenames and alt text - see SEO-AND-STANDARDS.md for the current-image rule
- Canonical URL and slug - verbatim, see SEO-AND-STANDARDS.md
- Image captions - verbatim, see SEO-AND-STANDARDS.md

The SEO-sensitive fields above stay verbatim because any change risks search ranking loss. Body content is kept word for word as well (see the standing owner rules above).

---

## The two rules

### Rule 1: COVERAGE (every legacy block must appear on the astro page)

For every element below in `LW.xml` for this slug, a corresponding element must exist on the `.astro` page.

| Legacy element | Must appear on astro | Exact wording required? |
|---|---|---|
| Paragraph | Yes | YES - word for word |
| Section heading (`<h2>`/`<h3>`/`<h4>`) | Yes | YES - word for word |
| Bullet list | Yes (every bullet) | YES - word for word |
| Numbered list | Yes (every item, same order) | YES - word for word |
| Table | Yes (every row, every data cell) | **YES for data cells** - see Rule 1a |
| Image reference | Yes (every image) | Filename verbatim - see SEO-AND-STANDARDS.md |
| Blockquote | Yes | YES - word for word |
| FAQ question | Yes (if legacy has one) | YES - word for word |
| FAQ answer | Yes (if legacy has one) | YES - word for word |

**Coverage miss = P0 fix.** Any legacy paragraph, heading, list item, or table row missing from the astro page is a content deletion. Auditor flags it as P0.

### Rule 1b: TABLE OF CONTENTS IS ALLOWED, BUT MUST NOT BE DUPLICATED

If the legacy page contains a visible in-body `Table Of Contents` block, linked summary list, or similar heading plus anchor list, that TOC coverage must appear on the Astro page.

For this project, the accepted Astro implementation is the standard page TOC rendered through the page `toc` prop and layout TOC component already used across the site. Legacy TOC fidelity is about preserving the TOC content, structure, and order. It does not require pasting the old legacy bullet-list block into the body when the standard Astro TOC can represent it.

A single standard Astro TOC is also allowed when legacy did not have a visible TOC. That standard Astro TOC is not treated as AI contamination. But the TOC must appear only once.

Required:
- Preserve the legacy TOC coverage when it exists.
- Preserve every legacy TOC item in the Astro TOC.
- Preserve the item order from legacy.
- Preserve subsection or nested TOC items when legacy includes them.
- Use the accepted Astro TOC format by default, whether the TOC came from legacy coverage or from the Astro page structure.
- Ensure the final page has only one visible TOC for that content area.

Not allowed:
- Replacing the accepted Astro TOC component with a pasted legacy-looking bullet list or raw body TOC, unless Sanjay explicitly asks for that page-specific exception.
- Keeping the standard Astro TOC and also showing a pasted legacy in-body TOC, sticky TOC, sidebar TOC, or second anchor-list TOC on the same page.
- Adding a second in-body TOC when the page already has a layout TOC.
- Treating "legacy TOC preserved" as satisfied when the page still visibly duplicates navigation.

**Duplicate TOC or wrong TOC format = P0 fix.** The default fix is to keep the accepted single Astro TOC. If legacy had a TOC, update the Astro TOC items so they fully reflect the legacy TOC content and order. If legacy did not have a TOC, the single standard Astro TOC may remain.

### Rule 1a: TABLE DATA IS VERBATIM

Tables are the one body-content exception. Data cell values (numbers, specs, model codes, temperatures) must be **character-exact** to legacy. Why:
- A changed spec value is a factual error
- "1000 RPM" becoming "1,000 rpm" changes a data point
- Removing a blank cell changes table shape

Allowed differences in tables:
- Column order may be reorganized for readability
- Header phrasing may be lightly cleaned
- Hyphens may be styled as `-` (never em-dash, never en-dash)

Not allowed in tables:
- Changing any numeric value
- Adding spec rows not in legacy
- Deleting spec rows from legacy
- "Improving" units (e.g., `F` becoming `degrees F`)

### Rule 2: NO CONTAMINATION (nothing on astro may lack a legacy source)

For every paragraph, bullet, callout, FAQ entry, or major heading on the astro page, there must be a traceable corresponding block in `LW.xml` for this slug.

**Contamination = any content on astro that does NOT have a legacy source.** This is a P0 fix. The auditor removes the offending content, it does not "clean it up".

#### The red list (hard bans)

| Banned | Why |
|---|---|
| FAQ sections when legacy has no FAQ | Past Whole-Agent mistake. AI-generated FAQs were added to every page. These are all P0 removals. |
| "Key Benefits" or "Why Choose Us" lists not in legacy | Marketing fluff invented by AI. Removes trust signal. |
| Added `<a href>` links on plain text that was unlinked in legacy | Alters SEO juice distribution. |
| Added CTA buttons in the middle of body copy | Breaks flow. Legitimate CTAs belong in hero/mid/bottom/sidebar per SEO-AND-STANDARDS.md Section 8. |
| Added stats, percentages, throughput claims, or case numbers | Potentially fabricated data. Legal risk. |
| Added customer testimonials, names, or quotes | Risk of fake attribution. |
| Added schema properties not present in legacy (fake FAQ schema, invented Product specs) | Google penalizes fabricated structured data. |
| "As an expert in centrifuges" or "Our extensive experience" style preamble | AI tell. Sanjay did not write this. |
| Any paragraph that reads like a generic industry overview not tied to this specific page's legacy content | AI filler. |

---

## What IS allowed

These are acceptable edits, because they preserve meaning without adding new information:

1. **Paragraph splitting.** A 300-word wall-of-text legacy paragraph may be split into two or three paragraphs at natural sentence boundaries.
2. **Paragraph merging is not allowed.** Do not merge his paragraphs.
3. **No rewording.** No synonym swaps, no active/passive changes, no tidying of phrasing. His words stay.
4. **Reformatting into lists.** A legacy paragraph that reads "The unit features X, Y, and Z, and also includes A and B" may be reformatted as a bullet list of the same items only if every word is kept in order.
5. **Heading level changes** when the legacy structure is deeply nested and the astro layout benefits from flattening (e.g., `<h4>` -> `<h3>`). Coverage and order must still be preserved.
6. **Preserving legacy typos and quirks.** Do NOT auto-correct spelling, grammar, or punctuation errors in the legacy text. These are deliberate human-writing signals. The auditor will NOT flag them.
7. **Preserving Sanjay's voice.** Legacy pages often have a direct, engineer-to-engineer tone. Keep it. Do not "professionalize" it.

---

## What is NOT allowed

These are P0 fixes when the auditor finds them:

1. **Paraphrasing that changes meaning.** "Removes 95% of solids" becoming "is highly effective at solid removal" drops a data point.
2. **Dropping a sentence because it "seemed redundant".** Redundancy is in the eye of the SEO algorithm. Legacy stays.
3. **Substituting technical terms.** "Disc stack" and "disc stack separator" are not interchangeable. Match legacy's term choice.
4. **Modernizing units or formats.** `1000 rpm` stays as `1000 rpm`, not `1,000 RPM`. `50 C` stays as `50 C`, not `50 degrees C`.
5. **Generating a summary or TL;DR section.** If legacy didn't have one, astro doesn't get one.
6. **Adding section numbering, step numbering, or "Part 1 / Part 2" labels** not in legacy.
7. **Turning passive legacy text into call-to-action marketing copy.** "Available in 200 and 400 sizes" does not become "Choose from our versatile 200 and 400 sizes today!"

---

### Shared-style safety note (critical)

When fixing a body-content visibility problem such as invisible links, disappearing text, or a suspected "font issue", do not solve a single-page problem by changing shared CSS unless that shared change is explicitly approved as GLOBAL.

Default rule:
- Fix the current page locally first.
- Do not broaden one page's repair into a sitewide prose/layout/style rewrite.

Why:
- A shared CSS change can alter already-finished pages that are not part of the current slug.
- This project audits and fixes one page at a time. It must not create regressions on unrelated completed pages.

---

## FAQ section rules (special attention - past failure mode)

The previous migration agent fabricated FAQ sections for pages that had none in legacy. This caused two problems:
1. AI-authored content presented as authoritative centrifuge engineering
2. `FAQPage` schema attached to these fabrications, misleading Google

**New rule, zero exceptions:**

- FAQ section exists on astro **if and only if** the legacy page has visible FAQ content: a real FAQ heading or section plus at least one visible Q/A pair in `LW.xml` or another verified legacy source used for that page.
- If legacy has no FAQ: astro has no FAQ section, no `FAQPage` schema, no hidden `itemprop="mainEntity"` blocks.
- If legacy has an FAQ: every Q and every A must appear on astro (coverage rule). His questions and answers stay word for word; no paraphrase, no invention.
- If the `<rankmath>` field in `LW.xml` shows an error about a missing FAQ schema: that is NOT a permission to fabricate one. Flag to Sanjay.
- A RankMath marker, shortcode, schema hint, or legacy `## FAQ` heading by itself is **not** enough. The FAQ must still have real visible legacy Q/A content.

**Auditor behavior:** If the auditor finds an FAQ section on astro but finds no matching content in `LW.xml`, the report will include the entire FAQ as a P0 DELETE block.

---

## Final-phase grouped triage workflow

For the late-phase migration batches beyond the original Top 100 run:

- Use **10-page fast discovery batches** first.
- The goal of discovery is to find **repeatable defect buckets**, not to restart long deep-audit writeups for every single page.
- After discovery, fix by **grouped defect bucket**, not by scattered slug order.
- One grouped fix pass must stay **one defect family only**. Do not mix FAQ, TOC, CTA, schema, links, image sizing, or alt text cleanup into the same fix pass unless Sanjay explicitly asks for a combined pass.
- A page can still be escalated into a deep audit if Sanjay explicitly asks for one page only, but that is the exception, not the default.

This file's body-content rules still apply in grouped mode. The workflow changes, but the fidelity standards do not.

---

## How the auditor checks this file

When Opus (the auditor) runs on a slug, this file drives the `body_score` (weighted 45% of overall).

**Pass A - Coverage check:**
- Parse LW.xml for this slug into blocks (paragraphs, headings, table rows, list items, FAQ pairs)
- For each legacy block, search the .astro page for a matching block using similarity matching (meaning-based, not character-based)
- Unmatched legacy blocks = P0 "content deletion" items

**Pass B - Contamination check:**
- Parse the .astro page into blocks
- For each astro block, search LW.xml for a legacy source
- Unmatched astro blocks = P0 "AI contamination" items, with the offending content quoted in the report

**Pass C - Red-list check:**
- Specifically scan astro for the banned patterns (FAQ without legacy FAQ, "Why Choose Us", added CTAs, etc.)
- Each red-list hit = P0 with explicit remove instruction

**Scoring:**
- Start at 100
- Subtract 10 per P0 coverage miss
- Subtract 15 per P0 contamination hit
- Subtract 20 per P0 red-list violation
- Subtract 2 per P1 (minor coverage drift, any paraphrase, etc.)
- Floor at 0

**Pass gate:** `body_score >= 90` is required for the page to PASS the overall audit.

---

## Summary in one sentence

Every word that was in the legacy page should be on the astro page, word for word, and no word that wasn't in the legacy page should be on the astro page (zero AI invention).

Founding line (owner ruling 2026-12-13): "In the centrifuge business since 1982. A Michigan corporation since 2002." Schema foundingDate stays 2002 (matches Michigan LARA, entity 800598567, filed 2002-08-12). Never name the country of the 1982 business. Founder experience "since 1986" is a separate, personal claim and stays.

Owner name (owner ruling 2026-12-30): "keep my name only on the articles at the very bottom. But everywhere else in the website, there's no need for my name." Article pages are listed in `src/data/articlePages.ts`; the byline renders once, below the article. No other visible page text, title or meta description names him. The founding line above is unchanged.

Byline wording (owner ruling 2026-12-31): "by Sanjay Prabhu MSME Engineering Manager", only at the bottom of blog posts. Do not use "Owner and Chief Engineer" in visible text there.

Jim Kraft byline (owner ruling 2026-12-31): all six posts credited to him on the old site carry "by Jim Kraft". Target about 10-15% of the blog, with new Jim posts on controls topics. Add his name only to posts he wrote.
