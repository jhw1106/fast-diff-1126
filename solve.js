// diff-speed-01: a faster drop-in for makefun-diff 1.0.0.
//
// The same answer, byte for byte: the common prefix of lines is kept, then the common suffix of
// what is left; between them Myers's greedy search from the first lines, keeping on each diagonal
// the path reaching furthest into the old text and, when a deletion and an insertion reach the
// same point, the deletion's, never moving past either text's end, pruning no edge diagonal, and
// following every run of lines equal in both as far as it goes; the first path to reach both ends
// is the script. The patch is then built exactly as makefun-diff builds it.
//
// Speed over the house baseline comes from data layout, not from a different algorithm:
//  - lines are interned to small integer ids (one shared table for both texts), so every line
//    comparison in the search and in the prefix/suffix trims is an integer comparison;
//  - the search keeps its diagonals in flat Int32Array rows (one row per edit distance, kept as
//    the backtracking trace) instead of allocating a linked path object per (d, k) cell;
//  - the rows are padded with a no-path sentinel on both sides, so candidate reads need no
//    per-cell bounds check, and the insertion candidate of one diagonal is carried forward as
//    the deletion candidate of the next, halving the row reads; the snake limit and the
//    insertion test share one value, lim = min(N, M + k);
//  - the patch is built from the id arrays and the intern table, with no per-line string work
//    beyond the output itself.
//
// No heuristic anywhere: every step above reproduces makefun-diff's rule exactly.

/** No path on a diagonal: distinct from any real x (which is >= -1). */
const NO_PATH = -2147483648;

/** Op kinds, in the order the patch lists them inside a change run. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Intern every line of both texts to an integer id; one shared table, so equal lines share an id. */
function internLines(oldText, newText) {
  const map = new Map();
  const table = [];
  const idsFor = (text) => {
    const ids = [];
    let start = 0;
    for (;;) {
      const nl = text.indexOf('\n', start);
      if (nl === -1) break;
      const line = text.slice(start, nl + 1);
      let id = map.get(line);
      if (id === undefined) {
        id = table.length;
        map.set(line, id);
        table.push(line);
      }
      ids.push(id);
      start = nl + 1;
    }
    if (start < text.length) {
      const line = text.slice(start);
      let id = map.get(line);
      if (id === undefined) {
        id = table.length;
        map.set(line, id);
        table.push(line);
      }
      ids.push(id);
    }
    return Int32Array.from(ids);
  };
  return { a: idsFor(oldText), b: idsFor(newText), table };
}

/**
 * The runs of the edit script of a into b: [{ kind, count }], in order.
 * a and b are the middle sections (after prefix/suffix trim), as Int32Array line ids.
 * The forward search stores one Int32Array row of furthest x per diagonal k for every d;
 * the script is recovered by walking that trace back from the first (d, k) to reach both ends,
 * re-deciding each step with the same candidate rule the forward pass used.
 *
 * The rows are padded: row d is an Int32Array(2d + 5) with diagonal k at index k + d + 2, so
 * the two slots either side of the used range hold NO_PATH and every candidate read is in
 * bounds, with no per-cell bounds check in JavaScript. The insertion candidate of one k is
 * the deletion candidate of the next k + 2, so it is carried in a local instead of read twice.
 * The snake's limit and the insertion test share one value, lim = min(N, M + k): a real xIns
 * is always < N, so xIns < lim is exactly the insertion test xIns - k < M.
 */
function editRuns(a, b) {
  const N = a.length;
  const M = b.length;
  if (N === 0) return M === 0 ? [] : [{ kind: INSERT, count: M }];
  if (M === 0) return [{ kind: DELETE, count: N }];

  const maxD = N + M;
  const trace = new Array(maxD + 1);

  // d = 0: the snake from (-1, -1).
  let v = new Int32Array(5);
  v[0] = NO_PATH;
  v[1] = NO_PATH;
  v[3] = NO_PATH;
  v[4] = NO_PATH;
  let x = -1;
  let y = -1;
  while (x + 1 < N && y + 1 < M && a[x + 1] === b[y + 1]) {
    x++;
    y++;
  }
  v[2] = x;
  trace[0] = v;
  let D = 0;
  let K = 0;
  let found = x + 1 >= N && y + 1 >= M;

  for (let d = 1; d <= maxD && !found; d++) {
    const cur = new Int32Array(2 * d + 5);
    cur[0] = NO_PATH;
    cur[1] = NO_PATH;
    cur[2 * d + 3] = NO_PATH;
    cur[2 * d + 4] = NO_PATH;
    trace[d] = cur;
    const prev = trace[d - 1];
    let xPrev = NO_PATH; // prev[j - 2]: the deletion candidate, carried from the previous k
    for (let j = 2, k = -d; k <= d; k += 2, j += 2) {
      const xDel = xPrev;
      const xIns = prev[j];
      const lim = M + k < N ? M + k : N;
      const canDel = xDel !== NO_PATH && xDel + 1 < N;
      const canIns = xIns !== NO_PATH && xIns < lim;
      if (!canDel && !canIns) {
        cur[j] = NO_PATH;
        xPrev = xIns;
        continue;
      }
      // The deletion's point when both reach one point: byDel >= byIns.
      const byDel = canDel ? xDel + 1 : -2;
      const byIns = canIns ? xIns : -2;
      let xx = byDel >= byIns ? byDel : byIns;
      while (xx + 1 < lim && a[xx + 1] === b[xx + 1 - k]) {
        xx++;
      }
      cur[j] = xx;
      if (xx + 1 >= N && xx - k + 1 >= M) {
        D = d;
        K = k;
        found = true;
        break;
      }
      xPrev = xIns;
    }
  }
  if (!found) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack: each step contributes one edit and the keep-run after it.
  const rev = [];
  let k = K;
  x = trace[D][K + D + 2];
  for (let d = D; d > 0; d--) {
    const prev = trace[d - 1];
    const j = k + d + 2;
    const xDel = prev[j - 2];
    const xIns = prev[j];
    const lim = M + k < N ? M + k : N;
    const canDel = xDel !== NO_PATH && xDel + 1 < N;
    const canIns = xIns !== NO_PATH && xIns < lim;
    const byDel = canDel ? xDel + 1 : -2;
    const byIns = canIns ? xIns : -2;
    if (byDel >= byIns) {
      const keep = x - byDel;
      if (keep > 0) rev.push([KEEP, keep]);
      rev.push([DELETE, 1]);
      k = k - 1;
      x = xDel;
    } else {
      const keep = x - byIns;
      if (keep > 0) rev.push([KEEP, keep]);
      rev.push([INSERT, 1]);
      k = k + 1;
      x = xIns;
    }
  }
  // The d = 0 snake from (-1, -1) to (x, x).
  const keep0 = x + 1;
  if (keep0 > 0) rev.push([KEEP, keep0]);

  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const kind = rev[i][0];
    const count = rev[i][1];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** makefun-diff 1.0.0's patch of oldText into newText. */
function diffPatch(oldText, newText) {
  const { a, b, table } = internLines(oldText, newText);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', table[a[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', table[a[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', table[b[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', table[a[at]]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  return diffPatch(input.old, input.new);
}
