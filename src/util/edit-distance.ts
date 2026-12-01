/** The edit table's first row and column: the distance from an empty string. */
function fromEmpty(i: number, j: number): number {
  if (i === 0) return j;
  if (j === 0) return i;
  return 0;
}

function substitution(x: string | undefined, y: string | undefined): number {
  if (x === y) return 0;
  return 1;
}

/** Pure: edit distance where swapping two neighbouring letters is one edit, for "did you mean". */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => fromEmpty(i, j)),
  );
  const at = (i: number, j: number): number => d[i]?.[j] ?? 0;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = substitution(a[i - 1], b[j - 1]);
      let best = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, at(i - 2, j - 2) + 1);
      }
      (d[i] as number[])[j] = best;
    }
  }
  return at(a.length, b.length);
}
