'use strict';
// Alignment of two sequences of strings: a longest common subsequence after Myers ("An O(ND) Difference Algorithm", 1986).

const MAX_COST = 3000; // differences searched for at once; beyond that the best partial alignment is taken and the search starts again

/** Furthest end point per diagonal for growing cost. Returns { path: [snake ends], x, y }: aligned prefix a[..x), b[..y). */
function search(a, b, fromA, fromB) {
  const n = a.length - fromA;
  const m = b.length - fromB;
  const limit = Math.min(n + m, MAX_COST);
  const v = new Int32Array(2 * limit + 3);
  const history = [];
  const at = limit + 1;
  for (let d = 0; d <= limit; d++) {
    history.push(v.slice(at - d - 1, at + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[at + k - 1] < v[at + k + 1]) ? v[at + k + 1] : v[at + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[fromA + x] === b[fromB + y]) {
        x++;
        y++;
      }
      v[at + k] = x;
      if (x >= n && y >= m) return { history, d, k };
    }
  }
  // too different: continue from the diagonal that got furthest
  let best = 0;
  let where = -1;
  for (let k = -limit; k <= limit; k += 2) {
    const x = Math.min(v[at + k], n);
    const y = x - k;
    if (y >= 0 && y <= m && x + y > where) {
      where = x + y;
      best = k;
    }
  }
  return { history, d: limit, k: best, x: Math.min(v[at + best], n) };
}

/** Pairs [i, j] with a[i] === b[j], both increasing. */
function align(a, b) {
  const pairs = [];
  let fromA = 0;
  let fromB = 0;
  while (fromA < a.length && fromB < b.length) {
    const { history, d, k: endK, x: endX } = search(a, b, fromA, fromB);
    const part = [];
    let k = endK;
    let x = endX === undefined ? a.length - fromA : endX;
    const stopA = fromA + x;
    const stopB = fromB + x - k;
    for (let cost = d; cost >= 0; cost--) {
      const v = history[cost]; // state before this round; index 0 is diagonal -cost - 1
      const value = q => v[q + cost + 1];
      const down = k === -cost || (k !== cost && value(k - 1) < value(k + 1));
      const before = down ? k + 1 : k - 1;
      const start = cost === 0 ? 0 : down ? value(k + 1) : value(k - 1) + 1;
      while (x > start) {
        x--;
        part.push([fromA + x, fromB + x - k]);
      }
      if (cost > 0) {
        x = value(before);
        k = before;
      }
    }
    pairs.push(...part.reverse());
    if (stopA === fromA && stopB === fromB) break;
    fromA = stopA;
    fromB = stopB;
  }
  return pairs;
}

module.exports = { align };
