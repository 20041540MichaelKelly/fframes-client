// @ts-check
/**
 * Text layout shared by every renderer. Measurement is injected so this stays
 * pure: the browser passes canvas `measureText`, tests pass a fixed-width stub.
 */

/** @typedef {(text: string) => number} Measure */

/**
 * Greedy word wrap. Respects explicit newlines; a single word wider than the
 * line is kept whole rather than split mid-word.
 * @param {string} text @param {number} maxWidth @param {Measure} measure
 * @returns {string[]}
 */
export function wrapText(text, maxWidth, measure) {
  const lines = [];
  for (const para of String(text ?? '').split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (!line || measure(candidate) <= maxWidth) line = candidate;
      else { lines.push(line); line = word; }
    }
    lines.push(line);
  }
  // Drop trailing empty lines, keep intentional blank lines in the middle.
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Type scale derived from the frame's short edge, so a 9:16 story and a 16:9
 * landscape export look like the same design.
 * @param {{width: number, height: number}} size
 */
export function metrics({ width, height }) {
  const base = Math.min(width, height);
  return {
    caption: Math.round(base * 0.045),
    headline: Math.round(base * 0.088),
    sub: Math.round(base * 0.04),
    title: Math.round(base * 0.03),
    pad: Math.round(base * 0.055),
    radius: Math.round(base * 0.018),
    bar: Math.max(4, Math.round(base * 0.008)),
  };
}

/** CSS font shorthand. */
export const font = (/** @type {number} */ px, /** @type {string} */ family, weight = 600) =>
  `${weight} ${px}px ${family}`;
