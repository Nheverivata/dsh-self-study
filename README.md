# dsh-self-study

A study ledger that lives in plain files. You point at a subject, the agent
proposes how to study it, and everything after that — the outline, where you
stopped, the cards, the raw words you used — is written down instead of being
re-derived every conversation.

It ships seven tools, one skill (`self-study`) and a small card below the
composer. `PLANNED_TOOLS` is empty: no half-finished tool is exposed to the
model.

## Install

- From the plugin market: search for **dsh-self-study**, install, enable.
- From a checkout: `plugin_manager` → `install_bundle` with the absolute path of
  this folder.
- Requirements: DSH `>=0.2.2-rc.5` (declared in `engines.dsh`); verified on
  `0.3.0-rc.1` after the Web route contract gained explicit `auth` policies.
  No runtime dependencies: the bundle registers its tools as plain objects and
  works whether or not `@deepseek-ai/dsh-tools` is resolvable from the profile.

The first time the agent opens a session it asks what you want to learn; nothing
is written until you confirm the proposal.

| Tool | Parameters that matter | What it does |
|---|---|---|
| `study_curriculum` | `action` (`scaffold` / `upsert` / `validate` / `show` / `promote` / `archive`), `subject` (all but `validate`), `tone` (required on the first `scaffold`), `confirmed` for any change to something already written, `units[]` on `upsert` (`materials[]` / `removeUnits[]` optional there), `stance` + `goal`/`baseline`/`deadline` on `promote`, `reason` on `archive`. | `scaffold` proposes a stance and writes after `confirmed: true`; `upsert` adds or changes units all-or-nothing; `validate` reports; `show` lists; `promote` moves 探→建→冲 without touching units, notes, explain versions, cards or materials; `archive` is read-only, not a delete. |
| `study_status` | `section` (`overview` / `subject` / `reviews` / `trail`), `subject` (only for `subject` / `reviews`), `view`/`days` on `trail`. | `overview` = where you stopped / what you can do now / what else is around; `subject` = one subject in detail, including its materials; `reviews` = just this batch (never a backlog); `trail` = statements only. |
| `study_session` | `action` (`open` / `note` / `explain` / `chat` / `close`); `open` **requires** `minutes` 5–120 (no default, no reuse of last time); `note` takes `positioning` + `points[]`; `explain` takes `mode: probe \| finish \| degrade` (`verdict` on `finish`); `chat` takes `sectionId` + one of `thread`/`connections`/`deepPoint`/`openQuestion`; `close` takes an **optional** `sessionId` (omit it to close the session that is currently open) plus optional `expectedRev`. | Plans the sitting, records your words, probes at most three times then hands over a light question, saves a `vN.md` version, and wraps up with the next step. Replaying the same `close` payload is a no-op. |
| `study_quiz` | `action` (`ask` / `grade` / `checkup`); `ask` takes `questions[]` (1–5) and `override` for a third round in one day; `grade` takes `results[]` and an **optional** `questions[]` (it keeps the real prompt and unit on the card even when graded from `results` alone); `checkup` takes `count` (3–5, defaults to 3). | Two quiz rounds a day; wrong answers become cards; checkups pick previously studied units and move the cursor. |
| `study_review` | `action` (`due` / `submit` / `skip`); `due` takes optional `minutes` (omitted = 12 cards; 5–120 maps to 4–12 cards); `submit` takes `cardId` + `result: pass \| fail`; `skip` takes `cardId`. | `due` shows today's batch — never how many cards wait overall; `submit` moves one card; `skip` leaves its due date alone. |
| `study_materials` | `action` (`add` / `cite` / `touch`); `add` takes `title` (+ optional `kind` / `where` / `url` / `note` / `freshness`); `cite` takes `materialId` + `unitId` + `readTo`; `touch` takes `materialId`. | One row per source title (books, papers, courses, regulations); `cite` records how far a unit read it; `freshness` is derived from `kind` (regulation 6 months, book 5 years, everything else none), and an old one only ever says `该核一下了`. |
| `study_map` | `action` (`graph` / `trail` / `export` / `backup`); `graph` takes `format` (`tree` / `mermaid`), `includeCross`, `maxNodes`; `trail` takes `view` (`today` / `span` / `milestones`) + `days`; `export` takes `force`, `share` and `includeTime`; `backup` takes nothing. | `graph` is derived (cached in `knowledge.json`, rebuilt when sources move); `trail` states what happened and nothing else; `export` writes `export.md` in six fixed sections and refuses to overwrite a hand edit without `force: true`; with `share: true` it writes `report.html` instead (eight chapters, no learner words, previous subject kept as `report.<id>.html`); `backup` snapshots the root under `backups/` and keeps the last five. |

