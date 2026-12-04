# Changelog

All notable changes to `dsh-self-study` are recorded here. The package follows
semantic versioning; the `engines.dsh` field declares the Host builds a release
was verified against.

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
