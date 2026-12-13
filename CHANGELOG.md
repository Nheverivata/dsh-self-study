# Changelog

All notable changes to `dsh-self-study` are recorded here. The package follows
semantic versioning; the `engines.dsh` field declares the Host builds a release
was verified against.

## 0.8.0 — 2026-12-14

DSH 0.3.0 compatibility, found while checking the running 0.3.0-rc.1 host.
No tool or data change; `schemaVersion` stays 2, tests 334.

- The card route and the settings route now register with `auth: 'anonymous'`.
  DSH 0.3.0 resolves every Web route to `anonymous`, `required` (the default)
  or `deny`, and a `required` route never reaches the handler for the page's
  own `fetch`: the console showed the card payload request answered 401 after
  the upgrade. Both routes are local, read-only for the card and language-only
  for settings, and both keep their `Origin` guard, so an explicit anonymous
  registration restores the pre-0.3.0 behaviour without widening access.
- `kind: 'exact'` was already registered, so no path or matching change.

## 0.7.1 — 2026-12-05

One fix, from the first Linux CI run: the knowledge-graph cache keyed the note
file by millisecond mtime, so two writes inside the same millisecond looked
unchanged and a stale graph was served. The key is now nanosecond `mtimeNs`; an
old cache simply rebuilds once. No API change, tests unchanged at 333.

## 0.7.0 — 2026-12-05

Data safety, card quality and a shareable report. No new tools, no new runtime
dependencies, `schemaVersion` stays 2.

- `study_map {action:'backup'}` snapshots the whole root into
  `backups/<YYYYMMDD-HHmmss>/` (same-second suffixes, keeps the last five, the
  live data is never touched, journaled as 备份), and `study_curriculum
  {action:'validate', deep:true}` checks index↔subjects, orphan cards, duplicate
  card ids, over-cap units and bad journal lines using raw reads only — it never
  throws `LEGACY_DATA`/`SCHEMA_VERSION` and never writes.
- A migration registry now exists: every file carries `schemaVersion`
  (settings: 1), a known lower version is backed up first and then stepped
  forward file by file with the existing validators; a newer file is refused
  with the 25th code `STUDY_E_SCHEMA_NEWER` and nothing is written. Legacy v1
  roots are still backed up before their refusal.
- Card quality: subject-level NFKC dedupe (one concept = one card; a repeat is
  merged into the existing card instead of piling up), at most 6 active cards
  per unit from the explicit paths and 500 per subject including retired cards.
  `note`/`close` accept `cardFromPoints` (indices into the points; the snapshot
  survives in `resume.notePoints`), and an unanswered `unclearAnswer` becomes a
  没搞懂 card. Cards may now carry `concept: null`.
- `status.reviews` says where this batch came from (错题/讲解/没搞懂/要点/体检/手动)
  and still never a backlog, accuracy or percentage.
- `study_map {action:'export', share:true}` writes a self-contained
  `report.html` (eight chapters, inline styles, no scripts or external links)
  with only skeleton facts — no learner words, no note points, no explanation
  text. The report shows no minutes or hours at all: the trail is dates and
  event names only, and the unit chapter lists titles and states without planned
  minutes. Only an explicit `includeTime` adds one rounded summary sentence. A
  hand edit needs `force`, and switching subject keeps the old file as
  `report.<id>.html`.
- New ledger events 备份 and 迁移; the trail renders root events with （根）.
- New tests: backup, validate-deep, migration, cards-points, share,
  reviews-sources, journal-events and i18n (333 tests).
- `self-study` now asks at wrap-up whether the points should become cards
  before passing `cardFromPoints`.

### Previously unreleased work, now in this release

- `self-study` now asks one question about what the learner already has and
  builds the skeleton accordingly: an outline is followed as written (no
  reordering, adding or merging without asking), materials drive the order by
  their contents page, a forgotten subject starts from a check-up, a pile of
  problems is reverse-engineered into topics, and an empty start is labelled as
  a general path. Authority is explicit: learner's outline > their materials
  and problems > the agent's proposal; conflicts are asked about, never
  silently resolved. The proposal must name where the skeleton came from.
- A unit with no recorded material is announced as model knowledge before it is
  explained, never presented as if it had a source.
- `DESIGN.md` §5.1 records the routing table; `docs/DETAIL*.md` quick starts
  mention the one question.
- New skill test: the four starting points, the authority order and the
  no-material sentence must stay in the file (322 tests).

## 0.6.1 — 2026-12-05

Release plumbing only; no behaviour change.

- The timestamp assertion in `test/curriculum.test.js` no longer pins `+08:00`,
  so the suite passes on UTC CI runners as well as local machines.
- Publishing moved to npm trusted publishing (OIDC): the workflow upgrades npm
  and drops `NODE_AUTH_TOKEN`, because npm restricts 2FA-bypass tokens for
  direct publishing from January 2027.
- Added `RELEASING.md` (version rules, release steps, where `NPM_TOKEN` would
  have gone).

## 0.6.0 — 2026-12-04

Language selection (`zh` / `en`), no new tools and no new error codes.

- `<root>/settings.json` (`schemaVersion: 1`, `language`, `rev`, `updatedAt`)
  holds the preference; atomic write, root lock, never journaled. A corrupt
  file reads as Chinese plus a warning and is never overwritten.
- `study_status` gains `section: 'language'`: read without writing, or switch
  with `value: 'zh' | 'en'` (the reply comes back in the new language; a bad
  value is `STUDY_E_INPUT_INVALID` with `allowed`).
- `GET`/`POST /plugins/dsh-self-study/settings` behind a panel in
  `plugins.bundle.config` (`<select>`), same-origin + `no-store`, never a 500.
- Every user-facing sentence (7 tool descriptions, all tool bodies, errors and
  options) now goes through `lib/i18n.js`; 1021 keys per language, placeholder
  parity enforced by tests, no `PENDING_EN` list.
- English output is checked for leftover Chinese, Chinese punctuation and the
  banned score/percent/streak vocabulary.
- The `self-study` skill is bilingual and asks `English or 中文?` on first
  contact, persisting the answer before teaching anything.
- New `test/language.test.js` (45 cases): catalogs, `settings.json`, both
  entrances, the client panel, and English tool output.
- Plugin page copy: title 自学空间, a usage-first one-liner, and a Chinese
  `docs/DETAIL.md` with a three-minute quick start and phrase table (English in
  `docs/DETAIL.en.md`). The empty card now says 尚未开始学习任务.
- The explain step is labelled 讲解 / "我来给你讲", so the phrase reads as the
  learner explaining, not the agent explaining.
- Known limitation: the `note.md` skeleton written by `session.note` keeps its
  Chinese headings (`便签`, `定位`, `要点`) for English learners, because the
  map export and the note appender parse those headings as a shared data
  protocol. Tracked as backlog, not fixed here.

## 0.5.0 — 2026-12-04

First public release.

- Seven tools: `study_curriculum`, `study_status`, `study_session`,
  `study_quiz`, `study_review`, `study_materials`, `study_map`.
- Three stances (`explore` / `build` / `sprint`) with promote and archive.
- Feynman explanation with a three-question probe limit and a light-question
  fallback.
- Spaced review driven by your own session minutes, not by a calendar.
- Trail journal, concept map and a Markdown export.
- `self-study` skill and a Web card in the composer dock (`enableCard`).
- Data lives in plain JSON files under `~/.dsh/study` (or `config.root`).
  Nothing leaves the machine.
