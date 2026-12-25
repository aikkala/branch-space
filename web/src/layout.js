// Turns commits + branches into positioned "flowing lines".
// x = commit order (oldest left), y = lane. Each branch owns the commits on its
// first-parent chain that no earlier branch claimed, and curves out of the
// branch it forked from.
//
// Remote branches (e.g. origin/feature) are laid out after all local ones. A remote branch with commits that no
// local branch has gets its own line (drawn dashed by the UI); one whose newest commit is already on a local line
// becomes a small marker on that commit instead (`remoteMarks`), unless it is exactly where its local branch of
// the same name is (then the local label says so). Releases (`releases`: [{ name, sha }]) become flags above their
// commit (`releaseMarks`), one per commit, listing every release name it has.
//
// Older history can be folded away (`recent`): only the newest commits are drawn, and lines that began before them
// come in from the left out of a fade (see `history` in the result). x = 0 is then the first commit still drawn.

export const DX = 64;
export const DY = 78;
/** How far past its newest commit a branch's draggable end-dot sits, as a fraction of DX. */
export const TIP = 0.55;

/** Where a branch's name starts, to the right of its end-dot (px). The UI draws the label here. */
export const LABEL_DX = 18;
/** Empty space kept after a branch's name before another line may start on the same lane (px). */
const LABEL_GAP = 24;
/** Space kept after a branch's name before an open PR's dashed line, running on past it, may start to turn (px). */
const PR_TURN_GAP = 10;
/**
 * How far past a branch's end-dot (px) its open PR's dashed line runs straight before turning into where it goes:
 * just past the first row of the label (the name and the notes after it), which that line runs through. The small
 * text under the name lies below the line, so a long "Claude working · …" there doesn't stretch it.
 * `labelWidth` is asked with `{ nameRow: true }`; one that doesn't know that option just gives the whole label's width.
 */
const prTurnAfter = (name, remote, labelWidth) => LABEL_DX + labelWidth(name, { remote, nameRow: true }) + PR_TURN_GAP;
/** Remote-marker names go under their commit, on the first of these rows (px below the commit) that is free. */
export const MARK_ROWS = [26, 40, 54];
/** Release flags (e.g. "v1.4") go above their commit, on the first of these rows (px above the commit) that is free. */
export const RELEASE_ROWS = [-16, -30, -44];
/** Where a release flag starts, sideways from its commit (px): straight above it, or just right of a pin there. */
const RELEASE_SHIFTS = [0, 14];
/** How wide a release flag is for `name` (px): a small flag shape, then the name. */
export const releaseWidth = (name) => textWidth(name, 11) + 18;

/** Rough on-screen width of a text, without a DOM to measure it in. Bold names run about 0.68 em per character; errs a little wide. */
export const textWidth = (text, fontSize) => String(text ?? '').length * fontSize * 0.68;

/** Fallback when the caller doesn't say how wide a label is: the name plus a short "· 3 new commits". */
const defaultLabelWidth = (name) => textWidth(name, 13.5) + 100;

/** How far (in DX) a line drifts in from the faded-out past when older history is folded away. */
export const HISTORY_FADE = 3;
/** How many of the newest commits are drawn until the person asks for more, and how many more each click shows. */
export const RECENT_COMMITS = 40;
export const HISTORY_STEP = 40;
/** Folding away fewer than this many commits isn't worth it: then everything is drawn. */
const MIN_FOLD = 4;

const laneY = (lane) => (lane === 0 ? 0 : lane % 2 ? -Math.ceil(lane / 2) * DY : (lane / 2) * DY);

/**
 * `labelWidth(name, { remote, nameRow })` (optional): how wide, in px, the label drawn next to that branch's end-dot
 * is (with `nameRow`, only its first row: the name and the notes after it). Lanes are packed so no line starts under
 * another branch's label.
 * `recent` (optional): draw only about this many of the newest commits; older ones are folded away. The newest
 * commit of every branch here and the commits in `keep` (e.g. the one the project folder has open) always stay.
 * `pinned` (optional): [{ sha, width, rows }], commits with the "Your project folder" pin drawn just above them, its text
 * (`rows` lines, the widest `width` px) ending just left of the pin. Release flags keep clear of both.
 * `pullRequests` (optional, `[{ branch, base }]`, see openPrList): the dashed line of an open PR runs on along its
 * branch's lane until it turns into the branch it goes into, so that stretch of the lane is kept for it. That is the
 * lane of GitHub's copy of the branch when the branch here is only behind it (`remoteVsLocal`, see prLinks).
 * `combined` (optional): [{ commit, branch, head, steps }], steps that hold a whole branch combined into one (see
 * joinMethod.js); each gets the branch's name under it (`combinedMarks`), placed like a remote marker's. When the
 * step the branch was at (`head`) is drawn too, a line joins the two (`combinedLinks`), and the words get shorter.
 * `lanes` (optional): the rows the lines had last time (the `lanes` of an earlier result). Each line keeps its row
 * while it is still free there; otherwise, and for new lines, the free row nearest the main line. When that leaves the
 * picture TIDY_ROWS or more rows taller than a fresh packing, it is packed afresh instead (`tidied` in the result).
 * `forkPrs` (optional): open PRs from someone else's copy of the project (`openPrs.forks`, see forkPrs.js), each drawn
 * like a branch on a row of its own below all the others (`forkLines` in the result, see placeForkRows).
 * `forkLabelWidth(pr)` (optional) is how wide the label at such a row's tip is (px).
 */
