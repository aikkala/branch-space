/**
 * The packages a branch added, from the "New packages this branch needs: …" line Claude writes in its final summary
 * (see server/projectEnv.js, which asks for it). Markdown around the line (bold, a leading "- ") is allowed.
 *
 * Returns the text after the colon (for example "numpy 2.1, pandas 2.2"), or null when there is no such line or it
 * says there are none.
 */
export function newPackages(summary) {
  if (!summary) return null;
  const mark = /^[\s>*_`#-]*New packages this branch needs[*_`]*\s*:[*_`]*\s*(.*)$/i;
  const lines = String(summary).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(mark);
    if (!m) continue;
    const text = m[1].replace(/[*_`]+$/, '').replace(/\s+/g, ' ').trim();
    if (!text || /^(none|nothing|no|n\/a|-|–)\b\.?$/i.test(text)) return null;
    return text;
  }
  return null;
}
