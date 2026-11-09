# Email Swipe Kit

Sign a dedicated Gmail up to as many D2C brands as you like. Every email that lands there is
screenshotted, transcribed, broken down by Claude (what it is, why it works, a reusable template,
a version for **your** brand) and filed in Notion, where you can find it by brand, email type,
journey stage, tactic, offer or category. Each brand's send cadence is tracked (welcome series on
D0, D1, D3…), and every email's HTML is kept so you can code your own emails from the best ones.

Runs on Cloudflare (Workers, Workflows, R2, Browser Rendering), Claude (Batch API) and Notion.
Nothing here is specific to one brand: **everything about your brand lives in `brand/brand.md`.**

---

## What you need

| Thing | Notes |
|---|---|
| Cloudflare account | Workers Paid plan recommended (Workflows + Browser Rendering limits). |
| Anthropic API key | platform.claude.com → API keys. |
| Notion workspace | You'll create an internal integration and one hub page. Free plan works (screenshots are kept under its 5 MB upload limit). |
| A Gmail account | A new one, used only for signing up to brands. |
| Node 20+ | For wrangler and the setup scripts. |

## Setup (about 30 minutes)

### 1. Tell it about your brand: `brand/brand.md`

This is the only file that knows anything about you. Claude reads it with every email.

- **Header:** `brand_name`, `time_zone` (an IANA zone like `Australia/Sydney`: Day #, send times
  and weekdays use it), `language` (how breakdowns are written, e.g. `US English`) and
  `strip_em_dashes` (house style for copy written for you).
- **Body:** replace every `[FILL IN: …]`: what you sell, where, proof you can quote, standing
  offers, who buys, your email programme today, what has worked and flopped, and the rules for
  anything written for you (claims and compliance, voice, approvals).

`brand/brand.example.md` is a filled-in example for a fictional coffee brand. Check yours with:

```bash
npm install
npm run brand:check
```

### 2. Keys: `.env`

```bash
cp .env.example .env
```

Put your `ANTHROPIC_API_KEY` in it, generate `INGEST_KEY` (`openssl rand -hex 24`) and
`VIEW_SIGNING_KEY` (`openssl rand -hex 32`), and leave `NOTION_TOKEN` for the next step.
`.env` is git-ignored; never commit it.

### 3. Notion

1. Go to notion.so/profile/integrations → **New integration** → Internal, your workspace.
   Capabilities: read, update and insert content. Copy the secret into `.env` as `NOTION_TOKEN`.
2. Create a page for the swipe file (e.g. "Email Swipe File"). On it: **•••** → **Connections** →
   add your integration.
3. Copy the page's id (the 32 characters at the end of its URL) and run:

```bash
npm run notion:setup -- --parent <page id>
```

That builds the **Brands** and **Emails** databases (relation, rollups, every select option) and
writes their ids into `wrangler.jsonc`. Then add the views below (see "Notion views").

### 4. Cloudflare

```bash
npx wrangler login
npx wrangler r2 bucket create email-swipe
npx wrangler deploy
```

The first deploy prints the worker URL (`https://email-swipe.<you>.workers.dev`). Put it in
`wrangler.jsonc` as `PUBLIC_URL`, then:

```bash
bash setup-secrets.sh
npx wrangler deploy
```

Check it: opening `<PUBLIC_URL>/health` should show `{"ok": true}`.

### 5. Gmail

1. Signed in as the swipe Gmail, open script.google.com → **New project**, name it "Swipe bridge",
   and paste in `gmail-bridge/Code.gs` (replace everything).
2. ⚙️ **Project Settings → Script properties**: add `WORKER_URL` (your `PUBLIC_URL`) and
   `INGEST_KEY` (from `.env`).
3. Pick **setup** in the function dropdown and press **Run**. Google warns that the app is
   unverified because it's your own script: **Review permissions** → choose the account →
   **Advanced** → **Go to Swipe bridge (unsafe)** → tick **Select all** if shown → **Allow**.
4. The log should say `Trigger set: sync() every 5 minutes.` Optional: run **backfill** to send up to
   a year of older mail. **stop** removes the trigger.

The script searches **all mail** (Inbox tabs incl. Promotions, archived, Spam), skips sent mail,
drafts and Trash, and only ever adds a **Swipe** label. It never deletes, sends or replies.

### 6. Try it

Sign up to one brand. Within ~5 minutes the email gets the **Swipe** label; its Notion page appears
once Claude's batch finishes (usually minutes). Without Gmail, file a saved email
(Gmail: ⋮ → Download message) with `bash submit.sh some-email.eml`.