export function layout({ commits, branches, remoteBranches = [], remoteVsLocal = {}, releases = [], combined = [], defaultBranch, labelWidth = defaultLabelWidth, recent = Infinity, keep = [], pinned = [], pullRequests = [], forkPrs = [], forkLabelWidth = null, remote = 'origin', lanes: remembered = null }) {
  commits = orderForCombined(commits, combined);
  const idx = new Map(commits.map((c, i) => [c.sha, i]));
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const owner = new Map(); // sha -> chain id
  const chains = []; // { id, name, own: [sha oldest→newest], forkSha, headSha }

  function claim(id, headSha) {
    const own = [];
    let sha = headSha;
    while (sha && bySha.has(sha) && !owner.has(sha)) {
      owner.set(sha, id);
      own.push(sha);
      sha = bySha.get(sha).parents[0];
    }
    own.reverse();
    return { own, forkSha: sha && owner.has(sha) ? sha : null };
  }

  // Default branch first, then others in order of where they start, so lanes stay stable.
  const def = branches.find((b) => b.name === defaultBranch);
  if (def) chains.push({ id: 0, name: def.name, headSha: def.sha, ...claim(0, def.sha) });

  const rest = branches
    .filter((b) => b.name !== defaultBranch)
    .map((b) => {
      let sha = b.sha;
      let start = idx.get(sha) ?? Infinity;
      const run = new Set(); // the commits this line would claim if it went first
      while (sha && bySha.has(sha) && !owner.has(sha)) {
        run.add(sha);
        start = idx.get(sha);
        sha = bySha.get(sha).parents[0];
      }
      return { b, run, start: start + (owner.has(b.sha) ? 0.5 : 0), head: idx.get(b.sha) ?? Infinity };
    })
    // Two lines that start at the same commit: the one whose newest commit is older claims first (the other one
    // grew out of it), and the name only settles what is still tied. This is only a guess, for when git kept no trail
    // (a fast-forward, or two names on one commit): what merge commits say comes first (see claimOrder).
    .sort((p, q) => p.start - q.start || p.head - q.head || p.b.name.localeCompare(q.b.name));

  for (const { b } of claimOrder(rest, bySha)) {
    const id = chains.length;
    chains.push({ id, name: b.name, headSha: b.sha, ...claim(id, b.sha) });
  }

  // Remote branches: their own line only for commits no local branch has.
  const localSha = new Map(branches.map((b) => [b.name, b.sha]));
  const marks = new Map(); // sha -> [remote branch names]
  const remotes = [...remoteBranches].sort((p, q) => (idx.get(p.sha) ?? Infinity) - (idx.get(q.sha) ?? Infinity) || p.name.localeCompare(q.name));
  for (const r of remotes) {
    if (!bySha.has(r.sha)) continue;
    if (owner.has(r.sha)) {
      if (localSha.get(r.branch) !== r.sha) marks.set(r.sha, [...(marks.get(r.sha) ?? []), r.name]);
      continue;
    }
    const id = chains.length;
    chains.push({ id, name: r.name, remote: true, headSha: r.sha, ...claim(id, r.sha) });
  }

  // Commits no branch points at any more (e.g. deleted after merging): anonymous strands.
  for (let i = commits.length - 1; i >= 0; i--) {
    const c = commits[i];
    if (owner.has(c.sha)) continue;
    const id = chains.length;
    chains.push({ id, name: null, headSha: c.sha, ...claim(id, c.sha) });
  }

  // Fold away older history: everything before `from` is left out.
  const from = foldPoint(commits.length, recent, [...branches.map((b) => b.sha), ...keep].map((sha) => idx.get(sha)));
  const shown = (sha) => (idx.get(sha) ?? -1) >= from;
  const X = (i) => (i - from) * DX;
  const visible = [];
  for (const ch of chains) {
    const ghost = ch.own.length === 0;
    if (ghost ? !shown(ch.headSha) : !shown(ch.own.at(-1))) continue; // wholly in the folded-away past
    const own = ch.own.filter(shown);
    // A line whose start is folded away drifts in from the faded past instead of curving out of its parent.
    ch.cut = own.length < ch.own.length || (ch.forkSha != null && !shown(ch.forkSha));
    if (ch.cut) ch.forkSha = null;
    ch.own = own;
    ch.ghost = ghost;
    visible.push(ch);
  }

  // Pack chains into lanes so lines that don't overlap in x can share a lane, as close to the main line as there
  // is room. Each lane keeps the stretches of x it is busy for, so an old line can still use the empty stretch
  // before a newer one on a lane near the main line.
  for (const ch of visible) {
    const ghost = ch.ghost;
    const headX = ghost ? (idx.get(ch.headSha) ?? 0) + 0.9 : idx.get(ch.own.at(-1));
    const startX = ch.cut ? from - HISTORY_FADE : ch.forkSha ? idx.get(ch.forkSha) : idx.get(ch.own[0]) ?? headX;
    ch.span = [startX, headX];
    // Named branches stick out a little past their last commit (the end-dot) and have their name written after
    // that, so reserve room for both: no other line on this lane may start before the name has ended.
    let end = headX + 0.6;
    if (ch.name) {
      const tipX = headX + (ghost ? 0 : TIP);
      ch.labelEnd = tipX + (LABEL_DX + labelWidth(ch.name, { remote: !!ch.remote }) + LABEL_GAP) / DX;
      ch.nameRowEnd = tipX + prTurnAfter(ch.name, !!ch.remote, labelWidth) / DX;
      end = Math.max(end + (ghost ? 0 : TIP), ch.labelEnd + 0.5);
    }
    ch.busy = [startX, end];
  }
  // An open PR's dashed line runs on from its branch's end-dot along the same lane, past the branch's name, and only
  // turns into the branch it goes into near that branch's end (see prLinks). Keep the lane clear until then, so the
  // dashed line gets the lane to itself instead of running through another branch placed further along it.
  const byName = new Map(visible.filter((ch) => ch.name).map((ch) => [ch.name, ch]));
  const findChain = (name) => (name ? byName.get(name) ?? byName.get(`${remote}/${name}`) : null);
  const tipAt = (ch) => ch.span[1] + (ch.ghost ? 0 : TIP);
  let prReach = -Infinity; // the furthest column a dashed PR line reaches, so the picture is fitted with it in view
  for (const { branch, base } of pullRequests ?? []) {
    const src = prSource(branch, (n) => byName.get(n), remoteVsLocal, remote);
    const dst = findChain(base);
    if (!src || !dst || src === dst || src.id === 0) continue;
    const toX = Math.max(tipAt(dst), (src.nameRowEnd ?? tipAt(src)) + 1);
    src.busy[1] = Math.max(src.busy[1], toX + 0.5);
    prReach = Math.max(prReach, toX);
  }
  // The line from a branch to the step it was combined into (see combinedLinks below) runs along the branch's lane
  // too, so that stretch is kept clear of other branches as well.
  const joined = (combined ?? []).filter((c) => c.head && shown(c.head) && shown(c.commit) && owner.get(c.head) !== owner.get(c.commit));
  const visibleById = new Map(visible.map((ch) => [ch.id, ch]));
  for (const { head, commit } of joined) {
    const busy = visibleById.get(owner.get(head)).busy;
    busy[1] = Math.max(busy[1], idx.get(commit));
  }
  // Oldest start first (then by name, named lines before unnamed ones), so adding a branch moves few lines.
  const order = visible
    .filter((ch) => ch.id !== 0)
    .sort((p, q) => p.busy[0] - q.busy[0] || (p.name == null) - (q.name == null) || (p.name ?? '').localeCompare(q.name ?? '') || p.id - q.id);
  for (const ch of visible) if (ch.id === 0) ch.lane = 0;
  // Each line keeps the row it had last time (`lanes`, see laneKeys) while that row is still free, so small changes
  // don't reshuffle the picture. Only when that leaves the picture clearly taller than a fresh packing would be is it
  // packed afresh (see TIDY_ROWS).
  const fresh = packLanes(order, null);
  const sticky = remembered && typeof remembered === 'object' ? packLanes(order, remembered) : fresh;
  const tidied = sticky !== fresh && rowsTall(sticky) - rowsTall(fresh) >= TIDY_ROWS;
  const placed = tidied ? fresh : sticky;
  for (const ch of order) ch.lane = placed.get(ch);
  const laneMemory = {};
  const moved = [];
  for (const ch of order) {
    const keys = laneKeys(ch);
    for (const key of keys) laneMemory[key] = ch.lane;
    const before = keys.map((k) => remembered?.[k]).find((l) => Number.isInteger(l) && l >= 1);
    if (before != null && before !== ch.lane && keys[0]) moved.push(keys[0]);
  }

  const nodes = new Map();
  const chainById = new Map(chains.map((ch) => [ch.id, ch]));
  for (const c of commits) {
    if (!shown(c.sha)) continue;
    const ch = chainById.get(owner.get(c.sha));
    nodes.set(c.sha, { x: X(idx.get(c.sha)), y: laneY(ch.lane), commit: c, branch: ch.name, remote: !!ch.remote, chain: ch.id });
  }

  const lines = visible.map((ch) => {
    const points = [];
    if (ch.cut) points.push({ x: -HISTORY_FADE * DX, y: laneY(ch.lane) });
    if (ch.forkSha) points.push(nodes.get(ch.forkSha));
    for (const sha of ch.own) points.push(nodes.get(sha));
    let head = points.at(-1);
    if (ch.ghost) {
      head = { x: X(ch.span[1]), y: laneY(ch.lane) };
      points.push(head);
    }
    // The draggable end-dot: a short way past the newest commit, so it never covers that commit.
    // (A branch with no commits of its own is already drawn clear of any commit.)
    let tip = head;
    if (ch.name && !ch.ghost && head) {
      tip = { x: head.x + TIP * DX, y: head.y };
      points.push(tip);
    }
    return { id: ch.id, name: ch.name, remote: !!ch.remote, lane: ch.lane, points, head, tip, headSha: ch.headSha, cut: !!ch.cut };
  });

  const merges = [];
  for (const c of commits) {
    if (!nodes.has(c.sha)) continue;
    for (const p of c.parents.slice(1)) {
      if (nodes.has(p)) merges.push({ from: nodes.get(p), to: nodes.get(c.sha), branch: nodes.get(c.sha).branch });
    }
  }

  // A branch combined into one step: a line from where the branch was then to that step. Git doesn't join the two, so
  // without it the branch would look abandoned. `carriesOn`: the branch's line goes on past that point (work added
  // later), where the two lines run together at first, so the UI marks the step this one starts from.
  const combinedLinks = joined.map((c) => ({
    ...c, sha: c.commit, from: nodes.get(c.head), to: nodes.get(c.commit), carriesOn: visibleById.get(owner.get(c.head)).own.at(-1) !== c.head,
  }));
  const linked = new Set(combinedLinks.map((l) => l.sha));

  // PRs from someone else's copy: a row each, below everything else (see placeForkRows).
  const forkLines = placeForkRows({
    forkPrs, commits, idx, from, nodes, lines, placed: [...order.map((ch) => ch.lane)], defaultBranch, remote,
    labelWidth: forkLabelWidth ?? ((pr) => defaultLabelWidth(pr?.title ?? '')),
  });
  for (const f of forkLines) prReach = Math.max(prReach, f.reach / DX + from);

  const ys = [...lines.map((l) => l.head?.y ?? 0), ...forkLines.map((f) => f.tip.y)];
  const tipXs = [...lines.map((l) => l.tip?.x ?? 0), ...forkLines.map((f) => f.tip.x)];
  // Remote-marker names sit under their commit. Neighbouring markers (or a branch label nearby) would make
  // them run into each other, so each takes the first row below its commit that is still free.
  const taken = lines
    .filter((l) => l.name && l.tip)
    .map((l) => {
      const x = l.tip.x + LABEL_DX;
      const y = l.tip.y + labelOffsetY(l.lane);
      // Name line plus room for one line of small text under it.
      return { x0: x, x1: x + labelWidth(l.name, { remote: l.remote }), y0: y - 14, y1: y + 20 };
    });
  const remoteMarks = [...marks]
    .filter(([sha]) => nodes.has(sha))
    .map(([sha, names]) => ({ sha, names, node: nodes.get(sha) }))
    .sort((p, q) => p.node.x - q.node.x || p.node.y - q.node.y)
    .map((m) => {
      const half = textWidth(m.names.join(', '), 11) / 2 + 4;
      const boxAt = (dy) => ({ x0: m.node.x - half, x1: m.node.x + half, y0: m.node.y + dy - 11, y1: m.node.y + dy + 3 });
      const labelY = MARK_ROWS.find((dy) => !taken.some((t) => overlaps(t, boxAt(dy)))) ?? MARK_ROWS[0];
      taken.push(boxAt(labelY));
      return { ...m, labelY };
    });

  // A step that holds a whole branch combined into one: the branch's name under it, so its story isn't lost (only how
  // many steps it holds when a line leads to the branch itself).
  const combinedMarks = (combined ?? [])
    .filter((c) => nodes.has(c.commit))
    .map((c) => ({ ...c, sha: c.commit, linked: linked.has(c.commit) }))
    .map((c) => ({ ...c, names: [combinedLabel(c)], node: nodes.get(c.sha) }))
    .sort((p, q) => p.node.x - q.node.x || p.node.y - q.node.y)
    .map((m) => {
      const half = textWidth(m.names[0], 11) / 2 + 4;
      const boxAt = (dy) => ({ x0: m.node.x - half, x1: m.node.x + half, y0: m.node.y + dy - 11, y1: m.node.y + dy + 3 });
      const labelY = MARK_ROWS.find((dy) => !taken.some((t) => overlaps(t, boxAt(dy)))) ?? MARK_ROWS.at(-1);
      taken.push(boxAt(labelY));
      return { ...m, labelY };
    });

  // Release flags sit above their commit, on the first row that is clear of branch names, the "Your project folder" pin
  // and other flags.
  for (const pin of pinned) {
    const n = nodes.get(pin.sha);
    if (!n) continue;
    taken.push({ x0: n.x - 7, x1: n.x + 7, y0: n.y - 30, y1: n.y - 6 });
    if (pin.width) taken.push({ x0: n.x - 12 - pin.width, x1: n.x - 12, y0: n.y - 22 - 13 * ((pin.rows ?? 1) - 1) - 11, y1: n.y - 19 });
  }
  const releaseNames = new Map(); // sha -> names, oldest release first
  for (const r of [...releases].reverse()) {
    if (nodes.has(r.sha)) releaseNames.set(r.sha, [...(releaseNames.get(r.sha) ?? []), r.name]);
  }
  const releaseMarks = [...releaseNames]
    .map(([sha, names]) => ({ sha, names, node: nodes.get(sha) }))
    .sort((p, q) => p.node.x - q.node.x || p.node.y - q.node.y)
    .map((m) => {
      const w = releaseWidth(m.names.join(', '));
      const boxAt = ([dx, dy]) => ({ x0: m.node.x + dx - 6, x1: m.node.x + dx - 6 + w, y0: m.node.y + dy - 11, y1: m.node.y + dy + 3 });
      const spots = RELEASE_SHIFTS.flatMap((dx) => RELEASE_ROWS.map((dy) => [dx, dy]));
      // The first spot that is free; when none is, the one that covers the least of what is there.
      const covered = (spot) => taken.reduce((sum, t) => sum + overlapArea(t, boxAt(spot)), 0);
      const [dx, labelY] = spots.find((spot) => covered(spot) === 0) ?? spots.reduce((best, spot) => (covered(spot) < covered(best) ? spot : best));
      taken.push(boxAt([dx, labelY]));
      // `dx`: how far right of its commit the flag starts (0: straight above it, on a short pole).
      return { ...m, labelY, dx, width: w };
    });

  return {
    nodes,
    lines,
    forkLines,
    merges,
    remoteMarks,
    releaseMarks,
    combinedMarks,
    combinedLinks,
    width: Math.max(Math.max(commits.length - 1 - from, 1) * DX, ...tipXs, X(prReach) + (Number.isFinite(prReach) ? PR_LABEL_ROOM : 0)),
    minX: from > 0 ? -HISTORY_FADE * DX : 0,
    minY: Math.min(0, ...ys),
    maxY: Math.max(0, ...ys),
    // Older history folded away: how many commits are not drawn (`hidden`, null when everything is), and where the
    // main line comes in out of the fade (`start`).
    history: from > 0 ? { hidden: from, start: { x: -HISTORY_FADE * DX, y: 0 } } : null,
    from,
    // The row of each line (see laneKeys), to give back as `lanes` next time so lines stay where they are; which lines
    // changed rows since then (`moved`, so the picture can slide them); and whether it was packed afresh (`tidied`).
    lanes: laneMemory,
    moved,
    tidied,
  };
}

