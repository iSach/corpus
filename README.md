# Corpus

<p align="center">
  <img src="docs/assets/corpus-mark.svg" width="460" alt="Corpus — your research library">
</p>

<p align="center">
  <a href="https://github.com/iSach/corpus/actions/workflows/test.yml"><img src="https://github.com/iSach/corpus/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="https://github.com/iSach/corpus/releases"><img src="https://img.shields.io/github/v/release/iSach/corpus?display_name=tag" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/iSach/corpus" alt="MIT License"></a>
  <a href="https://www.python.org/"><img src="https://img.shields.io/badge/python-3.10%2B-3776AB?logo=python&amp;logoColor=white" alt="Python 3.10+"></a>
  <a href="#production-deployment"><img src="https://img.shields.io/badge/deployment-self--hosted-252525" alt="Self-hosted"></a>
</p>

Corpus is an invite-only, self-hosted research library for collecting, organizing, searching, and reviewing academic papers. Capture metadata from a DOI, arXiv, a conference page or a publisher's page, add notes, tags, scores, and artifact links, cache PDFs for page-aware full-text search, and export a library you control.

Organize papers around your own projects with configurable fields. Corpus works for literature reviews, research planning, and ongoing technical reading; it makes no assumptions about your discipline or workflow.

![Corpus library view](docs/assets/corpus-library.png)

## Highlights

- DOI and arXiv metadata lookup, plus links to PDFs, code, data, slides, and other artifacts.
- Fast title/author search, multi-project capture, bulk link lookup, and a browser bookmark button for adding papers from open tabs.
- Research topics with editable descriptions, tags, review states, numeric scores, facets, and saved smart lists.
- Fast SQLite FTS5 search across titles, authors, abstracts, notes, tags, and extracted PDF text.
- Boolean query language with score and year filters, sorting, and page-numbered PDF results.
- Background PDF caching and extraction, provenance for imported papers, and near-duplicate detection.
- An approval Inbox for automatic discoveries, with approve/dismiss, undo, topic filters, and a separate reading status.
- Optional Claude reviews: contribution summaries and per-topic relevance for new discoveries, on your Claude subscription or an API key, paced to stay within usage limits.
- JSON, CSV, and BibTeX export, a bounded read-only SQL console, and REST and MCP access for agents.
- One FastAPI process and SQLite database. No frontend build step; external services are optional.
- Optional daily arXiv watch in GitHub Actions; define private topic queries and send matches to the Inbox through the protected ingest API.
- Administrator-managed invitations and private accounts, each with a separate library and PDF cache. Share projects or your entire library with another member for read-only browsing.
- Native passkey sign-in, including iCloud Keychain, with automatic sign-in attempts after registration and a password fallback.

Corpus is released under the [MIT License](LICENSE). The bundled fonts retain their respective SIL Open Font License notices in `static/fonts/`.

## Run locally

