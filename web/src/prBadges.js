// Where the "PR #N" badge (and the "Hide this line" button) of each open PR's dashed line goes, so they aren't
// behind a branch's name, a dot, a flag or each other. All in the picture's own coordinates (see layout.js).

import { textWidth, labelOffsetY, DX, LABEL_DX } from './layout.js';

const HEIGHT = 18;
/** Empty space wanted around a badge (px). */
const MARGIN = 3;
/** When nothing on the line itself is clear: how far above or below the line to try (px), nearest first. */
const OFF_LINE = [16, 28];

export const HIDE_LABEL = '✕ Hide this line';

/**
 * The words on a PR line's badge, its one label: the PR and where it would go in ("PR #6 → main"), saying "clashes"
 * when it does; null while the PR has no number yet.
 */
export const prBadgeText = (link) => (link.number != null ? `PR #${link.number}${link.base ? ` → ${link.base}` : ''}${link.conflict ? ' · clashes' : ''}` : null);

/** How wide the rounded box around a badge's or button's words is (px). */
export const pillWidth = (text) => textWidth(text, 10.5) + 12;

/** Room for the pulsing dot in front of the words of Claude's mark while Claude is busy (px). */
const DOT_ROOM = 9;
/** The space between a PR's badge and Claude's mark beside it (px). */
const MARK_GAP = 3;

/**
 * How a PR's badge and Claude's small mark beside it (see claudeReviewSummary's `short`; none when `mark` is null)
 * sit in a row: its whole width, and the centres of the badge and the mark from the row's middle, with the mark's
 * own width. `busy` leaves room for the pulsing dot in the mark.
 */
export function badgeRow(text, mark = null, busy = false) {
  const badge = pillWidth(text);
  if (!mark) return { width: badge, badgeX: 0, markX: null, markWidth: 0 };
  const markWidth = pillWidth(mark) + (busy ? DOT_ROOM : 0);
  const width = badge + MARK_GAP + markWidth;
  return { width, badgeX: -width / 2 + badge / 2, markX: width / 2 - markWidth / 2, markWidth };
}

const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
const around = (x, y, halfW, halfH = halfW) => box(x - halfW, y - halfH, x + halfW, y + halfH);

/**
 * The parts of the picture a badge should not sit on: every branch's name and the text under it, the end-dots,
 * commits, remote markers, release flags, the "Your project folder" pin, the rings where PRs would come in, and the
 * rows of PRs from someone else's copy (their end-dot, label and tag).
 * `lines`, `nodes`, `remoteMarks`, `releaseMarks` and `forkLines` are layout's; `nameWidth(line)` is how wide the first
 * row of a branch's label is and `subText(line)` the small text under its name (or null); `pin` is { node, width, rows }.
 */
export function pictureObstacles({ lines, nodes = new Map(), remoteMarks = [], releaseMarks = [], links = [], forkLines = [], pin = null, nameWidth, subText = () => null }) {
  const out = [];
  for (const f of forkLines) {
    const x = f.tip.x + LABEL_DX;
    const y = f.tip.y + labelOffsetY(f.lane);
    out.push(around(f.tip.x, f.tip.y, 11));
    out.push(box(x, y - 12, x + f.labelWidth, y + 22));
  }
  for (const l of lines) {
    if (!l.name || !l.tip) continue;
    const x = l.tip.x + LABEL_DX;
    const y = l.tip.y + labelOffsetY(l.lane);
    out.push(around(l.tip.x, l.tip.y, 11));
    out.push(box(x, y - 12, x + nameWidth(l), y + 4));
    const sub = subText(l);
    if (sub) out.push(box(x, y + 5, x + textWidth(sub, 11.5), y + 20));
  }
  for (const n of nodes.values()) out.push(around(n.x, n.y, 6));
  for (const m of remoteMarks) {
    const half = textWidth(m.names.join(', '), 11) / 2;
    out.push(box(m.node.x - half, m.node.y + m.labelY - 11, m.node.x + half, m.node.y + m.labelY + 3));
  }
  for (const m of releaseMarks) {
    const x = m.node.x + m.dx - 6;
    out.push(box(x, m.node.y + m.labelY - 11, x + m.width, m.node.y + m.labelY + 7));
  }
  if (pin?.node) {
    const { x, y } = pin.node;
    out.push(box(x - 7, y - 30, x + 7, y - 6));
    if (pin.width) out.push(box(x - 12 - pin.width, y - 22 - 13 * ((pin.rows ?? 1) - 1) - 11, x - 12, y - 19));
  }
  for (const l of links) if (l.landing) out.push(around(l.landing.x, l.landing.y, 6));
  return out;
}