/**
 * Rows for open PRs from someone else's copy of the project (`forkPrs`: openPrs.forks, [{ number, title, base, from,
 * headTime }]). Their branch isn't here, so each is drawn like a branch of its own: out of the commit its work started
 * from (`from`, where it meets the main line; main's newest commit when that commit isn't here, and in from the faded
 * past like other lines when it is folded away) to an end-dot placed by when its newest commit was made (`headTime`, in
 * seconds like the commits' `time`), as other branches' ends are, and at least a column past where it starts. Each gets
 * a row of its own below all the other lines, so its label never lands on another branch and there is no packing to
 * redo, however many there are. Each row's dashed PR line lands further right than those of the rows above it (and past
 * their labels), so those lines nest rather than cross. `placed`: the rows the other lines took. Resolves to [{ number, pr, lane, points,
 * start, tip, cut, base, labelWidth, reach }]: `base` the drawn name of the line the PR goes into, `reach` how far right
 * its dashed PR line lands (as prLinks draws it, past the label).
 */
/** How far right of the line of the row above a fork row's dashed PR line lands at least (px). */
const FORK_NEST = 24;

function placeForkRows({ forkPrs, commits, idx, from, nodes, lines, placed, defaultBranch, remote, labelWidth }) {
  if (!forkPrs?.length) return [];
  const main = lines.find((l) => l.name === defaultBranch && !l.remote && l.tip);
  if (!main) return [];
  const byName = new Map(lines.filter((l) => l.name && l.tip).map((l) => [l.name, l]));
  // The newest commit time up to each column (only ever grows, so it can be searched by halves).
  const latest = [];
  let newest = -Infinity;
  for (const c of commits) latest.push((newest = Math.max(newest, Number.isFinite(c.time) ? c.time : -Infinity)));
  const firstAfter = (t) => {
    let lo = 0;
    let hi = latest.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (latest[mid] > t) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  let down = 0;
  for (const lane of placed) if (lane > 0 && lane % 2 === 0) down = Math.max(down, lane / 2);
  const mainCol = idx.get(main.headSha) ?? from;
  // Each row's dashed line goes up past the rows above it, so it lands further right than theirs: the lines nest
  // instead of crossing each other or running up through those rows' labels.
  let outer = -Infinity;
  return forkPrs.map((pr, i) => {
    const lane = 2 * (down + 1 + i);
    const y = laneY(lane);
    const known = pr.from != null && idx.has(pr.from);
    const baseCol = known ? idx.get(pr.from) : mainCol;
    const cut = baseCol < from;
    const start = cut ? { x: -HISTORY_FADE * DX, y } : (known ? nodes.get(pr.from) : null) ?? main.head ?? main.tip;
    let col = Number.isFinite(pr.headTime) ? firstAfter(pr.headTime) - 0.5 : baseCol + 1;
    col = Math.max(col, (cut ? from : baseCol) + 1);
    const tip = { x: (col - from) * DX, y };
    const dst = byName.get(pr.base) ?? byName.get(`${remote}/${pr.base}`) ?? main;
    const width = labelWidth(pr);
    const reach = Math.max(dst.tip.x, tip.x + LABEL_DX + width + PR_TURN_GAP + DX, outer + FORK_NEST);
    outer = Math.max(outer, reach, tip.x + LABEL_DX + width);
    return { number: pr.number, pr, lane, points: [start, tip], start, tip, cut, base: dst.name, labelWidth: width, reach };
  });
}

/**
 * The picture is packed afresh, forgetting which row each line had, once keeping lines on their rows has made it at
 * least this many rows taller than a fresh packing would be (e.g. two rows left empty as branches finished). One spare
 * row is left alone, so it doesn't tidy at every change; after a tidy-up both packings are the same, so it can't flip back.
 */
export const TIDY_ROWS = 2;

/**
 * How a line is known from one redraw to the next, for remembering its row: `b:<name>` for a branch here,
 * `r:<origin/name>` for GitHub's copy, and `@<sha>` for the newest commit of its own. An unnamed strand (a branch
 * removed after merging) only has the last, so it stays on the row its branch had.
 */
function laneKeys(ch) {
  const keys = [];
  if (ch.name) keys.push(`${ch.remote ? 'r' : 'b'}:${ch.name}`);
  if (!ch.ghost && ch.headSha) keys.push(`@${ch.headSha}`);
  return keys;
}

/**
 * Puts each line (in `order`, oldest start first) on a row, given the stretches (`busy`) they need. With `remembered`
 * rows (see laneKeys), lines first get the row they had wherever it is still free, in that order (so of two that now
 * overlap, the older keeps it); the rest, and new lines, then each take the free row nearest the main line, as a fresh
 * packing does. Row 0 is the main line's and never given out. Resolves to a Map from line to row.
 */
function packLanes(order, remembered) {
  const lanes = [null]; // per row: the busy [from, to] stretches on it
  const out = new Map();
  // Keep half a column clear between lines sharing a row.
  const free = (lane, [s, e]) => lane > 0 && (lanes[lane] ?? []).every(([bs, be]) => e < bs - 0.5 || be < s - 0.5);
  const put = (ch, lane) => {
    while (lanes.length <= lane) lanes.push([]);
    lanes[lane].push(ch.busy);
    out.set(ch, lane);
  };
  const later = [];
  for (const ch of order) {
    const want = remembered ? laneKeys(ch).map((k) => remembered[k]).find((l) => Number.isInteger(l) && l >= 1) : null;
    if (want != null && free(want, ch.busy)) put(ch, want);
    else later.push(ch);
  }
  for (const ch of later) {
    let lane = 1;
    while (!free(lane, ch.busy)) lane++;
    put(ch, lane);
  }
  return out;
}

/** The branch a merge commit's own message says it was made on ("Merge branch 'x' into release/2.0"), or null. */
const mergedIntoName = (commit) => (commit?.parents?.length > 1 ? (commit.subject ?? '').match(/^Merge\b.* into (\S+)$/)?.[1] ?? null : null);

/**
 * Was line `x`'s branch made from line `p`'s, judged by where it was first made (`b.started`: { sha, time, from })?
 * Yes when it was made on a commit of p's line and either its record names p's branch, or it names none and p's
 * branch existed already then (made earlier, or so long ago that git kept no record of it).
 */
function madeFrom(x, p) {
  const s = x.b.started;
  if (!s || !(p.run.has(s.sha) || p.b.sha === s.sha)) return false;
  if (s.from) return s.from === p.b.name;
  const t = p.b.started;
  if (t?.from === x.b.name) return false;
  return !t || t.time < s.time;
}

/**
 * The order in which branch lines claim their commits (`lines`: [{ b, run, start }] in the guessing order, `run` the
 * commits the line would claim going first). Lines that start at the same commit share history, and what merge commits
 * say decides who owns it: a merge's first parent is the branch merged into, the rest are what was merged in. So a line
 * whose own run holds a merge that took in commits of another line's run is the one that line was merged into (like a
 * release or autopilot branch that features are merged into), and claims first; the other then forks off it. Where no
 * merge joins two such lines (a just-made branch on the other's newest commit, or a fast-forward), the branch the shared
 * merges name as where they were made ("… into release/2.0") goes first. When those say nothing (merges made on
 * GitHub's website don't name their branch), where each branch was first made does (`b.started`, see madeFrom): the
 * branch a new one was made from goes first. Only after that does the guessing order count, and it also settles merges
 * that point both ways.
 */
export function claimOrder(lines, bySha) {
  const groups = new Map(); // start -> lines starting there
  for (const p of lines) groups.set(p.start, [...(groups.get(p.start) ?? []), p]);
  const before = new Map(lines.map((p) => [p, new Set()])); // line -> lines that must claim before it
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const p of group) {
      for (const sha of p.run) {
        for (const taken of bySha.get(sha).parents.slice(1)) {
          if (p.run.has(taken)) continue;
          for (const x of group) if (x !== p && x.run.has(taken)) before.get(x).add(p);
        }
      }
    }
    // Merges both ways (each took the other in at some point) say nothing about which is the trunk.
    for (const p of group) {
      for (const x of group) {
        if (before.get(x).has(p) && before.get(p).has(x)) before.get(x).delete(p) && before.get(p).delete(x);
      }
    }
    for (const p of group) {
      for (const x of group) {
        if (x === p || before.get(x).has(p) || before.get(p).has(x)) continue;
        const [small, big] = p.run.size <= x.run.size ? [p, x] : [x, p];
        const targets = new Set([...small.run].filter((sha) => big.run.has(sha)).map((sha) => mergedIntoName(bySha.get(sha))));
        if (targets.has(p.b.name) && !targets.has(x.b.name)) before.get(x).add(p);
      }
    }
    // Still undecided (e.g. the merges came from GitHub's website, without "into …"): where a branch was first made
    // (`started`, from git's record of branch moves). One made on a commit of the other's line, from that branch by
    // name or after it, grew out of it, so the other claims first and the new one is drawn starting from it.
    for (const p of group) {
      for (const x of group) {
        if (x === p || before.get(x).has(p) || before.get(p).has(x)) continue;
        if (madeFrom(x, p)) before.get(x).add(p);
      }
    }
  }
  const out = [];
  const state = new Map();
  const visit = (p) => {
    if (state.has(p)) return; // (a line already on the way: merges point both ways, the guessing order settles it)
    state.set(p, 'busy');
    for (const w of lines) if (before.get(p).has(w)) visit(w);
    state.set(p, 'done');
    out.push(p);
  };
  for (const p of lines) visit(p);
  return out;
}

