# DESIGN.md: the SYSTEM2-RL web app

This file is the source of truth for how the web app looks and behaves. If the CSS and this file disagree, this file wins. Process and anti-slop rules are in [.kiro/skills/anti-slop-ui](.kiro/skills/anti-slop-ui/SKILL.md).

## What it is, who it is for

- **Artifact:** a single-page analysis tool plus a benchmark report. It is not a landing page.
- **Audience:** engineers who build agents, hackathon judges, and people watching a 60-second screen recording on X. They should understand the mechanism without reading.
- **Primary job:** make one idea visible. The model guesses a move, a rule in the graph rejects it with a reason, and the search keeps what survives.
- **Words it must feel like:** exact, inspectable, calm, mechanical, honest.
- **Aesthetic in three words:** analysis board, printed.

## References

- Chess engine analysis boards: candidate lines with evaluations, the board beside them. The search tree is the "lines", and the world view is the "board".
- Flight data recorders and oscilloscope timelines: one scrubbable time axis for everything that happened.
- Printed planning papers (PlanBench-style figures): plain charts with honest error bars.

## Color: every color is a meaning

| Token | Hex | Meaning |
|---|---|---|
| `--paper` | `#f1f2ee` | page background (cool, not cream) |
| `--sheet` | `#ffffff` | panels |
| `--ink` | `#16181b` | text |
| `--ink-2` | `#5b6270` | secondary text |
| `--rule` | `#d8dbd3` | borders, gridlines |
| `--kept` | `#0b6e4f` | a move that survived every rule; our method in charts |
| `--pruned` | `#b3261e` | a move a rule rejected |
| `--model` | `#2f5aa8` | anything the language model produced or cost |
| `--memory` | `#8a5a00` | the skill graph (replayed from memory) |

These four semantic colors are the whole palette. There are no gradients, no glow, and no decorative color. Red always means "a rule said no", and green always means "kept".

## Type

- **Instrument Sans** (variable) for interface text and headings. Scale ratio 1.2, base 15px: 12.5 / 15 / 18 / 21.6 / 26 / 31.
- **IBM Plex Mono** only for things that are code: moves (`move(C, table)`), Cypher, ids, numbers in tables.
- Sentence case everywhere. No all-caps labels, no eyebrow labels above headings, and no `A · B · C` meta strings.

## Layout

```
+-------------------------------------------------------------------+
| SYSTEM2-RL   Watch  Benchmark  Rules  Memory  Fork lab  Live      |
+----------------------+-----------------------+--------------------+
| World (the board)    | Search lines          | Ledger             |
| domain-specific      | tree of moves:        | model calls, tokens|
| drawing of the       | green kept, red cut,  | $, forks, cut by   |
| current state        | bold = chosen path    | rule (bars)        |
|                      |                       | Rejection slip     |
+----------------------+-----------------------+--------------------+
| timeline: every event, scrub with arrow keys, play/pause on space |
+-------------------------------------------------------------------+
```

- Left-aligned. The grid is 12 columns; the board uses 4, the lines 5, the ledger 3. Below 1100px the ledger moves under the lines. Below 720px the panels stack.
- Spacing base is 4px. Spacing is tight inside a panel (8/12) and wider between panels (20).
- Radius: 4px on controls, 0 on panels. There is one shadow, a 1px border.

## Signature move: the rejection slip

Every pruned move can be opened as a slip that shows the move, the rule's plain sentence, the violation row Relate returned, and the Cypher that produced it. It is the product's whole argument in one component, so it gets the boldness and everything else stays quiet.

## Motion

- Motion only shows what changed: a new branch draws in over 160ms with ease-out, and a pruned branch flashes red once.
- The timeline plays at 1x, 4x or 16x. Nothing moves on its own except a playing timeline.
- `prefers-reduced-motion`: no transitions, and the timeline steps without animation.

## Components and states

- Buttons have default, hover, active, focus-visible (2px `--ink` outline, 2px offset), disabled and busy states. The primary button is ink on paper, not colored.
- Tables left-align text and right-align numbers with tabular figures. Rows have light separators.
- Empty states say what to do: "No runs published yet. Run `pnpm s2rl bench publish --run <name>`."
- Errors say what happened and how to fix it, without apologizing.

## Accessibility

- Contrast is AA or better. Semantic colors are paired with a glyph (a check for kept, a cross for pruned), so meaning never relies on color alone. Glyphs are inline SVG (`apps/web/src/components/Icon.tsx`): the Unicode characters rendered as empty boxes in the first screenshots.
- Everything works from the keyboard: Tab order follows reading order, `Space` toggles play, `←`/`→` step, `Home`/`End` jump.
- Click targets are at least 24px.

## Charts

- One line per setup. Only the headline pair (the model with Relate, and the same model alone) carries 95% interval bars and a heavier line; the first version drew bars for every series and read as noise.
- Series are offset by a few pixels so equal points stay visible. Controls are dotted and hidden by default; the checkboxes in each table bring them back.
- Dollar columns appear only when a setup has a published price. Free endpoints show calls and tokens instead of a fake $0.

## Slop audit (2026-11-29, second pass)

Rendered pages were checked at 1440 px with Playwright screenshots. Fixed in this pass: glyph boxes (now SVG), heavy interval bars, a large search tree opening on an empty corner (now the main line plus alternatives, scrolled to the focused node), and $0 price columns for unpriced models.

## Slop audit (2026-11-29)

Checked against the tells in the skill: no gradient, no glassmorphism, no purple or indigo, no cream-and-terracotta, no icon-tile feature cards, no hero metric with gradient text, no eyebrow labels, no `→` appended to links, and no fade-up on scroll. Mono is used for code only. Result: pass. Re-run the audit after any visual change.