Corpus expects Python 3.10 or newer. From the repository root:

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python run.py
```

The default bind is `127.0.0.1:8000`. The first normal start creates `data/corpus.sqlite3`, the PDF cache directory, a generated ingest token at `data/ingest-token`, and, when no `CORPUS_PASSWORD` is supplied, a generated login password in `data/initial-credentials.json` with mode `0600`. Read that password once, store it in a password manager, and remove the credentials file when it is no longer needed:

```sh
jq -r .password data/initial-credentials.json
rm data/initial-credentials.json
```

New libraries start with a single `Unfiled` field. Use **Topics** in the app to add research areas and keep a full research brief with each one. Topics appear in the Add/Edit form and the library filters, including topics with no papers yet. Their stable IDs are used by the query language and ingest API as `field` values.

You can also define project areas at startup with `CORPUS_FIELDS`; for example:

```sh
export CORPUS_FIELDS='[{"id":"thesis","label":"Thesis"},{"id":"lab-notes","label":"Lab notes"},{"id":"unfiled","label":"Unfiled"}]'
```

Names explicitly listed in `CORPUS_FIELDS` are reapplied on startup. Topics added in the app and all topic descriptions persist in SQLite independently of that setting.

## Add papers quickly

Open **Add** to search by title or author, or paste a DOI, arXiv ID, or paper link into the search bar. Links to NeurIPS, ICML and ICLR paper pages are read from the page (workshop papers included, keyed by their OpenReview id); other publisher links are read from the page's `citation_*` tags, and Crossref is used when the page names a DOI. OpenReview links themselves only match papers already saved, because OpenReview blocks automated lookups. Choose one or several projects in the left rail, then click **ADD** beside a result. Project choices stay selected across papers and reloads. Saved papers appear immediately; arXiv and Crossref results arrive independently, so one slow source does not block other matches. Recent catalog lookups are cached for ten minutes. You can limit a search to titles or authors and request more results.

Select several result checkboxes and use **ADD SELECTED**, or press **Ctrl/⌘ + Enter** to add the selection (or the focused result). New manual captures enter the library unread. Existing papers gain the selected project memberships while retaining their notes, scores, reading status, and cached files. **ADDED** means the paper already belongs to every currently selected project. Possible title duplicates offer **USE EXISTING** or **KEEP SEPARATE**; pending and dismissed suggestions require an explicit **APPROVE & ADD** or **RESTORE & ADD** action.

For many tabs, use **Paste links**: paste up to 30 URLs or identifiers, one per line, look up their metadata, review the matches, and add them together. arXiv identifiers are resolved in one grouped request. Unsupported links keep a visible error while valid matches remain addable. DOI-bearing publisher URLs are recognized without fetching arbitrary web pages.

For PDFs you already have, use **Import PDF**, or drop PDF files anywhere in Corpus while signed in. Each PDF is read locally for the arXiv stamp in its margin, a DOI in its metadata or on its first page, and the title set in its largest type. The paper is then looked up in your library, then on arXiv and Crossref. A DOI printed on the page counts only if the record's title matches, because the first page can cite other work. When nothing matches, a new entry is made from the PDF's own title, authors, abstract and year. Review the matches and add them as usual. The file is kept as the paper's cached PDF and indexed for full-text search, unless the paper already has a cached PDF. Uploads may be up to 50 MB; an upload that is not added within a day is discarded.

For individual tabs, drag **SAVE TO CORPUS** from the project rail onto your browser's bookmarks bar. Click that bookmark while viewing a paper to open its Add view with the link prefilled. If the link has no recognizable identifier, its page title is used to search instead. This shortcut opens a preview and requires an explicit Add action. If a site blocks the bookmark button, paste its URL or title in Add.

**Manual entry** retains the detailed metadata, notes, scores, and artifact editor. Existing paper edits also support multiple project checkboxes. On phones, **PROJECTS** opens the project selector and tapping a result reveals its abstract.

Projects use the existing topic IDs. `papers.field` remains the primary topic for compatibility and topic-specific assessments; `paper_projects` records all memberships. `topic:` (and the older `field:` and `project:`) searches all memberships, and project filters, statistics, JSON/CSV/BibTeX exports include secondary projects without duplicating a paper in the library total.

The repository includes an example **Uncertainty calibration** topic that shows the shape of a research brief and its relevance criteria. It is in [topics/uncertainty-calibration.json](topics/uncertainty-calibration.json); copy it as a starting point for your own topics. Add or update a topic file in the configured library with:

```sh
.venv/bin/python -m corpus.topics topics/uncertainty-calibration.json
```

The command uses the same environment configuration as the server and can be repeated without creating duplicate topics. It adds the topic without importing papers or changing existing paper assignments.

An optional, verified 34-paper library is available as a demonstration dataset. It covers simulation-based inference and diffusion models, but it does not define Corpus's default workflow. Run `seed.py` to add it; it is filed under your generic default unless you configure matching field IDs. Seed PDFs remain linked but are not downloaded unless you pass `--cache-pdfs`. The command is idempotent:

```sh
.venv/bin/python seed.py --cache-pdfs
```

PDF full-text search becomes available only after a PDF has been cached and extracted. A failed or pending download is visible in Stats and can be retried from the artifact controls.

For a login-free development session, use a loopback bind explicitly:

```sh
.venv/bin/python run.py --dev --host 127.0.0.1
```

`--dev` and `CORPUS_DEV=1` are rejected on non-loopback binds.

## Configuration

The process reads environment variables directly; it does not load a `.env` file itself. For a local file, use `set -a; . ./.env; set +a` before starting. For production, use the `EnvironmentFile` in `docs/corpus.service`. See [.env.example](.env.example) for a shell-compatible template.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CORPUS_DATA_DIR` | `./data` | SQLite database and generated credentials/token files. |
| `CORPUS_PDF_CACHE` | `$CORPUS_DATA_DIR/pdfs` | Directory for cached PDFs. |
| `CORPUS_CACHE_MAX_BYTES` | `10737418240` | PDF cache quota, 10 GiB by default. |
| `CORPUS_DEDUPE_THRESHOLD` | `0.91` | Fuzzy title/author duplicate threshold, from `0.5` through `1`. Exact DOI and arXiv matches always win. |
| `CORPUS_FIELDS` | one `Unfiled` field | JSON list of `{ "id": ..., "label": ... }` field definitions. Define your own project areas; existing field IDs are retained when labels change. |
| `CORPUS_PASSWORD` | empty | Login password. Set this in production to avoid generated credentials; changing it and restarting rotates the stored password and ends in-memory sessions. |
| `CORPUS_INGEST_TOKEN` | generated file token | Bearer token for `POST /api/ingest`. If omitted, the token is generated in `data/ingest-token` with mode `0600`. |
| `CORPUS_SQL_LOCAL_ONLY` | `0` | Set to `1` to allow the SQL console only when the resolved client address is loopback. |
| `CORPUS_SECURE_COOKIE` | `0` | Set to `1` when the app is served through HTTPS. |
| `CORPUS_PUBLIC_ORIGIN` | empty | Exact public HTTPS origin for invitation links; falls back to `CORPUS_PASSKEY_ORIGIN`. Local HTTP is allowed for development. |
| `CORPUS_ADMIN_EMAIL` | empty | Optional initial administrator email, used only when the account registry is first created. You can set or change it later in **Account**. |
| `CORPUS_SMTP_HOST` | empty | SMTP server for automatic invitation email. Leave unset to copy links or use your email app. |
| `CORPUS_SMTP_PORT` | `587` | SMTP submission port. |
| `CORPUS_SMTP_SECURITY` | `starttls` | `starttls` for port 587 or `ssl` for implicit TLS, usually port 465. Certificate verification is required. |
| `CORPUS_SMTP_USERNAME` / `CORPUS_SMTP_PASSWORD` | empty | SMTP authentication credentials. |
| `CORPUS_SMTP_FROM` | empty | Sender address, such as `corpus@yourdomain.org`; authorize it with your mail provider. |
| `CORPUS_PASSKEY_ORIGIN` | empty (disabled) | Exact public HTTPS origin, such as `https://literature.example.org`. The hostname becomes the passkey relying-party ID. Only `http://localhost:PORT` is allowed for local passkey development. |
| `CORPUS_VENUE_CHECKS` | `1` | Set to `0` to stop background checks for the published versions of arXiv preprints. **CHECK NOW** in the detail pane still works. |
| `CORPUS_VENUE_CHECK_INTERVAL` | `5` | Seconds between two papers' published-version lookups. |
| `CORPUS_S2_API_KEY` | empty | Free [Semantic Scholar API key](https://www.semanticscholar.org/product/api#api-key-form). Without it, Semantic Scholar rate-limits most lookups, and ICLR/ICML/AISTATS papers are usually only found if OpenAlex knows them. |
| `CORPUS_S2_INTERVAL` | `0` (auto) | Minimum seconds between two Semantic Scholar requests, shared by every account's background checks and **CHECK NOW**. Auto is 1.1 s with a key (its limit is 1 request per second) and 3 s without. Requests wait their turn; on HTTP 429 every lookup pauses (honouring `Retry-After`, otherwise 5 s doubling up to 60 s) and the request is retried twice. |
| `CORPUS_OPENALEX_API_KEY` | empty | Optional OpenAlex API key. Lookups work without one. |
| `CORPUS_DEV` | `0` | Disable login for loopback development only. Prefer `run.py --dev`. |

Each PDF download is bounded to 50 MiB, each extracted PDF to 1,000 pages and 20 million characters, and request bodies to 2 MiB. The cache quota is checked before a download begins.

## Accounts and invitations

On upgrade, your existing library and registered passkeys become the administrator account. The database and PDF cache stay in their existing locations. You can keep signing in with your current password and a blank email field, or set an email in **Account**. `CORPUS_PASSWORD` still controls the administrator password when configured; member passwords are independent of it. There is no public signup or client-controlled role assignment.

Set `CORPUS_PUBLIC_ORIGIN` to your Corpus HTTPS address, then open **People** as the administrator. Enter a friend's email and choose **Create invitation link**. Copy the link or use **Open in email app** to prepare an invitation in your own mail client. This works without an email service. If SMTP is configured, **Send email** sends the invitation directly instead. Merely owning a domain does not provide SMTP service; use your domain's mail provider, a verified transactional sender, or an SMTP server you operate.

For initial Resend setup from a phone, **People → Connect invitation email** provides a masked API-key field. It validates a Full access key against Resend's domain API and saves it with mode `0600` in `$CORPUS_DATA_DIR/mail-setup/resend-key`, outside the library SQL console. It never returns the key. This is a secure handoff to the server operator, who completes DNS verification and SMTP configuration, installs a sending-only key, and removes the setup key. Saving a key alone does not enable sending.

The recipient follows the link, sets and confirms a password of at least 12 characters, and enters an empty private library. Invitation links expire after 72 hours, work once, and can be revoked. Creating a new invitation for an address replaces its previous pending link only after successful creation or email submission. Opening a link does not accept it, so email link scanners cannot create an account. Tokens are carried in a URL fragment, removed from the address bar when the page loads, and stored only as hashes on the server. A copied link is shown only when created; create another if you lose it.

Members sign in with their email and password and can add their own passkeys. The sign-in page remembers the email on that browser; entering another email selects that account's passkeys. **Account** supports changing your email and password after confirming your current password. For a forgotten member password, the administrator can create a **Password reset link** in **People**, then copy it to the member. This keeps the library and revokes old sessions and passkeys when used. Disable a member to revoke access and current sessions; re-enabling them requires signing in again. Administrator recovery remains the server's `CORPUS_PASSWORD` setting.

Account metadata, invitation hashes, and sharing grants live in `$CORPUS_DATA_DIR/accounts.sqlite3`. Member libraries and PDF caches live in `$CORPUS_DATA_DIR/users/<account-id>/`. Your signed-in session selects your own library for editing, SQL, exports, and PDF downloads. Shared library access requires an explicit grant from its owner. The server operator can access files on disk. PDF and venue workers use explicit per-account settings. The server-wide ingest token targets the administrator library. Members can generate their own keys in Account.

Run one application process as before. Sessions and rate limits are held in memory, and restarting signs everyone out. The configured PDF quota applies separately to each account. Corpus is intended for a small invited group.

### Share a library

Open **Library → Share** and enter the email your friend uses to sign in. Choose **Selected projects** or **Entire library**, which includes **Unfiled** and projects you create later. Your friend opens the library under **Shared with me** in their Library sidebar. They can search titles, authors, abstracts, or paper identifiers, browse the shared projects, and follow source links. Approved papers appear as you add them. Private project memberships, notes, ratings, reading status, tags, Inbox items, and uploaded files stay private. Use **Edit** in the same dialog to change the selection or remove access.

## Passkey sign-in

Set `CORPUS_PASSKEY_ORIGIN` to the site's HTTPS origin, enable `CORPUS_SECURE_COOKIE=1`, and restart Corpus. Sign in with your password, open **PASSKEYS**, enter your current password, and choose **ADD PASSKEY**. On Apple devices, save the passkey with iCloud Keychain; Apple describes its device and syncing support in the [passkeys overview](https://developer.apple.com/passkeys/). The browser and operating system choose the passkey provider; Corpus does not require an Apple account integration.

Once a passkey has been registered, the sign-in page automatically tries it once on a subsequent signed-out visit. Canceling, choosing **USE PASSWORD**, or using an unsupported browser leaves password sign-in available. **SIGN IN WITH PASSKEY** retries manually. An explicit logout stays signed out until another visit or a manual sign-in.

Adding or removing passkeys requires both a signed-in session and the current password. Registration requests a discoverable passkey and device verification; every sign-in verifies the challenge, signature, exact origin, relying-party ID, and user verification. Challenges expire after five minutes, can be used once, and are bound to the requesting browser. Synced passkeys with zero signature counters are supported.

The SQLite database retains only public credential material and metadata; the private key stays with the authenticator. Include the database in backups to retain registered passkeys. Keep the configured hostname stable: passkeys created for another hostname must be registered again at the new address. The existing password remains the recovery method.

## Approval Inbox

Automatic submissions through `/api/ingest` enter **Inbox → Pending**. They appear in the Inbox badge and screening views while waiting for your decision. Library search, library statistics, saved query lists, and exports include approved papers only. Papers added by hand and the optional seed library are approved immediately.

The Inbox shows why a paper fits, its relevance, role, assessment confidence, evidence level, source version, and important limitation before approval. Importer scores and discovery queries remain separate from source-grounded assessments. Older imports without an assessment say **Awaiting assessment**. Filter by topic, evidence, existing/new discoveries, or search. The example Uncertainty calibration topic includes screening criteria and explanation guidance in [topics/uncertainty-calibration-criteria.md](topics/uncertainty-calibration-criteria.md); each topic keeps its own editable criteria in **Topics**.

Use **APPROVE FROM ABSTRACT**, **APPROVE & NEXT** after a completed full-text check, **DISMISS & NEXT**, or **LATER**. Later sets a paper aside for 24 hours, survives reloads, and remains accessible in the Later tab. Approval records the assessment displayed when you decided, admits the paper to the library, and queues its PDFs. It leaves the paper unread and does not accept proposed scores as your personal ratings. Dismissals are remembered by duplicate detection, so future submissions of the same paper do not refill the queue.

**ASSESS ABSTRACT** records a topic-specific judgment without changing admission. High-relevance abstract assessments and explicit decision-relevant questions automatically prepare the linked PDF; **CHECK FULL TEXT** requests preparation for other candidates. This uses the existing bounded downloader and cache without admitting the paper to search, library statistics, or exports. Preparing a PDF is not a completed scientific assessment: the card shows **Full text ready to inspect** until you or the discovery agent records a check. **RECORD FULL-TEXT CHECK** opens extracted pages and requires sections inspected plus a supporting passage that occurs on its cited page. The original abstract explanation, earlier assessments, and source snapshots are preserved. Source or topic-criteria changes invalidate the current assessment rather than silently reusing it; renaming a topic or editing its description does not. Explicit arXiv revisions must match the linked PDF. Unspecified source versions remain visibly unspecified.

Optionally, Claude reviews each Inbox paper: a summary of its contributions and a relevance judgment for every topic it belongs to, from the abstract or, once downloaded, the full text. It runs on your Claude subscription or an Anthropic API key, in a paced queue; see [docs/claude-reviews.md](docs/claude-reviews.md). Claude's judgments are drafts and never replace yours. Without it, no model service is called, and explanations come from you or a discovery agent through the structured interface described in [INGEST.md](INGEST.md). Agents can retrieve work and page text and append assessments; their token cannot make admission decisions. An unavailable PDF never blocks approval from the abstract, and a later assessment never silently reverses an approval.

**UNDO LAST DECISION** reverses a decision unless the paper has since changed. **Dismissed** keeps rejected suggestions available for restoration; **Approved** shows the history of admitted discoveries. You can edit a pending paper's details without approving it. Keyboard shortcuts are `a` to approve, `d` to dismiss, `j`/`k` to move, and `u` to undo. The Inbox and badge refresh every minute while visible, and when you return to the app.

Existing libraries retain their papers when the migration runs. To explicitly move unreviewed imports from one agent into the Inbox, using the server's environment configuration:

```sh
.venv/bin/python -m corpus.inbox --stage-agent corpus-arxiv-watch/1.0
```

The command preserves notes, scores, project assignments, and cached files. It pauses unfinished PDF downloads for those candidates and skips reviewed papers or papers with earlier Inbox decisions, so it is safe to repeat.

## Published versions of preprints

Many papers enter the library as arXiv preprints and are published at a conference or journal months later. arXiv only records that when the authors add a journal reference, which few do. So a background worker checks each approved preprint: weekly while it is less than two years old, monthly after that. It asks OpenAlex and Semantic Scholar, and Crossref for any DOI they name.

- **Applied automatically**: whatever the lookup finds, best-supported venue first (a Crossref DOI whose title matches, a DBLP entry linked through Semantic Scholar, then sources that agree). The year becomes the proceedings or journal year unless it predates the preprint, the published DOI is added, and the arXiv identifier stays. The detail pane's **PUBLISHED VERSION** section shows what was found and which sources said so.
- **A dismissed answer is never applied again**, and `is:venue-proposed` finds any proposal still waiting from before.
- **Never overridden**: if you edit a paper's venue, venue class or year, it is no longer checked.

**Export** lists every paper in the topics you tick, all included by default. Untick a paper to leave it out of exports while keeping it in the library; the topics, exclusions and options are saved with your library, so they follow you to other devices. The *Minimal* preset writes only author, title, venue and year, which suits most conference templates; *Standard* adds a link, DOI and arXiv eprint; *Full* also keeps topics, tags, your scores, notes and code links. Style options choose the link (none, arXiv, published version, or best available), short `authorYEARword` citation keys, short venue names (NeurIPS, ICML…), a maximum number of authors, braces that keep acronyms capitalized in titles, LaTeX accents for classic BibTeX, and `@article` or `@misc` for preprints.

BibTeX exports cite the published venue as `@inproceedings` or `@article` and keep `eprint`/`archiveprefix` for the arXiv version. Preprints export as `journal = {arXiv preprint arXiv:…}`. To check every due paper once from a shell, using the server's environment:

```sh
.venv/bin/python -m corpus.venues --all-due
```

## Connect agents and scripts

In **Account → API access**, choose **Generate key** and copy it when it appears. The key grants read and write access to that account’s library, including direct additions and deletions. Use **Replace key** to rotate it or **Revoke key** to disconnect jobs. The separate **Browser extension** token is for Inbox submissions and discovery reviews.

Connect an MCP client to the **MCP server** URL shown in Account. Select **Streamable HTTP** and use the key as the Bearer credential. For Codex CLI, enter the key in the terminal when prompted:

```bash
read -r -s CORPUS_API_KEY
export CORPUS_API_KEY
codex mcp add corpus --url https://corpus.example/mcp --bearer-token-env-var CORPUS_API_KEY
codex
```

Substitute your own MCP URL. Supply `CORPUS_API_KEY` in the environment each time you launch a job. For a direct API call, send the same key in the `Authorization` header:

```bash
curl -fsS -H "Authorization: Bearer $CORPUS_API_KEY" https://corpus.example/api/agent
```

`GET /api/agent` lists the operations, HTTP paths, and MCP input schemas. Use `list_topics`, `save_topic`, and `search_papers` to review a collection and update its focus. Use `suggest_papers` to submit up to 100 candidates to the Inbox and `list_inbox` with the returned `run_id` to revisit a batch. For direct additions to the approved library, resolve identifiers in batches with `resolve_catalog`, inspect duplicate matches, and pass selected metadata and topic IDs to `capture_papers` in batches of up to 50. Keep the key in your job runner’s secret store. Account settings, key management, server administration, and the SQL console use a browser session.

## API overview

The browser uses these routes. Account API keys can also call the library routes listed by `GET /api/agent`.

- `GET /api/admin/accounts` lists account status and pending invitations for the administrator. `POST /api/admin/invitations` accepts `{ "email": "friend@example.org", "delivery": "link" | "email" }`; copied links are returned once, while emailed links are not returned. `POST /api/admin/invitations/{id}/revoke` revokes a pending link. `POST /api/admin/accounts/{id}/status` accepts `active` or `disabled` for an existing member.
- `POST /api/invitations/inspect` and `/accept` are public, rate-limited endpoints taking an invitation `token`; acceptance also takes `password`. `POST /api/account` changes the current account email or password after `current_password` confirmation. `/api/session` returns the authenticated account's role and email. Passkey authentication endpoints accept an `email` query parameter to select an account; omitting it selects the administrator.

- `GET /api/config`, `GET /api/session`, `POST /api/login`, and `POST /api/logout` handle configuration and the seven-day in-memory session cookie.
- `GET /api/passkeys` lists registered keys; `POST /api/passkeys/register/options` and `/register/verify` register a key after password confirmation; `POST /api/passkeys/{id}/remove` removes one after password confirmation. `POST /api/passkeys/authenticate/options` and `/authenticate/verify` are the public passkey sign-in endpoints and issue the same session cookie as password login.
- `GET /api/papers` searches the library; `GET /api/paper?id=...` returns detail, provenance, and PDF hits; `POST /api/papers` creates or updates a paper; `DELETE /api/paper?id=...` removes a paper with its artifacts, tags, project links, extracted text, and history; `POST /api/duplicates` returns near-duplicate candidates.
- `GET /api/inbox` lists discoveries by `status` (`pending`, `later`, `approved`, or `dismissed`), `field`, `q`, `evidence`, `origin`, `run_id`, and `sort` (`relevance`, `newest`, or `oldest`). `POST /api/inbox/decision` takes `{ "id": ..., "action": "approve" | "dismiss" | "restore" | "return" | "defer" | "resume", "expected_modified": ..., "assessment_id": ... }`; `POST /api/inbox/undo` takes `{ "decision_id": ... }`. Library API keys can list the Inbox and record or undo decisions. The ingest token is limited to submissions and evidence.
- `POST /api/review/check` prepares a PDF before admission; `GET /api/review/text` reads one extracted page; `POST /api/review/assessments` appends a structured abstract or full-text assessment; `GET /api/review/work` returns candidates awaiting assessment or prepared checks, including checks that finish after early approval. The last three routes also accept the ingest token. Assessments are independent of library admission and personal scores.
- `POST /api/papers/venue-check` takes `{ "id": ... }`, looks for a published version now, and returns `status` (`applied`, `none`, `rejected-before`, or `error`) and the updated paper. `POST /api/venue-proposals/{id}` takes `{ "action": "apply" | "reject" }`.
- `POST /api/catalog/pdf?name=<file name>` takes a PDF as the raw request body (`Content-Type: application/pdf`, up to 50 MB). It returns the matched or extracted paper with an `upload` token. Pass the paper, token included, to `POST /api/capture` to add it and keep the file.
- `POST /api/metadata` fetches metadata for a DOI, an arXiv id, or a paper page URL (conference pages and pages with `citation_*` meta tags). Page fetches go through the same SSRF, size and redirect guards as PDF downloads.
- `GET /api/catalog/search?q=...&source=library|crossref|arxiv&mode=all|title|author&offset=0` searches saved papers or a public catalog. `POST /api/catalog/resolve` accepts `{ "identifiers": [...] }` and returns per-link metadata or errors. `POST /api/capture` takes `{ "projects": [...], "papers": [...], "query": ... }` and adds or files up to 50 selected papers per request. These routes accept a browser session or a library API key.
- `GET /api/topics` lists topics, research descriptions, and relevance criteria; `POST /api/topics` creates or updates `{ "id": ..., "label": ..., "description": ..., "relevance_criteria": ..., "symbol": ... }`, where `symbol` is one of `triangle`, `circle`, `square`, `diamond`, `star`, `cross`, `hexagon`, `pentagon`, or empty. Both routes accept a session or a library API key. Descriptions and criteria are omitted from the public configuration response.
- `GET`/`PUT /api/admin/services` read and change service keys and Claude settings (administrator only; keys are write-only). `POST /api/admin/accounts/{id}/ai` with `enabled` switches Claude reviews per account; `POST /api/admin/accounts/{id}/remove` forgets someone who never set up their account (revoking their last link does it too).
- `GET /api/ai` reports the Claude review queue (backend, pacing, waiting papers, this month's usage); `POST /api/ai` takes `backfill` (review library papers too) or `resume: true` (lift a pause). `POST /api/review/ai` with `id` queues a paper for a fresh Claude review.
- `GET /api/stats`, `POST /api/export`, and the smart-list routes support review and export workflows. `POST /api/export` takes `scope` (`query`, `all` or `selection` with `ids`), `format`, `sort` (`query`, `author`, `year`, `added`, `key`, `title`), `include` (`doi`, `eprint`, `keywords`, `scores`, `notes`, `code`, `local_paths`) and, for BibTeX, `bibtex`: `url` (`canonical`, `none`, `arxiv`, `published`, `best`), `keys` (`stored`, `short`), `venue` (`full`, `short`), `authors` (0 for all, or a maximum before “and others”), `protect` (`none`, `smart`, `all`), `accents` (`unicode`, `latex`) and `preprints` (`article`, `misc`). Omitted options keep the original output. `GET /api/export/papers`, `PUT /api/export/settings` and `POST /api/export/exclusions` back the Export page. `POST /api/artifacts/{id}/cache` queues a linked or failed PDF from the detail pane; `POST /api/artifacts/{id}/retry` is an alias that supports the same linked/failed states.
- `POST /api/sql` runs a bounded read-only query. SQLite is opened in read-only mode with `query_only`, an authorizer, a 150 ms progress timeout, and a 1,000-row cap. `CORPUS_SQL_LOCAL_ONLY=1` adds a loopback client check.
- `POST /api/ingest` is the agent-facing endpoint and is authenticated with the Bearer token described in [INGEST.md](INGEST.md).
  The included [scheduled paper watch](docs/paper-watch.md) discovers arXiv matches for your GitHub-configured topics and sends them there.

The production systemd and nginx templates are [docs/corpus.service](docs/corpus.service) and [docs/nginx.conf](docs/nginx.conf). They keep Uvicorn on loopback, run one non-root process, and put TLS and the public listener in nginx.

## Query language

The query bar accepts bare terms and these filters:

```text
topic:thesis        tag:to-read           venue:ICML  author:Raymond
year:2025           rel:>7                state:unreviewed
has:code            has:pdf              has:cached
is:starred          is:venue-proposed     pdf:"posterior collapse"
sort:rel            sort:-added
```

Bare terms search title, authors, abstract, tags, and notes. Score names are `rel`, `cred`, `qual`, and `reimpl`; score and year filters accept `=`, `<`, `<=`, `>`, and `>=`. `AND`, `OR`, `NOT`, parentheses, and implicit `AND` are supported, with precedence `NOT`, then `AND`/implicit adjacency, then `OR`. A query can contain one top-level sort directive. Score sorts are descending; `added`, `modified`, `year`, `title`, and `venue` follow the requested direction. `pdf:` searches extracted page text and the detail pane reports page-numbered snippets.

Invalid syntax returns a structured error from the API. The client keeps the previous result set and displays the parse message and position, so a mistyped query does not clear the library view.

## Production deployment

Create a dedicated non-root account and directories, install the repository and virtual environment under `/opt/corpus`, and store data under `/var/lib/corpus`:

```sh
sudo useradd --system --home /var/lib/corpus --shell /usr/sbin/nologin corpus
sudo install -d -o corpus -g corpus /var/lib/corpus/data /var/lib/corpus/data/pdfs
sudo install -d -o root -g corpus -m 0750 /etc/corpus
sudo install -o root -g corpus -m 0640 .env.example /etc/corpus/corpus.env
sudoedit /etc/corpus/corpus.env
```

Replace every secret and placeholder in the environment file. Set `CORPUS_SECURE_COOKIE=1` and choose an absolute `CORPUS_DATA_DIR`. Leave `CORPUS_SQL_LOCAL_ONLY=0` when the normal login gate is sufficient. Set it to `1` when the SQL console must be reachable only from loopback: because nginx overwrites `X-Forwarded-For` with the real client address and Uvicorn trusts forwarded headers only from loopback, remote requests through nginx are blocked. Use an SSH tunnel or a local browser on the host for SQL access in that mode. Install and enable the unit:

```sh
sudo install -o root -g root -m 0644 docs/corpus.service /etc/systemd/system/corpus.service
sudo systemctl daemon-reload
sudo systemctl enable --now corpus
sudo journalctl -u corpus -f
```

Copy `docs/nginx.conf` into the nginx site configuration, replace `literature.example.org` and the certificate paths, enable the site, validate it, and reload nginx. The template overwrites `X-Forwarded-For` with `$remote_addr`; this is required because `run.py` trusts forwarded headers only from its loopback proxy. Do not expose port 8000 directly or add public addresses to `forwarded_allow_ips`.

To deploy every tested push to `main` automatically (with a backup, a migration rehearsal on a copy and a rollback if the server doesn't start), see [docs/deploy.md](docs/deploy.md).

## Backup and restore

### Nightly database backups

**For accounts, deploy the updated standalone backup script, backup service, and Mac pull script together.** The service now uses `--all-accounts`, which writes `corpus-YYYYMMDDTHHMMSSZ.tar.gz` containing verified SQLite snapshots of `accounts.sqlite3`, the administrator's `corpus.sqlite3`, and every active or disabled member's `users/<id>/corpus.sqlite3`. It snapshots the registry first, then each library; each database is consistent independently. PDFs are excluded. `--verify` checks either a database snapshot or an account archive. The restricted SSH pull accepts both formats. Existing single-library snapshots remain readable.

Without `--all-accounts`, the backup command still copies only the database passed with `--database`; it does **not** protect members or invitation records. If you previously installed the backup script under `/usr/local/lib/corpus-backup/`, replace that standalone copy when upgrading.

To restore an account archive, stop Corpus, take a fresh backup, verify the selected archive, and unpack it to a new private staging directory. Restore `accounts.sqlite3`, `corpus.sqlite3`, and the `users/` database tree together under `CORPUS_DATA_DIR`, preserving ownership and removing old WAL/SHM files only after the fresh backup. Use the saved registry and member tree as a matching set, including when some current members did not exist in the archive. Keep existing PDF folders if desired; PDFs absent from the backup remain downloadable. Keep the old data tree until the restore is verified. The single-database procedure below is for older snapshots or deliberate restoration of one library, not for restoring the account system.

`corpus/backup.py` (also `scripts/backup_db.py`) copies the database with SQLite's online backup API, so the copy is consistent while Corpus keeps running. Each run writes `corpus-YYYYMMDDTHHMMSSZ.sqlite3` (UTC) through a temporary file, runs `PRAGMA integrity_check` on the copy, renames it into place, then deletes all but the newest `--keep` snapshots (default 14). If the check fails, the run exits non-zero, removes the partial copy and prunes nothing. Other files in the backup directory are never touched.

The PDF cache is not included. Extracted PDF text is stored in the database, so search keeps working after a restore; the PDF files can be fetched again from their source links, or kept with the full backup below.

The module needs only the Python standard library, so the service runs a standalone copy of it with the system Python, and backups keep running whatever is deployed in `/opt/corpus`. Reinstall the copy when `corpus/backup.py` changes. Install it with the templates, after adjusting paths and `--keep` in the service file if your layout differs:

```sh
sudo install -d -m 0755 /usr/local/lib/corpus-backup
sudo install -m 0644 corpus/backup.py /usr/local/lib/corpus-backup/backup.py
sudo install -d -o corpus -g corpus -m 0750 /var/backups/corpus/nightly
sudo install -m 0644 docs/corpus-backup.service docs/corpus-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now corpus-backup.timer
sudo systemctl start corpus-backup.service
systemctl list-timers corpus-backup.timer
journalctl -u corpus-backup -n 5
```

The timer runs at 03:15 server time with up to 15 minutes of random delay; `Persistent=true` catches up on a run missed while the machine was off. A failed run shows in `systemctl status corpus-backup` and the journal. Run the script only as `corpus`: reading a WAL database creates `-wal` and `-shm` files owned by the reader, and root-owned ones would stop the server from writing, so the script refuses to run as anyone but the database owner. Backups on the same disk do not survive losing that disk; copy them to another machine as well, for example with the Mac pull below.

Check a backup without changing it:

```sh
sudo -u corpus /usr/bin/python3 -I /usr/local/lib/corpus-backup/backup.py --verify /var/backups/corpus/nightly/corpus-20260101T031500Z.sqlite3
```

### Copy backups to a Mac

`scripts/pull_backups_macos.zsh` pulls finished snapshots to a Mac over SSH, by default into `~/Corpus Backups`. Its dedicated key may run only `backup.py --serve`, which lists snapshots and streams one: it gets no shell and cannot change anything on the server. A download is kept only if its SHA-256 matches the server's, and the Mac keeps its newest 30 snapshots (`CORPUS_PULL_KEEP`).

On the server, let your SSH account read the snapshots, which the service writes as `0640` because of `--group-readable`:

```sh
sudo groupadd --system corpus-backup
sudo usermod -aG corpus-backup "$USER"
sudo chgrp corpus-backup /var/backups/corpus/nightly
sudo chmod 2750 /var/backups/corpus/nightly
sudo find /var/backups/corpus/nightly -name 'corpus-*.sqlite3' -exec chgrp corpus-backup {} + -exec chmod 0640 {} +
```

On the Mac, copy the script over and install it, passing the host you use with `ssh`:

```sh
zsh pull_backups_macos.zsh install your-server
```

It authorizes its key through your normal SSH login and runs a first pull. Then it installs a LaunchAgent that pulls every four hours and at login; a run missed while the Mac sleeps happens on wake. A second argument picks another folder; runs are skipped while an external drive is disconnected. The log is `~/Library/Logs/corpus-backup-pull.log`.

macOS protects iCloud Drive and external drives from background jobs. A shell script cannot show the permission prompt, so the background run logs `Operation not permitted`, even though the first pull from Terminal worked, and no entry appears under Privacy & Security to switch on. To use such a folder, give `/bin/zsh` Full Disk Access (**System Settings > Privacy & Security > Full Disk Access > +**, then Cmd+Shift+G and `/bin/zsh`). That grant covers every background zsh script, so the home-folder default is the narrower choice; Time Machine then also copies it to its backup drive. `zsh pull_backups_macos.zsh uninstall` removes the LaunchAgent and keeps the backups.

### Restore a nightly backup

Stop Corpus, snapshot the current state so the restore can be undone, clear the old WAL files, then put the chosen backup in place:

```sh
sudo systemctl stop corpus
sudo -u corpus /usr/bin/python3 -I /usr/local/lib/corpus-backup/backup.py --database /var/lib/corpus/data/corpus.sqlite3 --dest /var/backups/corpus/nightly/pre-restore
sudo rm -f /var/lib/corpus/data/corpus.sqlite3-wal /var/lib/corpus/data/corpus.sqlite3-shm
sudo install -o corpus -g corpus -m 0640 /var/backups/corpus/nightly/corpus-20260101T031500Z.sqlite3 /var/lib/corpus/data/corpus.sqlite3
sudo systemctl start corpus
```

Delete the `-wal` and `-shm` files only after the snapshot: they can hold the stopped server's last writes, and SQLite would apply a leftover WAL file to the restored database.

### Full offline backup

To keep the PDF cache as well, stop Corpus and copy the database and PDF cache together. This avoids coordinating a live WAL database with files whose extraction status is changing:

```sh
sudo systemctl stop corpus
sudo install -d -m 700 /var/backups/corpus-full
sudo sqlite3 /var/lib/corpus/data/corpus.sqlite3 ".backup '/var/backups/corpus-full/corpus.sqlite3'"
sudo tar -C /var/lib/corpus/data -czf /var/backups/corpus-full/pdfs.tgz pdfs
sudo cp -a /var/lib/corpus/data/ingest-token /var/backups/corpus-full/ingest-token
sudo systemctl start corpus
```

Without the `sqlite3` command-line tool, make the database copy with `scripts/backup_db.py` run as `corpus`, as above. Keep the database backup and matching PDF cache archive from the same stopped-server window. Protect both backups because the token file authorizes agent writes.

The `sqlite3`, `tar`, and `cp` commands above copy files without printing database or token contents. If `CORPUS_PASSWORD` or `CORPUS_INGEST_TOKEN` lives in `/etc/corpus/corpus.env`, preserve that file through a protected secret-backup mechanism rather than echoing its values; retain restrictive file permissions.

To restore a full backup, stop the service, replace `corpus.sqlite3` and the `pdfs` directory from the matching backup, restore the token if agent continuity matters, fix ownership to `corpus:corpus`, and start the service. Do not restore while the process is running; remove stale `corpus.sqlite3-wal` and `corpus.sqlite3-shm` files only after confirming they are from the old stopped instance.