/** How many rows tall the picture is for these rows: the rows above the main line plus those below it (see laneY). */
function rowsTall(placed) {
  let up = 0;
  let down = 0;
  for (const lane of placed.values()) {
    if (lane % 2) up = Math.max(up, Math.ceil(lane / 2));
    else down = Math.max(down, lane / 2);
  }
  return up + down;
}

/**
 * The words under a squash commit: the branch's name, and how many of its commits it holds. While a line leads from the
 * branch to it (`linked`) the name isn't needed.
 */
export function combinedLabel({ branch, steps = null, linked = false }) {
  if (linked) return steps > 1 ? `${steps} commits squashed` : 'squashed';
  return steps > 1 ? `${branch} · ${steps} commits squashed` : String(branch ?? '');
}

/** What pointing at a squash commit says, always with the branch's name. */
export function combinedMarkTitle({ branch, steps = null, into = null }) {
  return `${branch} was squashed into ${into ?? 'the main line'} here as one commit${steps > 1 ? ` (its ${steps} commits)` : ''}. Click to see it and the branch's original commits.`;
}

/** What pointing at the line from a branch to its squash commit says. */
export function combinedLinkTitle({ branch, steps = null, into = null, carriesOn = false }) {
  return `The changes of ${branch} were squashed into ${into ?? 'the main line'} here as one commit${steps > 1 ? ` (its ${steps} commits)` : ''}.` +
    `${carriesOn ? ' The dotted ring marks the last commit that went in.' : ''} Click to see that commit.`;
}

