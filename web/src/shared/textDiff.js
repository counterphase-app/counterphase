/**
 * Pure line-by-line diff for before/after previews (e.g. algorithm override proposals).
 * Zero DOM; shared between server and web client.
 */

const MAX_LCS_CELLS = 40_000;

const toLines = (text) => {
  const str = String(text ?? '').replace(/\r\n?/g, '\n');
  if (!str) return [];
  return str.endsWith('\n') ? str.slice(0, -1).split('\n') : str.split('\n');
};

/**
 * Compute a line diff between `beforeText` and `afterText`.
 * @param {string} beforeText
 * @param {string} afterText
 * @returns {{ type: 'same' | 'del' | 'add', text: string }[]}
 */
export function diffLines(beforeText, afterText) {
  const before = toLines(beforeText);
  const after = toLines(afterText);
  if (!before.length && !after.length) return [];

  // Trim shared prefix and suffix first to keep the LCS table small.
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let endB = before.length - 1;
  let endA = after.length - 1;
  while (endB >= start && endA >= start && before[endB] === after[endA]) {
    endB -= 1;
    endA -= 1;
  }

  const prefix = before.slice(0, start).map((text) => ({ type: /** @type {const} */ ('same'), text }));
  const suffix = before.slice(endB + 1).map((text) => ({ type: /** @type {const} */ ('same'), text }));
  const midB = before.slice(start, endB + 1);
  const midA = after.slice(start, endA + 1);

  if (!midB.length && !midA.length) return prefix;
  if (!midB.length) return [...prefix, ...midA.map((text) => ({ type: /** @type {const} */ ('add'), text })), ...suffix];
  if (!midA.length) return [...prefix, ...midB.map((text) => ({ type: /** @type {const} */ ('del'), text })), ...suffix];

  // Fallback for very large files: show removed block then added block without quadratic memory.
  if (midB.length * midA.length > MAX_LCS_CELLS) {
    return [
      ...prefix,
      ...midB.map((text) => ({ type: /** @type {const} */ ('del'), text })),
      ...midA.map((text) => ({ type: /** @type {const} */ ('add'), text })),
      ...suffix,
    ];
  }

  const m = midB.length;
  const n = midA.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = midB[i] === midA[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  /** @type {{ type: 'same' | 'del' | 'add', text: string }[]} */
  const middle = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midB[i] === midA[j]) {
      middle.push({ type: 'same', text: midB[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      middle.push({ type: 'del', text: midB[i] });
      i += 1;
    } else {
      middle.push({ type: 'add', text: midA[j] });
      j += 1;
    }
  }
  while (i < m) { middle.push({ type: 'del', text: midB[i] }); i += 1; }
  while (j < n) { middle.push({ type: 'add', text: midA[j] }); j += 1; }

  return [...prefix, ...middle, ...suffix];
}
