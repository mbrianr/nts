/**
 * Line diff for research proposals. Pure, deterministic and dependency-free.
 * It is intentionally bounded: very large pairs fall back to a prefix/suffix
 * diff instead of allocating a quadratic matrix.
 */

export type DiffLineType = "same" | "add" | "remove" | "gap";

export interface DiffLine {
  type: DiffLineType;
  text: string;
  beforeLine?: number;
  afterLine?: number;
}

export interface DiffResult {
  lines: DiffLine[];
  additions: number;
  removals: number;
  /** True when the pair was too large for an exact LCS diff. */
  truncated: boolean;
}

interface Op {
  type: "same" | "add" | "remove";
  text: string;
  beforeLine?: number;
  afterLine?: number;
}

const MAX_LCS_CELLS = 600_000;
const MAX_OUTPUT_LINES = 2_000;
const DEFAULT_CONTEXT = 3;

function splitLines(value: string): string[] {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

function exactOps(a: string[], b: string[]): Op[] {
  const width = b.length + 1;
  const dp = new Uint32Array((a.length + 1) * width);

  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ type: "same", text: a[i], beforeLine: i + 1, afterLine: j + 1 });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      ops.push({ type: "remove", text: a[i], beforeLine: i + 1 });
      i++;
    } else {
      ops.push({ type: "add", text: b[j], afterLine: j + 1 });
      j++;
    }
  }
  while (i < a.length) {
    ops.push({ type: "remove", text: a[i], beforeLine: i + 1 });
    i++;
  }
  while (j < b.length) {
    ops.push({ type: "add", text: b[j], afterLine: j + 1 });
    j++;
  }
  return ops;
}

function fallbackOps(a: string[], b: string[]): Op[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const ops: Op[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "same", text: a[i], beforeLine: i + 1, afterLine: i + 1 });
  }
  for (let i = prefix; i < a.length - suffix; i++) {
    ops.push({ type: "remove", text: a[i], beforeLine: i + 1 });
  }
  for (let j = prefix; j < b.length - suffix; j++) {
    ops.push({ type: "add", text: b[j], afterLine: j + 1 });
  }
  for (let i = a.length - suffix; i < a.length; i++) {
    ops.push({
      type: "same",
      text: a[i],
      beforeLine: i + 1,
      afterLine: b.length - (a.length - i) + 1,
    });
  }
  return ops;
}

function compact(ops: Op[], context: number): DiffLine[] {
  const out: DiffLine[] = [];
  let index = 0;
  while (index < ops.length) {
    if (ops[index].type !== "same") {
      out.push(ops[index]);
      index++;
      continue;
    }

    let end = index;
    while (end < ops.length && ops[end].type === "same") end++;
    const count = end - index;
    if (count > context * 2 + 1) {
      for (let i = index; i < index + context; i++) out.push(ops[i]);
      out.push({ type: "gap", text: `… ${count - context * 2} unchanged line(s)` });
      for (let i = end - context; i < end; i++) out.push(ops[i]);
    } else {
      for (let i = index; i < end; i++) out.push(ops[i]);
    }
    index = end;
  }
  return out;
}

export function diffLines(before: string, after: string, context = DEFAULT_CONTEXT): DiffResult {
  const a = splitLines(before);
  const b = splitLines(after);
  const tooLarge = a.length * b.length > MAX_LCS_CELLS;
  const ops = tooLarge ? fallbackOps(a, b) : exactOps(a, b);

  let additions = 0;
  let removals = 0;
  for (const op of ops) {
    if (op.type === "add") additions++;
    else if (op.type === "remove") removals++;
  }

  let lines = compact(ops, Math.max(1, context));
  let truncated = tooLarge;
  if (lines.length > MAX_OUTPUT_LINES) {
    lines = lines.slice(0, MAX_OUTPUT_LINES);
    truncated = true;
  }
  return { lines, additions, removals, truncated };
}