`PLANNED_TOOLS` is empty: all seven tools are registered, and the export stays as
a frozen list for callers that expect one.

Alongside the tools the bundle registers a skill, `self-study`
(`skills/self-study/SKILL.md`), so a plain "继续学" reaches the same loop. If the
host has no skills service the tools still register; the skill is skipped with a
warning.

## Data layout

One directory (`root`, default `~/.dsh/study`), created on first confirmed
scaffold — a read-only `study_status` on a clean machine creates nothing:

```
study/
├── index.json                 # subject list + lastTouchedAt + report hash/subject
├── settings.json              # language preference (v0.6.0), written only on a switch
├── journal.jsonl              # append-only ledger (17 event words)
├── export.md                  # only when study_map export asks for it
├── report.html                # only when study_map export asks for share:true
├── report.<id>.html           # the previous subject's report, kept on a switch
├── backups/<stamp>/           # study_map backup snapshots (last five kept)
└── subjects/<id>/
    ├── subject.json           # stance, goal, tone, materials, lastClose
    ├── units.json             # DAG, est. minutes, criteria
    ├── resume.json            # where this session stopped (+ notePoints snapshot)
    ├── cards.json             # review cards
    ├── materials.json         # one row per source, cited per unit
    ├── note.md                # the learner's own words
    ├── knowledge.json         # derived cache, absent until first map
    ├── units/<unit>.md
    ├── explain/<unit>/vN.md
    ├── review/<section>.md
    └── portfolio/             # the learner's own files, never cleaned
```

Writes are atomic (temp file + rename), serialized by a root lock, and versioned
with a `rev` counter. A killed process leaves the previous file intact; a
stranded temp file is removed by the next writer, except under `portfolio/` and
`backups/`. Corrupt JSON is reported (`STUDY_E_CORRUPT_JSON`) and never silently
reset.

Cards come from wrong answers, explanations, check-ups and the two explicit
"make a card out of this" paths (a note point, or an unanswered unclear point).
The same concept on the same subject is one card, matched after NFKC
normalisation; an active unit holds at most 6 cards from the explicit paths
(quiz and explain still add their own), and a subject holds 500 in total
including retired cards (`ARCHITECTURE.md` §15.4).

`study_map {action:'backup'}` snapshots the whole root under `backups/<stamp>/`
(keeps the last five; never touches the live data). `study_map {action:'export',
share:true}` writes `report.html` — a self-contained page with no learner words
and no scripts — and keeps a previous subject's report as `report.<id>.html`.

There is deliberately no study-rate field: no `defaultMinutes`, no
`minutesPerDay`, no streak. Session length is asked each time it matters.

## Usage

1. Enable this bundle in the plugin manager.
2. In a new conversation: "我想系统学逻辑学，帮我立个课纲".
3. The agent proposes a subject id, stance and tone; after you confirm it
   writes the six files above and you can start adding units.
4. `study_status overview` answers "where was I" without counting days or
   scoring you.
5. `study_session open` asks how long today is (5–120 minutes, no default and no
   reuse of last time), plans the sitting, and hands you `units/<unit>.md` plus
   the matching `note.md` section. `note` keeps your words, `explain` asks at
   most three times before switching to a light question, `close` writes the
   next step and is safe to replay.
6. `study_quiz ask` records the round (two a day; `override: true` for a third),
   `grade` turns wrong answers into cards, `checkup` picks a few units that have
   actually been studied.
7. `study_review due` shows today's batch — never how many cards wait overall —
   and `submit` / `skip` move one card at a time.
8. `study_materials add` records a book/course/regulation once (same title = one
   row); `cite` notes how far a unit read it; `touch` marks "checked today".
   The `study_status subject` and `export.md` material sections quote the title as
   `你的资料：「…」`, so it is clearly the learner's source, not the product's word.
9. `study_map graph` draws the derived concept graph (cached in `knowledge.json`,
   rebuilt when units/notes/explain versions/journal move); `study_map trail` and
   `study_status trail` are the same statements; `study_map export` writes
   `export.md` with six fixed sections — 概况 / 单元树 / 便签 / 讲解与复盘 / 材料 /
   最近轨迹 — and refuses to overwrite a hand-edited file without `force: true`.

Anything that rewrites what already exists — a subject field, an existing unit,
an existing material, freeze/unfreeze — needs `confirmed: true` on the call that
changes it. Pure additions (a new unit, a new material, filling in a missing
file) go through without a second round. A corrupt JSON file is reported, never
repaired by overwriting it.

Each stance changes what the tool accepts. 探 (`explore`) keeps no outline: a
unit list is refused (`STUDY_E_UNITS_LIMIT`) and `study_status subject` prints no
completion line. 冲 (`sprint`) lists everything up front and is frozen on
creation (`subject.frozen: true`), then reports coverage
(`覆盖 3/12 单元（25%）`) — the only place a percentage may appear. 建 (`build`)
grows one session at a time.

