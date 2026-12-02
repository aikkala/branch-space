// Where the branch picture's "Click a commit dot…" hint goes, so it never covers the colour key or the task list's
// buttons in the bottom-left corner (on a tablet-sized window, about 820px wide, they meet in the middle).
// Pure arithmetic on boxes measured on the page ({ left, right, top, bottom } in screen pixels), see App.jsx.

export const HINT_GAP = 8;

const overlaps = (a, b, gap) =>
  a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;
const sideBySide = (a, b, gap) => a.left < b.right + gap && a.right > b.left - gap;
const visible = (r) => r && r.right - r.left > 0 && r.bottom - r.top > 0;

// The hint's usual box (`hint`, where it sits when not moved), the boxes it must keep clear of (`obstacles`; empty or
// hidden ones are skipped) and the picture's box (`stage`). Returns { lift } — how many pixels to move it up (0 when
// nothing is in the way) — or { hidden: true } when moving it up far enough would take it past the lower half of the
// picture, where it would no longer read as a note at the bottom.
export function placeHint(hint, obstacles, stage, gap = HINT_GAP) {
  if (!visible(hint)) return { lift: 0 };
  const inWay = obstacles.filter(visible).filter((o) => sideBySide(hint, o, gap));
  // Only a real overlap moves it (its usual place sits just 4px under the key's, which reads fine); once moved it
  // keeps `gap` clear of everything.
  if (!inWay.some((o) => overlaps(hint, o, 0))) return { lift: 0 };
  // Raise it above everything beside it, again and again in case the raised box meets a taller one.
  let lift = 0;
  for (let i = 0; i <= inWay.length; i++) {
    const box = { ...hint, top: hint.top - lift, bottom: hint.bottom - lift };
    const hit = inWay.filter((o) => overlaps(box, o, gap));
    if (!hit.length) break;
    lift = hint.bottom - Math.min(...hit.map((o) => o.top)) + gap;
  }
  const height = stage ? stage.bottom - stage.top : Infinity;
  if (hint.top - lift < (stage ? stage.top : -Infinity) + height / 2) return { hidden: true };
  return { lift: Math.round(lift) };
}