/**
 * The commits (oldest first) in the order they are drawn when some steps hold a whole branch combined into one. Git
 * knows no order between such a step and its branch, so the step could come before the branch, or after work added to
 * the branch later, and the line between them would run backwards or seem to leave from that newer work. So the step
 * goes after the branch as it was then (`head`) and before what was added to it since. Nothing else changes places
 * unless it has to, and parents always stay before their children.
 */
export function orderForCombined(commits, combined) {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const pairs = (combined ?? []).filter((c) => c.head && c.head !== c.commit && bySha.has(c.head) && bySha.has(c.commit));
  if (!pairs.length) return commits;
  const before = new Map(commits.map((c) => [c.sha, c.parents.filter((p) => bySha.has(p))])); // sha -> what must come first
  const comesBefore = (a, b) => {
    const seen = new Set([b]);
    for (const sha of seen) {
      if (sha === a) return true;
      for (const p of before.get(sha)) seen.add(p);
    }
    return false;
  };
  const put = (a, b) => {
    if (!comesBefore(b, a)) before.get(b).push(a); // (never in a circle)
  };
  for (const { head, commit } of pairs) {
    put(head, commit);
    for (const c of commits) if (c.parents[0] === head && c.sha !== commit) put(commit, c.sha);
  }
  const out = new Set();
  const place = (sha) => {
    if (out.has(sha)) return;
    for (const p of before.get(sha)) place(p);
    out.add(sha);
  };
  for (const c of commits) place(c.sha);
  return [...out].map((sha) => bySha.get(sha));
}

/**
 * Index of the first commit drawn when about `recent` of `total` commits are wanted: never after any index in
 * `mustShow` (missing ones are ignored), and 0 when only a handful would be folded away.
 */
export function foldPoint(total, recent, mustShow = []) {
  let from = Number.isFinite(recent) ? Math.max(0, total - Math.max(1, recent)) : 0;
  for (const i of mustShow) if (i != null && i < from) from = i;
  return from < MIN_FOLD ? 0 : from;
}

/**
 * While a branch is dragged, the main line reaches on as a faint line from its end-dot to the right edge of what is
 * on screen, so a branch far ahead of it can be dropped there instead of all the way back at the end-dot. Gives
 * `{ x1, x2, y }` in picture coordinates (`right` is the right edge of the picture in screen pixels, `view` its pan
 * and zoom), or null when no such line is wanted: nothing is dragged, the main line itself is, or its end-dot is
 * already at or past the right edge.
 */
export function mainDropLine({ lines, defaultBranch, source, view = { x: 0, y: 0, k: 1 }, right }) {
  if (!source || !defaultBranch || source === defaultBranch || !(right > 0)) return null;
  const main = lines.find((l) => l.name === defaultBranch && !l.remote);
  if (!main?.tip) return null;
  const x2 = (right - view.x) / view.k;
  return x2 > main.tip.x ? { x1: main.tip.x, x2, y: main.tip.y } : null;
}

