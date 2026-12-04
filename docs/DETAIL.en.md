# One Session

A little at a time. No textbook, no teacher, and no plan you cannot keep.

Point it at something you want to learn — logic, psychology, algorithm design, economics, or just "I want to understand compound interest" — and it asks three things: how far you want to go, what you already have to read, and how long you can sit right now. Then it lays the curriculum out. Nothing is written until you nod.

## Get started in three minutes

1. **Install and enable it.** The plugin page shows "Self-Study Space" with the switch on; a small "Today" card appears under the composer.
2. **Say what you want to learn, and what you already have.** For example:

   > I want to learn logic from scratch, about half an hour at a time; I have a textbook but no outline.

   Paste an outline if you have one, name a book or course, say "just a pile of problems", or say you have nothing — the skeleton is built from what you actually have.
3. **Read the proposal, then nod.** It says **where the skeleton came from** (your outline / the book's contents / the topics behind your problems / a general path); nothing is written until you say yes.
4. **Then one sentence per session.** "Open a session", "pick up where I left off", "ten minutes today" — it reads the last stop, what to explain and which cards are due.
5. **Close it when you stop.** It leaves a note (points, when you will want them again, what is unclear) and one line on where to resume.

| You say | It does |
| --- | --- |
| I want to learn X | Proposes a course after three questions |
| Open a session / pick up | Continues from the last stop |
| Explain it to me | You explain, it names skipped steps and counterexamples |
| Quiz me | Light questions, graded without scores |
| What is due | Due cards, one at a time |
| Where am I | Last stop, what is ready, cards due |
| Draw the map / export | Concept graph, trail, Markdown export |
| I am away for two weeks | Records a pause; nothing is owed |

## How a session goes

1. **You say how long.** Ten minutes or an hour. No defaults, no nudges, no streaks.
2. **It reads where you stopped.** What the last unit covered, what the notes still owe, which cards are due — all at once.
3. **Explain, practise, keep a note.** It explains a piece, asks one or two light questions, and leaves a note: the points, when you will want them again, what is still unclear.
4. **It stops somewhere you can pick up.** One line says where to resume; closing the window loses nothing.

Three stances, proposed and confirmed at the start:

- **explore** — curiosity about one thing; graduating means you understood it, no curriculum.
- **build** — a long, systematic course; the outline grows in dependency order and each block leaves an artifact.
- **sprint** — a short deadline; the outline is frozen once and progress is counted as coverage.

## Seven tools

| Tool | What it does |
| --- | --- |
| `study_status` | Board: where you stopped, what is ready, cards due, recent trail |
| `study_curriculum` | Proposal, units, validate, show, promote, archive |
| `study_session` | Open, note, explain, chat, close |
| `study_quiz` | Ask, grade, checkup |
| `study_review` | Due cards, submit, skip |
| `study_materials` | Register material, cite, re-check reminders |
| `study_map` | Concept graph, trail, Markdown export |

Plus one skill, `self-study`, so "open a session", "explain it to me", "quiz me" work without naming tools.

## Where the data is

Plain JSON and Markdown on disk, by default `~/.dsh/study`, movable in the plugin settings. No cloud, no account, no telemetry. Delete the folder and it is gone.

## Backups and the shareable report

- **Backup**: `study_map {action:'backup'}` snapshots the whole data directory into `<root>/backups/<stamp>/` as plain copies; the live data is not touched and the last five snapshots are kept.
- **Shareable report**: `study_map {action:'export', subject, share:true}` writes `report.html` at the root — eight chapters, inline styles, no scripts and no external links. It only carries skeleton facts (titles, states, unit names, material names), **never your own sentences, the note points themselves or the explanation text**, and it shows **no minutes or hours at all** — the trail is dates and event names, units are titles and states. The footer says it is plain text and not to be forwarded carelessly. Add `includeTime:true` only if you want a single summary sentence rounded to half hours (e.g. "About half an hour"). Sharing another subject keeps the previous report as `report.<old-id>.html`; a hand-edited `report.html` is never overwritten without `force:true`.

## What it will not do

No calendar, no reminders, no streaks, no scores, no rankings, no homework done for you. Freezing an outline and flagging stale material are the only pushes it makes.

## Language

Switch Chinese/English in the plugin page; the next tool call uses it. Sentences you wrote, subject names you chose and quoted material stay exactly as you wrote them.

## Requirements

DSH `>= 0.2.2-rc.5`. No runtime dependencies: tools are plain objects, so loading does not depend on `@deepseek-ai/dsh-tools` being resolvable.

## Development

Repository: <https://github.com/Nheverivata/dsh-self-study>. Tests use Node's built-in runner:

```bash
node test/runner.js
```