/**
 * Points along a PR's dashed line, from its branch's end-dot to where it comes in: those prLinks gives (see prPath), or
 * for a link without them an S-bend from `from` to `to`.
 */
function alongLine({ from, to, points: given = null }) {
  if (given?.length) return [...given];
  const bendX = Math.max(from.x, to.x - DX);
  const points = [];
  for (let x = from.x; x < bendX; x += 5) points.push({ x, y: from.y });
  const half = (to.x - bendX) / 2;
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(to.x - bendX), Math.abs(to.y - from.y)) / 4));
  const cubic = (t, a, b, c, d) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    points.push({ x: cubic(t, bendX, bendX + half, to.x - half, to.x), y: cubic(t, from.y, from.y, to.y, to.y) });
  }
  return points;
}

const area = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** The first of `spots` where a box of `width` covers nothing in `taken`; else the one that covers the least. */
function clearest(spots, width, taken) {
  let best = null;
  let least = Infinity;
  for (const spot of spots) {
    const b = around(spot.x, spot.y, width / 2 + MARGIN, HEIGHT / 2 + MARGIN);
    let covered = 0;
    for (const t of taken) {
      covered += area(b, t);
      if (covered >= least) break;
    }
    if (covered < least) {
      best = spot;
      least = covered;
      if (!covered) break;
    }
  }
  return best;
}

/**
 * Places each PR line's badge on the clear spot of its own line nearest the middle; when the whole line is covered,
 * just above or below it, and failing that where it covers the least. `links` are prLinks'; `obstacles` the boxes to
 * keep clear of (see pictureObstacles); `mark(link)` (optional) is Claude's mark beside the badge ({ short, busy } or
 * null), which the badge keeps room for. Resolves to a Map from each link to { badge, hide }: the centres of its badge
 * row (badge and mark together; null without a PR number) and of its "Hide this line" button, which goes right by it.
 */
export function placePrBadges(links, obstacles = [], { mark = () => null } = {}) {
  const rowWidth = (link) => {
    const m = mark(link);
    return badgeRow(prBadgeText(link), m?.short ?? null, !!m?.busy).width;
  };
  const taken = [...obstacles];
  const places = new Map();
  for (const link of links) {
    const text = prBadgeText(link);
    if (!text) continue;
    const { mid } = link;
    const nearest = (points) => points.sort((p, q) => Math.hypot(p.x - mid.x, p.y - mid.y) - Math.hypot(q.x - mid.x, q.y - mid.y));
    const line = alongLine(link);
    const spots = [
      ...nearest([mid, ...line]),
      ...OFF_LINE.flatMap((dy) => nearest(line.flatMap((p) => [{ x: p.x, y: p.y - dy }, { x: p.x, y: p.y + dy }]))),
    ];
    const width = rowWidth(link);
    const badge = clearest(spots, width, taken);
    taken.push(around(badge.x, badge.y, width / 2, HEIGHT / 2));
    places.set(link, { badge });
  }
  // The buttons come after every badge, so a button (shown for the picked line only) never pushes a badge about.
  const width = pillWidth(HIDE_LABEL);
  for (const link of links) {
    const badge = places.get(link)?.badge ?? null;
    let spots = [link.mid];
    if (badge) {
      const beside = (rowWidth(link) + width) / 2 + 6;
      spots = [[0, 22], [0, -22], [beside, 0], [-beside, 0], [0, 44], [0, -44]].map(([dx, dy]) => ({ x: badge.x + dx, y: badge.y + dy }));
    }
    places.set(link, { badge, hide: clearest(spots, width, taken) });
  }
  return places;
}