/** Vertical offset of a branch label from its end-dot: above the line for the default branch, below otherwise. */
export const labelOffsetY = (lane) => (lane === 0 ? -16 : 4);

const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const overlapArea = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

const curve = (a, b) => {
  const mx = (b.x - a.x) / 2;
  return ` C${a.x + mx},${a.y} ${b.x - mx},${b.y} ${b.x},${b.y}`;
};

/**
 * A square bend from a to b (both run sideways at their ends): across to halfway, up or down, then across again.
 * `corner` 'cut' trims each corner at 45° (a wire on a circuit board); 'round' gives it an elbow (a pipe).
 */
const squareBend = (a, b, corner) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dy === 0) return ` L${b.x},${b.y}`;
  const sx = Math.sign(dx) || 1;
  const sy = Math.sign(dy);
  const mid = a.x + dx / 2;
  const r = Math.min(Math.abs(dx) / 2, Math.abs(dy) / 2, corner === 'cut' ? 14 : 16);
  const turn = (cx, cy, ex, ey) => (corner === 'cut' ? ` L${ex},${ey}` : ` Q${cx},${cy} ${ex},${ey}`);
  return ` L${mid - sx * r},${a.y}` + turn(mid, a.y, mid, a.y + sy * r) +
    ` L${mid},${b.y - sy * r}` + turn(mid, b.y, mid + sx * r, b.y) + ` L${b.x},${b.y}`;
};

/** One bend in the shape a theme draws lines in: 'curve' (an S-curve), 'trace' (a wire) or 'pipe'. */
const bend = (a, b, shape) =>
  shape === 'trace' ? squareBend(a, b, 'cut') : shape === 'pipe' ? squareBend(a, b, 'round') : curve(a, b);

/** Branch line: peel off the parent lane in one bend (a smooth S-curve unless the theme says otherwise), then flow straight on. */
export function flowPath(points, shape = 'curve') {
  if (!points.length) return '';
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a.y === b.y) {
      d += ` L${b.x},${b.y}`;
    } else {
      const turn = { x: a.x + Math.min(DX, b.x - a.x), y: b.y };
      d += bend(a, turn, shape);
      if (turn.x < b.x) d += ` L${b.x},${b.y}`;
    }
  }
  return d;
}

/** Merge strand: continue along the source lane, then sweep into the merge commit. */
export function mergePath(from, to, shape = 'curve') {
  const bendX = Math.max(from.x, to.x - DX);
  let d = `M${from.x},${from.y}`;
  if (bendX > from.x) d += ` L${bendX},${from.y}`;
  return d + bend({ x: bendX, y: from.y }, to, shape);
}

/**
 * Room kept right of where the furthest PR line lands (px), so the picture is fitted with that line's label in view:
 * the label sits across its last, upright stretch, about half of it to the right (see placePrBadges).
 */
const PR_LABEL_ROOM = 130;

/** How long and wide the arrowhead at the end of an open PR's dashed line is (px). */
export const PR_ARROW = { length: 9, half: 5 };

/**
 * The shape of an open PR's dashed line, from its branch's end-dot (`from`) to where it would go in (`to`, on the row of
 * the branch it goes into): straight on along the branch's own row, then one bend, and straight up (or down) into `to`,
 * so it arrives across that row rather than along it and is never mistaken for that branch's own line. It stops `gap`
 * px short of `to` (the ring or end-dot drawn there), where an arrowhead points into it. Lines between two points on
 * the same row just run straight across, arrow pointing on. Resolves to { d, arrow, end, points }: the dashed part
 * (ending where the arrowhead starts), the arrowhead's outline, the arrowhead's point, and points along the whole line
 * (for placing its label).
 */
export function prPath(from, to, gap = 0) {
  const { length, half } = PR_ARROW;
  if (from.y === to.y) {
    const s = Math.sign(to.x - from.x) || 1;
    const end = { x: to.x - s * gap, y: to.y };
    const base = end.x - s * length;
    const points = [];
    const step = sampleStep(end.x - from.x);
    for (let x = from.x; s > 0 ? x <= end.x : x >= end.x; x += step * s) points.push({ x, y: from.y });
    return { d: `M${from.x},${from.y} L${base},${end.y}`, arrow: `M${base},${end.y - half} L${end.x},${end.y} L${base},${end.y + half} Z`, end, points };
  }
  const s = Math.sign(to.y - from.y);
  const end = { x: to.x, y: to.y - s * gap };
  const bendX = Math.max(from.x, to.x - DX);
  const dx = to.x - bendX;
  const rise = Math.min(Math.max(dx, 1), Math.abs(end.y - from.y));
  const turnEnd = { x: to.x, y: from.y + s * rise };
  const c1 = { x: bendX + dx * 0.55, y: from.y };
  const c2 = { x: to.x, y: from.y + s * rise * 0.45 };
  const baseY = end.y - s * length;
  const straight = s * (baseY - turnEnd.y) > 0 ? ` L${to.x},${baseY}` : '';
  const d = `M${from.x},${from.y} L${bendX},${from.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${turnEnd.x},${turnEnd.y}${straight}`;
  const arrow = `M${to.x - half},${baseY} L${end.x},${end.y} L${to.x + half},${baseY} Z`;
  const points = [];
  for (let x = from.x, step = sampleStep(bendX - from.x); x < bendX; x += step) points.push({ x, y: from.y });
  const cubic = (t, a, b, c, e) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * e;
  const steps = Math.max(1, Math.ceil(Math.max(dx, rise) / 4));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    points.push({ x: cubic(t, bendX, c1.x, c2.x, turnEnd.x), y: cubic(t, from.y, c1.y, c2.y, turnEnd.y) });
  }
  const step = sampleStep(end.y - turnEnd.y);
  for (let y = turnEnd.y + s * step; s * (end.y - y) >= 0; y += s * step) points.push({ x: to.x, y });
  return { d, arrow, end, points };
}

/** How far apart the points along a straight stretch of a PR line are (px): every 5 px, but at most about 40 in all. */
const sampleStep = (length) => Math.max(5, Math.abs(length) / 40);

/** How far short of where it lands a PR line's arrow stops: at the ring there, or at the edge of the end-dot it goes into. */
const prGap = (landing, dst) => (landing ? 7 : dst?.remote ? 11 : 13);

/**
 * Does an open PR clash with the branch it asks to go into? Any one of these is enough:
 * - GitHub's own answer (`githubPr.mergeable === 'CONFLICTING'`), but only while the branch's tip (`tipSha`) is still
 *   the one GitHub checked (`githubPr.headSha`): after a push its answer may lag behind;
 * - the app's own check of a PR it made (`prVsBase.status === 'conflict'`, see prConflicts in server/prs.js);
 * - the branch's own check against the main line (`vsDefault.status === 'conflict'`), when that is where the PR goes.
 * Resolves to { conflict, githubSays, githubStale }: `githubSays` is GitHub's trusted answer ('conflict' | 'clean' |
 * null when unknown), `githubStale` that GitHub has an answer but for an older tip.
 */