Unknown top-level parameter names are refused (`STUDY_E_SECTION_UNKNOWN`) instead
of being ignored: the host does not validate tool arguments for us. `validate` is
the one action that runs without a `subject`.

A frozen outline reuses `STUDY_E_ARCHIVED` (the shared code list has no dedicated
frozen code — 24 codes as of 0.4.0): `frozen → STUDY_E_ARCHIVED` and
`archived → STUDY_E_ARCHIVED`, both meaning "read-only, writes refused". The
message distinguishes the cases — an archived subject says `已归档`, a frozen one
says `课纲是冻住的，改单元之前先 unfreeze`.

An archived subject stays readable (`show`, `status subject`, `map export` still
work) and leaves the "现在可以做什么" list; nothing is deleted. Re-archiving is a
no-op.

An empty outline — or one whose units are all done — does not open a sitting:
`open` writes nothing and returns `sessionId: null` plus one line asking for two
or three units first (`study_curriculum upsert`). Opening a session with no unit
used to leave a resume that every later call refused.

The forbidden-word guard (`findForbidden`) is a **test-time** assertion, not a
runtime filter (ARCH §2.0). No production path rewrites or rejects your own
words: a note that quotes `我连续三天没学了` stays valid data and every later
read of it still works.

**Whose words are whose (QA-2 F1).** The guard draws a line between the
product's voice and the learner's:

- The product's own voice — template lines, prompts, errors — must never carry
  scores, accuracy, percentages, streaks, day counts, "behind" or "overdue".
  Tests run `findForbidden(text)` and expect zero hits.
- The learner's own words — `lastLine`, `note.quote`, `explain`'s
  `unclearAnswer`, a close `summary` — are exempt: they are never censored,
  shortened or replaced with "已记录". They are echoed only **verbatim, inside
  Chinese quotation marks and with attribution** (`上次你说：「…」`,
  `记下了：「…」`), so a reader can tell the learner's sentence from the
  product's.
- The test helper `stripLearnerQuotes(text)` removes `「…」` before scanning:
  the product's voice outside the quotes must be clean, whatever the learner
  said inside them.

Errors come from the fixed code list (the original 22 plus two ruled deltas,
`STUDY_E_INPUT_INVALID` and `STUDY_E_TOUCH_MATERIAL_MISSING`). Where a detail has
no dedicated code we take the closest one and say so in the message:

| Situation | Code |
|---|---|
| `close` with no open session and no `sessionId` | `STUDY_E_INPUT_INVALID` |
| `promote` without `stance`, an unrecognised `stance` (only `build`/`sprint`), or a stance change missing `goal`/`baseline`/`deadline` | `STUDY_E_INPUT_INVALID` |
| `open` without `minutes` | `STUDY_E_MINUTES_REQUIRED` |
| `minutes` outside 5–120, or not an integer | `STUDY_E_MINUTES_RANGE` |
| more than 20 points / 5 questions in one call | `STUDY_E_NOTE_INCOMPLETE` |
| unknown top-level parameter | `STUDY_E_SECTION_UNKNOWN` |
| a unit id that does not exist in this subject | `STUDY_E_UNIT_NOT_FOUND` |
| `cite` / `touch` an unknown material id | `STUDY_E_TOUCH_MATERIAL_MISSING` |
| a third quiz round in one day without `override` | `STUDY_E_TWO_ROUNDS_SAME_DAY` |
| a fourth explain probe | `STUDY_E_EXPLAIN_MAX_PROBES` |
| writing to an archived subject or a frozen outline | `STUDY_E_ARCHIVED` |
| `export` would overwrite a hand-edited `export.md` | `STUDY_E_EXPORT_CONFLICT` |

## Web card

The plugin also ships a small card under the composer
(`conversation.composer.dock`). It shows three lines — where you stopped, what
is ready next, how many cards are left in today's batch — and nothing else.

* Host side: `GET /plugins/dsh-self-study/card` returns JSON
  (`lib/card-data.js` + `lib/card-route.js`). It is read-only, `no-store`,
  refuses non-loopback `Origin` values, answers `GET`/`HEAD` only, and degrades
  to `{ok:false}` instead of ever returning a 500.
* Client side: `lib/client.js` is a hand-written bundle
  (`window.__ModuleLoader__.load`) that polls every 90 seconds and refreshes on
  focus. When the route is missing, or the payload is not `{ok:true}`, the card
  renders nothing; with zero subjects it only says "尚未开始学习任务"。