Tips: use plus-addresses (`you+brandname@gmail.com`) to see exactly which sign-up each email came
from; sign up through the brand's pop-up so you get its real welcome flow; confirm double opt-ins
(they arrive in Notion as 🔗 Opt-in with the confirm link on the page).

---

## What you get

**Each email page:** the big idea and why it works, the full screenshot beside the analysis (at a
glance, subject-line formula, hook, section-by-section structure, persuasion levers, weak spots,
design), a **reusable template** (subject formulas + block by block, with example lines written for
your brand), lines worth swiping, a **"<your brand> version"**, the full transcript (including text
that only exists inside images), the HTML, and links to the original. Tick **⭐ Swipe** on the best.

**Pipeline** column: ✅ Analysed · 🖼️ Text only (screenshot failed) · 🔁 Resend (same copy re-sent,
linked to the original, subject change noted; no AI cost) · 🔗 Opt-in (no AI cost) · ⚠️ Failed
(error on the page; re-run with `/reprocess`). Google account mail is ignored.

### Cadence and funnel tracking

Every email gets **Day #** (days since Day 0 in your time zone), **Brand email #** and **Gap (hrs)**.
Day 0 is the brand's **Signed up** date if you fill it in, else its first email. Each brand page has a
**📈 Email funnel** section, rebuilt after every new email: a summary ("Welcome series: 5 emails over
10 days: D0, D1, D3, D6, D10 · about 3.9 a week · usually Tue & Fri ~9 am") and a table of every email
in order with a link to its code. The Brands columns **Welcome series**, **Emails / week**,
**Campaigns / week**, **Median gap (days)** and **Usual send time** hold the same numbers. Anything you
write on a brand page stays. After editing **Signed up** dates, run `/refresh` (below).

### The HTML library (for coding your own emails)

Every email's HTML is kept exactly as it arrived: attached on its Notion page (🧱 HTML source, plus
the **HTML** column), linked per row in the brand's funnel table, and mirrored locally:

```bash
npm run library                 # new + changed only; --brand <domain>, --force, --prune, --out <dir>
```

```
swipe-library/
  INDEX.md        every brand, plus every email by type / journey stage / ⭐
  index.json      the same as data
  <brand domain>/
    brand.md      what they sell, cadence, welcome series, the funnel in order
    2026-11-09_0902_welcome-to-the-crew/
      email.html  the real code
      screenshot.jpg
      breakdown.md
      meta.json
```

When building an email, point your coding assistant at the matching folders in `INDEX.md`.

---

## Notion views

`notion:setup` makes the databases; views can't be created through Notion's public API, so add these
by hand (or ask Claude Code with the Notion connector to "create the views in the README"):

| Database | View | Type | Settings |
|---|---|---|---|
| Emails | Swipe wall | Gallery | Sort Received ↓ · filter Pipeline is ✅ Analysed or 🖼️ Text only · card preview: Page cover · quick filters Brand, Email type, Journey stage, Tactics, Category, Offer type, ⭐ Swipe |
| Emails | By brand | Board | Group by Brand · sort Received ↑ |
| Emails | By type | Board | Group by Email type · sort Received ↓ |
| Emails | Welcome flows | Table | Filter Journey stage is Welcome series or Confirmation / Transactional · group by Brand · sort Received ↑ · show Day #, Gap (hrs), Brand email #, Weekday, Offer, Angle |
| Emails | Cadence | Timeline | By Received · group by Brand |
| Emails | Offers | Gallery | Filter Offer type is not None/empty · sort Received ↓ |
| Emails | ⭐ Swipes | Gallery | Filter ⭐ Swipe is checked |
| Emails | Calendar | Calendar | By Received |
| Brands | All brands | Table | Sort Email count ↓ · show Category, What they sell, Email count, Welcome series, Emails / week, Campaigns / week, Median gap, Usual send time, First/Last email, Signed up |

---

## Commands

```bash
npm run brand:check                      # what Claude will be told about your brand; lists [FILL IN]s
npm test                                 # offline checks (parsing, text, cadence, prompt)
npm test -- <folder of .eml files>       # ...and parse a folder of saved emails
npm run check                            # typecheck
npx wrangler deploy                      # after any change to src/, agents/ or brand/
bash setup-secrets.sh                    # push .env secrets
bash submit.sh some-email.eml            # file one saved email without Gmail
npm run library                          # pull every email's HTML + breakdown locally
npx wrangler tail                        # live logs
```

Worker endpoints (all POSTs, `/status` and `/file` need `Authorization: Bearer <INGEST_KEY>`):