export function prClash({ base, githubPr = null, prVsBase = null, vsDefault = null, defaultBranch = null, tipSha = null }) {
  const answer = githubPr?.mergeable ? String(githubPr.mergeable).toUpperCase() : null;
  const known = answer === 'CONFLICTING' || answer === 'MERGEABLE';
  const fresh = known && !!githubPr.headSha && !!tipSha && githubPr.headSha === tipSha;
  const githubSays = fresh ? (answer === 'CONFLICTING' ? 'conflict' : 'clean') : null;
  const ours = prVsBase?.status === 'conflict';
  const vsMain = !!defaultBranch && base === defaultBranch && vsDefault?.status === 'conflict';
  return { conflict: githubSays === 'conflict' || ours || vsMain, githubSays, githubStale: known && !fresh };
}

/**
 * GitHub's copy of `branch` (its drawn name, e.g. `origin/feature`) when the branch here is simply behind it: the copy
 * has newer changes (made in another copy of the project) and the branch here has none of its own that the copy
 * lacks. Null otherwise (the same, only here, ahead, or both changed). `remoteVsLocal` is the server's comparison
 * (`{ [remoteName]: { local, ahead, behind } }`, `ahead` counting changes only on the remote).
 */
export function newerRemoteCopy(branch, remoteVsLocal, remote = 'origin') {
  if (!branch) return null;
  const name = `${remote}/${branch}`;
  const cmp = remoteVsLocal?.[name];
  return cmp?.local === branch && cmp.ahead > 0 && !cmp.behind ? name : null;
}

/**
 * GitHub's copy of `branch` (its drawn name, e.g. `origin/main`) when it and the branch here have both changed: each
 * has changes the other lacks, so "Bring in GitHub's changes" is offered (rather than "Get the newest version", for a
 * branch here that is only behind; see newerRemoteCopy). Null otherwise.
 */
export function bothChangedRemote(branch, remoteVsLocal, remote = 'origin') {
  if (!branch) return null;
  const name = `${remote}/${branch}`;
  const cmp = remoteVsLocal?.[name];
  return cmp?.local === branch && cmp.ahead > 0 && cmp.behind > 0 ? name : null;
}

/**
 * Which drawn line an open PR's dashed line starts from: its branch here, or GitHub's copy (`<remote>/<branch>`) when
 * there is no branch here or the one here is only behind that copy (see newerRemoteCopy), so the PR is shown as it
 * stands on GitHub rather than as the older version here. `find(name)` gives the drawn line or chain of that name.
 */
function prSource(branch, find, remoteVsLocal, remote) {
  const newer = newerRemoteCopy(branch, remoteVsLocal, remote);
  return (newer && find(newer)) || find(branch) || find(`${remote}/${branch}`);
}

/**
 * The open PRs a dashed line is drawn for: those on GitHub (`githubPrs`, not from someone else's copy) and those made
 * here (`prs`); a record here wins, so a PR accepted or closed here is left out even if GitHub's list is a little
 * behind, and a PR followed here on another branch than GitHub's head name gets its one line on that branch only.
 * `goingIn` ([{ number, branch, base, title }], see goingInList in prCatchUp.js): PRs accepted here that are being
 * brought into the main line right now keep their line until that is done, even when already marked accepted, and are
 * marked `goingIn`. Resolves to [{ branch, number, base, title, goingIn }].
 */
export function openPrList({ prs = {}, githubPrs = [], goingIn = [] } = {}) {
  const open = new Map();
  for (const pr of githubPrs ?? []) {
    if (pr?.branch && pr.base && !pr.fromFork) open.set(pr.branch, { number: pr.number, base: pr.base, title: pr.title });
  }
  for (const [branch, pr] of Object.entries(prs ?? {})) {
    if (pr?.state === 'open' && pr.base) open.set(branch, { number: pr.number, base: pr.base, title: pr.title });
    else open.delete(branch);
  }
  // A PR followed here on another local branch than GitHub's head name gets its one line there, not a second one.
  const followed = new Map();
  for (const [branch, pr] of Object.entries(prs ?? {})) if (pr?.state === 'open' && pr.base && pr.number != null) followed.set(pr.number, branch);
  for (const [branch, pr] of open) if (pr.number != null && followed.has(pr.number) && followed.get(pr.number) !== branch) open.delete(branch);
  for (const g of goingIn ?? []) {
    if (g?.number == null) continue;
    const drawn = [...open].find(([, pr]) => pr.number === g.number);
    if (drawn) {
      drawn[1].goingIn = true;
      continue;
    }
    // Marked accepted already: drawn on the branch here that follows it, else on the PR's own branch.
    const here = Object.entries(prs ?? {}).find(([, pr]) => pr?.number === g.number);
    const branch = here?.[0] ?? g.branch;
    const base = g.base ?? here?.[1].base;
    if (branch && base) open.set(branch, { number: g.number, base, title: g.title ?? here?.[1].title, goingIn: true });
  }
  return [...open].map(([branch, pr]) => ({ branch, ...pr }));
}

/**
 * Whether a PR being brought in, drawn from the line `line` (a branch here, or `origin/…`), is in its base `base` here
 * already: for the default branch the server's comparison with it says 'merged' (`vsDefault` for branches here,
 * `remoteVsDefault` for lines only on the remote, keyed by their drawn name), for another base `mergedInto` lists it.
 */
export function goingInLanded(line, base, { vsDefault = {}, remoteVsDefault = {}, mergedInto = {}, defaultBranch = null } = {}) {
  if (!base) return false;
  if (base === defaultBranch) {
    return (vsDefault?.[line] ?? remoteVsDefault?.[line])?.status === 'merged';
  }
  return (mergedInto?.[line] ?? []).includes(base);
}

/**
 * Proposed merges: one dashed link per open PR, from the end-dot of the PR's branch to the end-dot of the branch it
 * asks to go into. `prs` are the PRs made here (`{ [branch]: { number, base, state, title } }`); `githubPrs` are all
 * open PRs on GitHub (`[{ number, branch, base, title, mergeable, headSha }]`), so PRs made elsewhere show too. A
 * branch or base without a line here of its own is looked for as `<remote>/<name>` (e.g. `origin/feature`). PRs
 * whose ends aren't both drawn are left out. `prVsBase` and `vsDefault` (`{ [branch]: { status } }`), `remoteVsDefault`
 * (the same for lines only on the remote, keyed by their drawn name, e.g. `origin/feature`) and `defaultBranch` say
 * which PRs clash with where they go in (see prClash). With `remoteVsLocal` (the server's comparison of each remote
 * branch with the branch of the same name here), a PR whose branch here is only behind GitHub's copy is drawn from
 * that copy instead, and coloured by what is known of that copy, not of the older version here (see newerRemoteCopy).
 * `labelWidth(name, { remote })` (optional, as for layout): when the PR's branch reaches further right than the branch it
 * goes into, its dashed line runs on past the branch's name (the label's first row only) before it turns, instead of
 * crossing the name.
 * `goingIn` (see openPrList): PRs being brought into their main line right now, drawn with `goingIn` set. Once the
 * branch it goes into already has the PR's work here (the main line here caught up before the note about it ended), its
 * line is left out: it would otherwise follow the base's end-dot to the new commit that already holds the PR, sliding
 * right just before it vanishes. "Already has it" is what the page knows from the server: `vsDefault` /
 * `remoteVsDefault` saying 'merged' (which counts PRs squashed into one commit too) for a PR into `defaultBranch`, and
 * `mergedInto` (`{ [branch]: [names] }`) listing the base for a PR into another branch (see goingInLanded).
 * `forkLines` (layout's): rows for PRs from someone else's copy; each gets its dashed line too, marked `fork`.
 * Every line has the shape prPath gives: along the branch's row, then one bend and straight into where it would go in,
 * ending in an arrowhead (`arrow`), so it reads as the branch's proposal and never runs along the other branch's row.
 * Resolves to [{ key, branch, line, target, base, number, title, from, to, d, arrow, end, points, mid, landing, behindHere, goingIn, fork, conflict, githubSays, githubStale }]:
 * `key` tells the links apart (the branch name, or `fork:#N`), `target` the name of the line it goes into (see prStubs), `branch` is the PR's branch name, `line` the name of the
 * line actually drawn for it (the one to select when the link is clicked; null for a fork's row), `behindHere` whether
 * it is drawn from GitHub's copy because the branch here is only behind it, `landing` the point past the base branch's
 * end where the work would come in (null when the line ends at the base branch's end-dot), drawn as a small ring the
 * arrow points into.
 */