* `webServer` and `locale` are optional services: when the host does not offer
  them, the card hides itself and the seven tools keep working.
* Seeing it: after installing or updating, reload the page (F5). If the card
  still does not appear, restart the desktop app once — the client module graph
  is built from the installed manifest at startup.
* No scores, percentages, streaks or day counts appear anywhere in the card.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `root` | `~/.dsh/study` | Study data directory (`DSH_STUDY_ROOT` overrides it) |
| `checkupAfterDays` | `7` | idle days before a session opens with a short checkup |
| `maxGraphNodes` | `80` | cap for the derived knowledge graph |
| `lockTimeoutMs` | `800` | how long a write waits for the root lock |
| `lockStaleMs` | `30000` | age after which a lock whose owner is gone may be taken over |
| `enableSkill` | `true` | register the bundled `self-study` skill |
| `enableCard` | `true` | serve the card route (the card hides itself when off) |
| `enableSettings` | `true` | serve the settings panel route (`GET`/`POST /plugins/dsh-self-study/settings`) |
| `language` | unset | fallback language (`zh`/`en`) used only while `settings.json` has none |

`DSH_STUDY_DEBUG=1` prints the write path and lock waits to stderr; it changes
no behaviour.

## Language (v0.6.0)

The plugin speaks Chinese and English. The preference lives in
`<root>/settings.json` (written atomically, under the root lock, exactly like the
other files; it is not journaled):

```json
{ "schemaVersion": 1, "language": "en", "rev": 1, "updatedAt": "2026-12-04T23:00:00+08:00" }
```

There are two entrances, and neither adds an eighth tool:

- **The card panel** (`plugins.bundle.config`, key `dsh-self-study`): a
  `<select>` with `zh` / `en` next to the card, backed by
  `GET /plugins/dsh-self-study/settings` and `POST` with `{"language":"en"}`.
  Both are same-origin only and `no-store`; the route never answers 500 (a
  broken `settings.json` still returns JSON with a warning, and a write to a
  broken file is refused with `STUDY_E_CORRUPT_JSON` rather than overwriting it).
- **`study_status`**: `{ "section": "language" }` reads the current language
  and its source (`settings` / `config` / `default`); add
  `{ "value": "en" }` to switch. The switch answers in the new language.
  Any other value is `STUDY_E_INPUT_INVALID` with `allowed: ["zh", "en"]`.

Priority is `settings.json` → `config.language` → `zh`. The preference is
re-read on every tool call, so a switch takes effect on the next call without a
restart. `config.language` only pins the language on a root that has never been
switched. A corrupt `settings.json` degrades to Chinese with a warning; it is
never rewritten until the file is fixed by hand.

Learner data is never translated: subject and unit titles, material titles, note
points and anything the learner said stay in their own words (and keep the
`「…」` attribution). Tool descriptions are fixed at load time from the language
in effect then (DESIGN §17.7).

The `self-study` skill is bilingual: on first contact it asks
`English or 中文?`, writes the answer through
`study_status {section:'language', value:'en'|'zh'}`, and never asks again once
`settings.json` holds a language.

## Tests (333 as of 0.7.1)

```
node test/runner.js
```

On a machine where only the Electron binary is available, run the same file
with `ELECTRON_RUN_AS_NODE=1` and the Harness executable instead of `node`.

`test/runner.js` imports every `test/*.test.js` in order and exits non-zero on
failure. The suite covers the data layer (atomic writes,
real SIGKILL mid-write, lock contention and stale-lock takeover, rev
compare-and-swap, legacy refusal, path traversal), the curriculum tool
(confirmation gate, corrupt-file refusal, unit-field updates, freeze, promote,
archive), the status text (three sections, `reviews` batch-only, `trail`),
the forbidden-word guard, the session loop (plan sums, the checkup gate, the
`open→note→explain→close` rev chain, idempotent close), quiz rounds and cards,
review scheduling and queue reuse, materials (one row per title, freshness by
kind, lazy migration, cited units), the derived graph (cache reuse and rebuild,
four states, 80-node trimming, six-section export and its conflict guard), the
skill registration, the package surface, and the stage-4 web card (payload
shape, route method/Origin guards, HEAD, enable flag, client loader contract).

`test/integration.test.js` goes through `apply()` and the registered tool
objects instead of calling libraries directly: it runs nine `execute` calls
(open, note, explain, finish, ask, grade, due, submit, skip, close) and checks
that no returned text trips `findForbidden`, and that a note quoting
`我连续三天没学了……得分很低` survives the whole loop.

## Design

See [`DESIGN.md`](DESIGN.md) for the loop, the three stances and the data model.
The implementation contract (tool signatures, file schemas, error codes) lives
in the same design work; the shipped behaviour is what `test/runner.js` pins.
