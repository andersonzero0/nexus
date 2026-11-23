export type DiffLine = { readonly type: "equal" | "add" | "remove"; readonly line: string };

/** Line-level diff by longest common subsequence (spec 004: compare a Custom base with the current default). Deterministic. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  // lcs[i * w + j] = length of the LCS of a[i..] and b[j..]
  const w = b.length + 1;
  const lcs = new Array<number>((a.length + 1) * w).fill(0);
  const at = (i: number, j: number): number => lcs[i * w + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ type: "equal", line: a[i] ?? "" });
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      out.push({ type: "remove", line: a[i] ?? "" });
      i++;
    } else {
      out.push({ type: "add", line: b[j] ?? "" });
      j++;
    }
  }
  while (i < a.length) out.push({ type: "remove", line: a[i++] ?? "" });
  while (j < b.length) out.push({ type: "add", line: b[j++] ?? "" });
  return out;
}