export function prLinks({ lines, forkLines = [], prs = {}, githubPrs = [], goingIn = [], remote = 'origin', prVsBase = {}, vsDefault = {}, remoteVsDefault = {}, remoteVsLocal = {}, mergedInto = {}, defaultBranch = null, labelWidth = null }) {
  const byName = new Map(lines.filter((l) => l.name && l.tip).map((l) => [l.name, l]));
  const find = (name) => (name ? byName.get(name) ?? byName.get(`${remote}/${name}`) : null);
  const onGithub = new Map();
  for (const pr of githubPrs ?? []) if (pr?.branch && pr.base && !pr.fromFork) onGithub.set(pr.branch, pr);
  const links = [];
  for (const { branch, ...pr } of openPrList({ prs, githubPrs, goingIn })) {
    const src = prSource(branch, (n) => byName.get(n), remoteVsLocal, remote);
    // Drawn from GitHub's copy although there is a branch here, which is only behind it: the app's own check of the
    // older version here says nothing about the PR as it stands now.
    const behindHere = src?.remote && src.name !== branch && byName.has(branch);
    const dst = find(pr.base);
    if (!src || !dst || src === dst) continue;
    if (pr.goingIn && goingInLanded(src.name, pr.base, { vsDefault, remoteVsDefault, mergedInto, defaultBranch })) continue;
    const from = src.tip;
    // The change would land at the end of the base branch; if the PR's branch reaches further right, past it, after
    // running on beyond the branch's name (the same stretch layout keeps clear on the branch's lane).
    const nameEnd = labelWidth ? from.x + prTurnAfter(src.name, !!src.remote, labelWidth) : from.x;
    const to = { x: Math.max(dst.tip.x, nameEnd + DX), y: dst.tip.y };
    const landing = to.x > dst.tip.x ? to : null;
    const { d, arrow, end, points } = prPath(from, to, prGap(landing, dst));
    const gh = onGithub.get(branch) ?? [...onGithub.values()].find((g) => g.number === pr.number);
    // A PR made or taken in here keeps GitHub's word on it too, asked more often and set aside right after newer
    // changes were sent (when GitHub may still answer about the older ones): that one wins when it has one.
    const record = prs?.[branch];
    // (For a branch here that is only behind GitHub's copy, that record is about the older version here, so it only
    // counts when it is about the newer copy drawn.)
    const ownAnswer = record?.state === 'open' && record.number === pr.number && record.mergeable && record.mergeableSha
      && !(behindHere && record.mergeableSha !== src.headSha)
      ? { number: pr.number, mergeable: record.mergeable, headSha: record.mergeableSha }
      : null;
    // The app's own PR records are kept under the local name; the check against the main line under the drawn one.
    const clash = prClash({
      base: pr.base,
      githubPr: ownAnswer ?? (gh && gh.number === pr.number ? gh : null),
      prVsBase: behindHere ? null : prVsBase?.[src.name] ?? prVsBase?.[branch],
      vsDefault: vsDefault?.[src.name] ?? remoteVsDefault?.[src.name],
      defaultBranch,
      tipSha: src.headSha,
    });
    links.push({ key: branch, branch, line: src.name, target: dst.name, base: pr.base, number: pr.number, title: pr.title, from, to, d, arrow, end, points, mid: prMid(from, to), landing, behindHere: !!behindHere, goingIn: !!pr.goingIn, ...clash });
  }
  // PRs from someone else's copy (layout's forkLines): from the end-dot of their own row, drawn the same way. Whether
  // they clash only GitHub can say (the app has no check of its own for them).
  for (const f of forkLines ?? []) {
    const dst = byName.get(f.base) ?? null;
    if (!dst) continue;
    const from = f.tip;
    const to = { x: Math.max(dst.tip.x, f.reach), y: dst.tip.y };
    const landing = to.x > dst.tip.x ? to : null;
    const { d, arrow, end, points } = prPath(from, to, prGap(landing, dst));
    const base = f.pr.base ?? dst.name;
    const gh = (githubPrs ?? []).find((g) => g?.number === f.number) ?? null;
    const clash = prClash({ base, githubPr: gh, defaultBranch, tipSha: f.pr.sha ?? null });
    links.push({
      key: `fork:#${f.number}`, fork: true, branch: f.pr.branch ?? `#${f.number}`, owner: f.pr.owner ?? null, line: null, target: dst.name, base, number: f.number, title: f.pr.title ?? null,
      from, to, d, arrow, end, points, mid: prMid(from, to), landing, behindHere: false, goingIn: false, ...clash,
    });
  }
  return links;
}

/**
 * The short solid stub from the latest commit of each branch that PRs go into out to the landing ring(s) past it, in
 * that branch's own colour and style (the caller draws it with the branch's colour), so the rings sit on the branch
 * ("its next commit would be here") and not in empty space. One stub per target branch, however many PRs land there:
 * it runs to the farthest ring and the others sit along it. Only the links given count, so pass the ones drawn (a
 * hidden PR line takes its stub along unless another shown PR lands there too).
 * Resolves to [{ key, line, from, to, d }]: `line` the target's drawn name, `from` its latest commit's dot, `to` the
 * farthest ring.
 */
export function prStubs(links = [], lines = []) {
  const byName = new Map(lines.filter((l) => l.name && l.tip).map((l) => [l.name, l]));
  const reach = new Map();
  for (const l of links) {
    if (!l.landing || !l.target || !byName.has(l.target)) continue;
    reach.set(l.target, Math.max(reach.get(l.target) ?? -Infinity, l.landing.x));
  }
  return [...reach].map(([name, x]) => {
    const from = byName.get(name).tip;
    return { key: name, line: name, from: { x: from.x, y: from.y }, to: { x, y: from.y }, d: `M${from.x},${from.y} L${x},${from.y}` };
  });
}

/** The middle of a PR's dashed line, where its label goes when nothing is in the way: halfway up its last stretch. */
const prMid = (from, to) => (from.y === to.y ? { x: (from.x + to.x) / 2, y: to.y } : { x: to.x, y: (from.y + to.y) / 2 });

/**
 * What clicking an open PR's badge on its dashed line opens: that PR's review view (with what is already known of it,
 * so the view can show its title at once), or null when the line has no PR number yet.
 */
export function prLinkReview(link) {
  if (link?.number == null) return null;
  return { number: link.number, hint: { title: link.title ?? null, branch: link.branch ?? null, base: link.base ?? null } };
}
