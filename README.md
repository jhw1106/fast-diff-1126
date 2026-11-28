# diff-speed-01: a faster drop-in for makefun-diff 1.0.0

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/jhw1106/fast-diff-1126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/jhw1106/fast-diff-1126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

`run(input)` returns exactly what makefun-diff 1.0.0 returns for `{ old, new }`: the
`makefun-diff/1` patch — common prefix kept, then common suffix, then Myers's greedy search
from the first lines (deletion preferred over insertion on ties, no edge pruning, snakes
followed to the end), hunks with 3 lines of context, merged when at most 6 kept lines apart,
`%` after a line with no trailing newline, header alone for identical texts.

## How it differs from the baseline

The house baseline runs makefun-diff itself: jsdiff-style linked path objects, one allocation
per (d, k) cell, and string comparisons for every line. This entry runs the *same* search,
but on a different layout:

- **Lines are interned to integer ids** (one shared table for both texts), so every line
  comparison in the trims and in the snakes is an integer comparison.
- **The search state is flat Int32Array rows** — one row per edit distance, kept as the
  backtracking trace — instead of a linked path object per cell. The script is recovered by
  walking the trace back from the first (d, k) to reach both ends, re-deciding each step with
  the same candidate rule the forward pass used.
- **The rows are padded** with a no-path sentinel on both sides, so candidate reads need no
  per-cell bounds check, and the insertion candidate of one diagonal is carried forward as
  the deletion candidate of the next, halving the row reads. The snake limit and the
  insertion test share one value, `lim = min(N, M + k)`.
- **Early exits** for identical texts (header alone), empty inputs, and single-sided diffs;
  the patch is built from the id arrays and the intern table with no per-line string work
  beyond the output itself.

No heuristic anywhere: no histogram, no pruning, no approximation. Every step reproduces
makefun-diff's rule exactly, so the output is byte-identical on every input.

## Practice-set results

- **Accuracy: 4/4 cases byte-identical** to the practice reference (`practice/reference/expected.json`).
- **Speed** (practice set, 4 cases; medians of 7 runs):
  - `run()` CPU time, in-process alternating A/B: this entry ~0.50 s vs the house
    baseline ~1.36 s — **~2.7× faster** on the diff itself (~125 ms vs ~340 ms per case).
  - End-to-end fresh `node main.ts` process (wall): this entry ~0.80 s vs the baseline
    ~1.55 s — **~1.9× faster**; the remaining time is the shared driver (Node startup,
    reading and parsing `cases.json`, writing `answers.json`), identical for both.

## Layout

- `solve.js` — the drop-in: dependency-free ES module, `run(input)`.
- `main.ts` — the harness driver (the house baseline's driver, unchanged): reads
  `/input/cases.json`, answers each case with `run()`, writes `/output/answers.json`.
- `LICENSE` — MIT.