```bash
# Re-run breakdowns (e.g. after changing the prompt or brand.md), replacing the old pages:
curl -X POST "$PUBLIC_URL/reprocess" -H "Authorization: Bearer $INGEST_KEY" \
  -H "Content-Type: application/json" -d '{"ids":["<Gmail ID from the page>"]}'

# Rebuild Day # / gaps / funnel tables for every brand (or {"brandIds":["<brand page id>"]}):
curl -X POST "$PUBLIC_URL/refresh" -H "Authorization: Bearer $INGEST_KEY" \
  -H "Content-Type: application/json" -d '{}'

# Status of one email:
curl "$PUBLIC_URL/status?id=<Gmail ID>" -H "Authorization: Bearer $INGEST_KEY"
```

## Changing what it does

| To change | Edit | Then |
|---|---|---|
| Anything about your brand, voice, rules, time zone | `brand/brand.md` | `npm run brand:check`, deploy, `/reprocess` old emails if wanted |
| The analysis prompt, model, effort | `agents/breakdown.md` (settings at the top) | deploy |
| The lists (email types, stages, tactics, offer types, categories), ESP detection, screenshot sizes, resend window, skipped senders, batch polling | `agents/settings.json` | for new list options run `npm run notion:setup -- --sync-options`; deploy |
| The Notion schema | `scripts/setup-notion.mjs` | — |

Model: `claude-opus-5-5` at medium effort through the Batch API by default; switch to
`claude-sonnet-5-5` in `agents/breakdown.md` if volume gets high.

## Costs

- **Claude:** one call per email (screenshots + text in, a few thousand tokens out). Opus through the
  Batch API is roughly US$0.04–0.10 per email; Sonnet about half. Resends and opt-ins cost nothing. Each
  page shows its **AI cost**. If a batch hasn't finished after 24 hours (rare), the email falls back to a
  direct call at full price.
- **Cloudflare:** Browser Rendering ~10 s per email, Workflows, R2 storage (tiny).

## How it works

```
Swipe Gmail ──(Apps Script, every 5 min)──► POST /ingest (raw email) ──► R2 raw/<gmailId>.eml
                                                    │
                                     Workflow per email (durable, retries each step)
   parse MIME → already filed? → skip account mail → brand (find/create) →
   opt-in? (file with confirm link, no AI) → resend? (same copy as an earlier email, no AI) →
   screenshot in headless Chrome (Browser Rendering) → brand history from Notion →
   Claude breakdown (Batch API, structured JSON) → Notion page (screenshot, cover, .html) →
   fill brand details → re-number the brand's emails + rebuild its funnel
```

| Path | What |
|---|---|
| `brand/brand.md` | **Your brand inputs** (the only brand-specific file) |
| `agents/breakdown.md` · `agents/settings.json` | The prompt + model · the lists and pipeline settings |
| `src/workflow.ts` | The per-email pipeline |
| `src/index.ts` | HTTP routes (`/ingest`, `/pending`, `/reprocess`, `/refresh`, `/status`, `/view`, `/html`, `/file`) |
| `src/breakdown.ts` · `src/claude.ts` | The Claude request + JSON schema · transport (direct / Batch API) |
| `src/notion.ts` · `src/cadence.ts` | Notion pages, brand funnel, numbering · the cadence maths |
| `src/mime.ts` · `src/text.ts` · `src/render.ts` · `src/brand.ts` | Email parsing · text/date helpers · screenshots · brand find-or-create |
| `gmail-bridge/Code.gs` | The Apps Script for the swipe Gmail |
| `scripts/` | `setup-notion.mjs`, `pull-library.mjs`, `brand-check.ts` |

## Gotchas

- Notion's API rejects formulas that read through a relation, so **Day #**, **Brand email #** and
  **Gap (hrs)** are numbers the worker fills, re-numbering a brand's emails after each new one (so
  out-of-order arrivals and backfills correct themselves).
- Screenshots stay under 5 MB (very long emails are captured at 1x and cut at 16,000 px; Claude sees up
  to 8 tiles). Emails over 5 MB of HTML skip the Notion attachment; the links and local copy still work.
- Brands are keyed by sender root domain (`e.brand.com` → `brand.com`); brands sending from a shared
  domain (klaviyomail.com, substack.com…) are keyed by display name.
- Images load when an email is screenshotted, which counts as an open: the inbox looks engaged, so
  brands keep emailing it.
- Cadence is only as complete as the inbox: emails that never arrived (or predate the bridge and weren't
  backfilled) aren't counted. Emails / week stays blank until a brand has a week of history.
- Claude's Batch API is usually minutes but can be slow on busy days; emails just appear later.
