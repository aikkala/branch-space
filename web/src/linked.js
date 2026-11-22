// Linked projects ("this project uses project B"): the words on each faint line, where it touches this project's
// graph, and its shape (see linkedCheckout() in server/links.js for what the server sends).

const files = (n) => (n === 1 ? '1 file' : `${n} files`);
const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Where B's own folder is, in a few words: "main", "a specific save point". */
function whereText(checkout) {
  if (!checkout) return 'nothing yet';
  return checkout.branch ?? 'a specific save point';
}

/**
 * `link`: { name, path, missing, checkout: { sha, branch, unsaved, at, subject } | null, working: [{ branch }] }.
 * `project`: this project's name. Returns { label, warning, title }: `warning` (or null) is the mismatch between
 * where Claude is changing B and what B's folder (the one this project uses) has open.
 */
export function linkedText(link, { project = 'this project' } = {}) {
  const { name, checkout } = link;
  if (link.missing) {
    return {
      label: `${name}: can't be found`,
      warning: null,
      title: `${project} uses ${name}, but there is no project in ${link.path} any more. Unlink it, or link it again from the project menu.`,
    };
  }
  const title = [];
  let label;
  if (!checkout) {
    label = `${name}: nothing saved yet`;
    title.push(`${name}'s folder (${link.path}) has no saved changes (commits) yet.`);
  } else if (checkout.branch) {
    label = `${name}: on ${checkout.branch}`;
    title.push(`${project} uses ${name}'s folder (${link.path}), which is on the branch "${checkout.branch}".`);
  } else {
    label = `${name}: on a specific save point${checkout.at ? ` (same as ${checkout.at})` : ''}`;
    title.push(`${project} uses ${name}'s folder (${link.path}), which is looking at one exact save point, not at a branch.`);
  }
  if (checkout) {
    title.push(`Latest change there: “${checkout.subject || '(no message)'}” (${checkout.sha.slice(0, 7)})`);
    title.push(
      checkout.unsaved > 0
        ? `${checkout.unsaved === 1 ? 'One file has' : `${files(checkout.unsaved)} have`} changes there that haven't been saved yet (not committed).`
        : 'No unsaved changes there.',
    );
  }
  let warning = null;
  const working = (link.working ?? []).map((w) => w.branch);
  if (working.length) {
    const where = checkout?.branch ? `on ${checkout.branch}` : `at ${whereText(checkout)}`;
    warning = `Claude is changing ${name} on ${list(working)}, but ${project} uses ${name}'s main folder ${where}`;
    title.push(
      `${warning}. Claude's changes are made in a separate folder and won't be what ${project} sees until they are ` +
        `put into ${checkout?.branch ?? 'that folder'} (or that folder is switched to ${working.length === 1 ? 'that branch' : 'one of them'}).`,
    );
  }
  title.push('This line is a reminder of where the other project is, not part of this project\'s history.');
  return { label, warning, title: title.join('\n') };
}

/**
 * Where the lines touch this project's graph: the tip of a branch Claude is working on (the work in progress), else
 * the main line's latest commit. `lines`: the layout's lines ({ name, remote, tip: { x, y } }); `jobs`: branch -> job.
 * Returns { x, y, branch } or null.
 */
export function linkAnchor(lines, { jobs = {}, defaultBranch } = {}) {
  const local = lines.filter((l) => l.name && !l.remote && l.tip);
  const running = local
    .filter((l) => jobs[l.name]?.status === 'running')
    .sort((a, b) => (jobs[b.name].startedAt ?? 0) - (jobs[a.name].startedAt ?? 0))[0];
  const line = running ?? local.find((l) => l.name === defaultBranch) ?? local[0];
  return line ? { x: line.tip.x, y: line.tip.y, branch: line.name } : null;
}

/**
 * The shape of the `i`-th link's line, in screen coordinates: it drifts in from the top edge of the view, touches
 * `at` (the anchor, in screen coordinates) from a little above, and drifts off to the lower left, fading out.
 * Returns { d, start, touch, end, label } (`label`: where its words go, on the incoming part).
 */
export function linkGeometry(at, i = 0) {
  const touch = { x: at.x, y: at.y - 24 - i * 7 };
  const start = { x: at.x + 220 + i * 120, y: -20 };
  const end = { x: at.x - 180 - i * 40, y: at.y + 110 + i * 20 };
  const c1 = { x: start.x - 10, y: Math.max(start.y + 40, touch.y - 140) };
  const c2 = { x: touch.x + 90, y: touch.y };
  const c3 = { x: touch.x - 90, y: touch.y };
  const c4 = { x: end.x + 60, y: end.y - 50 };
  const d = `M${start.x},${start.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${touch.x},${touch.y} C${c3.x},${c3.y} ${c4.x},${c4.y} ${end.x},${end.y}`;
  // A point high on the incoming curve, well clear of the branches' own labels next to their end dots.
  const t = 0.3;
  const u = 1 - t;
  const label = {
    x: u * u * u * start.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * touch.x,
    y: u * u * u * start.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * touch.y,
  };
  return { d, start, touch, end, label };
}
