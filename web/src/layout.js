// Turns commits + branches into positioned "flowing lines".
// x = commit order (oldest left), y = lane. Each branch owns the commits on its
// first-parent chain that no earlier branch claimed, and curves out of the
// branch it forked from.
//
// Remote branches (e.g. origin/feature) are laid out after all local ones. A remote branch with commits that no
// local branch has gets its own line (drawn dashed by the UI); one whose newest commit is already on a local line
// becomes a small marker on that commit instead (`remoteMarks`), unless it is exactly where its local branch of
// the same name is (then the local label says so).

export const DX = 64;
export const DY = 78;
/** How far past its newest commit a branch's draggable end-dot sits, as a fraction of DX. */
export const TIP = 0.55;

const laneY = (lane) => (lane === 0 ? 0 : lane % 2 ? -Math.ceil(lane / 2) * DY : (lane / 2) * DY);

export function layout({ commits, branches, remoteBranches = [], defaultBranch }) {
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
      while (sha && bySha.has(sha) && !owner.has(sha)) {
        start = idx.get(sha);
        sha = bySha.get(sha).parents[0];
      }
      return { b, start: start + (owner.has(b.sha) ? 0.5 : 0) };
    })
    .sort((p, q) => p.start - q.start || p.b.name.localeCompare(q.b.name));

  for (const { b } of rest) {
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

  // Pack chains into lanes so lines that don't overlap in x can share a lane.
  const laneEnds = [Infinity]; // lane 0 is the default branch's, forever
  for (const ch of chains) {
    const ghost = ch.own.length === 0;
    const headX = ghost ? (idx.get(ch.headSha) ?? 0) + 0.9 : idx.get(ch.own.at(-1));
    const startX = ch.forkSha ? idx.get(ch.forkSha) : idx.get(ch.own[0]) ?? headX;
    ch.ghost = ghost;
    ch.span = [startX, headX];
    if (ch.id === 0) {
      ch.lane = 0;
      continue;
    }
    let lane = laneEnds.findIndex((end) => end < startX - 0.5);
    if (lane === -1) lane = laneEnds.length;
    // Named branches stick out a little past their last commit (the end-dot), so reserve that room too.
    laneEnds[lane] = headX + 0.6 + (ch.name && !ghost ? TIP : 0);
    ch.lane = lane;
  }

  const nodes = new Map();
  const chainById = new Map(chains.map((ch) => [ch.id, ch]));
  for (const c of commits) {
    const ch = chainById.get(owner.get(c.sha));
    nodes.set(c.sha, { x: idx.get(c.sha) * DX, y: laneY(ch.lane), commit: c, branch: ch.name, remote: !!ch.remote, chain: ch.id });
  }

  const lines = chains.map((ch) => {
    const points = [];
    if (ch.forkSha) points.push(nodes.get(ch.forkSha));
    for (const sha of ch.own) points.push(nodes.get(sha));
    let head = points.at(-1);
    if (ch.ghost) {
      head = { x: ch.span[1] * DX, y: laneY(ch.lane) };
      points.push(head);
    }
    // The draggable end-dot: a short way past the newest commit, so it never covers that commit.
    // (A branch with no commits of its own is already drawn clear of any commit.)
    let tip = head;
    if (ch.name && !ch.ghost && head) {
      tip = { x: head.x + TIP * DX, y: head.y };
      points.push(tip);
    }
    return { id: ch.id, name: ch.name, remote: !!ch.remote, lane: ch.lane, points, head, tip, headSha: ch.headSha };
  });

  const merges = [];
  for (const c of commits) {
    for (const p of c.parents.slice(1)) {
      if (nodes.has(p)) merges.push({ from: nodes.get(p), to: nodes.get(c.sha), branch: nodes.get(c.sha).branch });
    }
  }

  const ys = lines.map((l) => l.head?.y ?? 0);
  const tipXs = lines.map((l) => l.tip?.x ?? 0);
  const remoteMarks = [...marks].map(([sha, names]) => ({ sha, names, node: nodes.get(sha) }));

  return {
    nodes,
    lines,
    merges,
    remoteMarks,
    width: Math.max(Math.max(commits.length - 1, 1) * DX, ...tipXs),
    minY: Math.min(0, ...ys),
    maxY: Math.max(0, ...ys),
  };
}

const curve = (a, b) => {
  const mx = (b.x - a.x) / 2;
  return ` C${a.x + mx},${a.y} ${b.x - mx},${b.y} ${b.x},${b.y}`;
};

/** Branch line: peel off the parent lane in one smooth S-curve, then flow straight on. */
export function flowPath(points) {
  if (!points.length) return '';
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a.y === b.y) {
      d += ` L${b.x},${b.y}`;
    } else {
      const bend = { x: a.x + Math.min(DX, b.x - a.x), y: b.y };
      d += curve(a, bend);
      if (bend.x < b.x) d += ` L${b.x},${b.y}`;
    }
  }
  return d;
}

/** Merge strand: continue along the source lane, then sweep into the merge commit. */
export function mergePath(from, to) {
  const bendX = Math.max(from.x, to.x - DX);
  let d = `M${from.x},${from.y}`;
  if (bendX > from.x) d += ` L${bendX},${from.y}`;
  return d + curve({ x: bendX, y: from.y }, to);
}
