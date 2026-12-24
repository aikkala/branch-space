// The phone tour's --sense: "does this screen make sense?". Each screen in SCREENS (phone-tour.mjs) may say, in its
// `situation`, where the person is and what they most want there. For those screens the tour also notes, in the page,
// the headings, buttons, links and text boxes on screen from top to bottom (outlineScript). Afterwards the real Claude
// Code (`claude -p`, read-only, as for --look) gets one phone screenshot of each such screen and, when desktop sizes were
// taken, one desktop screenshot too (the first desktop size), each with its situation and outline, a few screens at a
// time, and judges whether the screen makes sense for that situation: whether what the person most needs is easy to
// find, and whether anything is confusing or out of place. Phone and desktop are judged apart (a screen can be clear on
// one and confusing on the other), and compared apart with an earlier run's verdicts (senseScreens). It uses the
// person's Claude usage, so it runs only when asked; --look (the layout check) stays separate.

import fs from 'node:fs';
import path from 'node:path';
import { runOnce } from './tour-look.mjs';

/**
 * Runs in the page: the headings, buttons, links, tabs, text boxes and choices on screen (not covered by something
 * else), top to bottom and then left to right, as ["heading: Settings", "button: Save", …]; also the branch names in
 * the picture. Stops at `max` items, each cut to `chars` characters.
 */
export function outlinePage({ max = 80, chars = 90 } = {}) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const clean = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
  const short = (t) => (t.length > chars ? `${t.slice(0, chars - 1)}…` : t);
  const ACTIVE = 'button, [role=button], [role=tab], [role=menuitem], summary, a[href], input[type=submit], input[type=button]';
  const ALL = `h1, h2, h3, h4, h5, h6, [role=heading], legend, ${ACTIVE}, textarea, input:not([type]), input[type=text], input[type=search], select, svg g.label text`;
  const kindOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    if (tag === 'text') return 'branch in the picture';
    if (/^h[1-6]$/.test(tag) || role === 'heading' || tag === 'legend') return 'heading';
    if (tag === 'textarea' || (tag === 'input' && !['submit', 'button'].includes(el.type))) return 'text box';
    if (tag === 'select') return 'choice';
    if (role === 'tab') return 'tab';
    if (tag === 'a' && !role) return 'link';
    return 'button';
  };
  const textOf = (el, kind) => {
    if (kind === 'text box') return clean(el.getAttribute('aria-label') || el.placeholder || el.value) || '(empty)';
    if (kind === 'choice') return clean(el.getAttribute('aria-label') || el.selectedOptions?.[0]?.textContent);
    if (kind === 'branch in the picture') return clean(el.firstChild?.textContent ?? el.textContent);
    if (el.tagName === 'INPUT') return clean(el.value || el.getAttribute('aria-label'));
    // (A button drawn in SVG has no innerText, and its textContent would run its label and its <title> (the hover
    // text) together, "▶ 1" + "1 job ran…" read as "▶ 11 job ran…": its aria-label, else its text without the <title>.)
    if (el.innerText === undefined) {
      const own = [...el.querySelectorAll('*')].filter((n) => n.tagName.toLowerCase() !== 'title' && !n.closest('title') && !n.children.length).map((n) => n.textContent).join(' ');
      return clean(el.getAttribute('aria-label')) || clean(own) || '(an icon, no label)';
    }
    return clean(el.innerText || el.textContent) || clean(el.getAttribute('aria-label') || el.getAttribute('title')) || '(an icon, no label)';
  };
  const onScreen = (el) => {
    if (!el.getClientRects().length) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= H || r.right <= 0 || r.left >= W) return null;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || Number(st.opacity) === 0) return null;
    // Covered by something else (a window or sheet on top of it): not seen.
    const x = Math.min(Math.max(r.left + r.width / 2, 1), W - 1);
    const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 10), 1), H - 1);
    const hit = document.elementFromPoint(x, y);
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) return null;
    return r;
  };
  const items = [];
  for (const el of document.querySelectorAll(ALL)) {
    // Something inside a button or link is part of its label, not a thing of its own.
    if (el.parentElement?.closest(ACTIVE)) continue;
    const r = onScreen(el);
    if (!r) continue;
    const kind = kindOf(el);
    const text = textOf(el, kind);
    if (!text) continue;
    items.push({ top: Math.round(r.top / 4), left: r.left, line: `${kind}: ${short(text)}` });
  }
  items.sort((a, b) => a.top - b.top || a.left - b.left);
  // (A heading made of a button, as a foldable section's is, would otherwise come twice.)
  const out = [];
  for (const it of items) {
    const prev = out.at(-1);
    if (prev && prev.split(': ').slice(1).join(': ') === it.line.split(': ').slice(1).join(': ')) continue;
    out.push(it.line);
    if (out.length >= max) break;
  }
  return out;
}

/** The JavaScript text that collects a screen's outline in the page (see outlinePage). */
export function outlineScript(opts = {}) {
  return `(${outlinePage.toString()})(${JSON.stringify(opts)})`;
}

/** Whether a screenshot was taken at a phone size or a desktop size: 'phone' or 'desktop'. */
export const senseKind = (row) => (row.phone === false ? 'desktop' : 'phone');

export const SENSE_KINDS = ['phone', 'desktop'];

/**
 * What --sense looks at: for each screen in `screens` with a situation, one phone screenshot of it (the first at a
 * phone size with the keyboard closed) and one desktop screenshot (the first at a desktop size), as { screen,
 * situation, kind, row }; a screen taken at only one kind of size gets only that one. Screens without a situation, or
 * not reached, are left out.
 */
export function senseShots(rows, screens) {
  const out = [];
  for (const s of screens) {
    if (!s.situation) continue;
    const shots = rows.filter((r) => r.screen === s.name && r.shot && !r.error && !r.keyboardOpen);
    for (const kind of SENSE_KINDS) {
      const row = shots.find((r) => senseKind(r) === kind);
      if (row) out.push({ screen: s.name, situation: s.situation, kind, row });
    }
  }
  return out;
}

/**
 * The screens in groups of `size`, phone and desktop screenshots in groups of their own (so each group names a screen
 * once, and Claude judges a group at one kind of size).
 */
export function senseBatches(items, size = 6) {
  const out = [];
  const kinds = [...new Set(items.map((it) => it?.kind))];
  for (const kind of kinds) {
    const same = items.filter((it) => it?.kind === kind);
    for (let i = 0; i < same.length; i += size) out.push(same.slice(i, i + size));
  }
  return out;
}

/** What Claude is asked about one group of screens (their screenshots are files in the folder it runs in). */
export function sensePrompt(batch) {
  const screens = batch.map(({ screen, situation, row }) => {
    const outline = row.outline?.length ? row.outline.map((l, i) => `  ${i + 1}. ${l}`).join('\n') : '  (not known)';
    return `Screen "${screen}" (file ${row.file}, ${row.phone === false ? 'a computer screen' : 'a phone screen'} of ${row.size})\nSituation: ${situation}\nOn the screen, top to bottom:\n${outline}`;
  }).join('\n\n');
  return `You are checking whether the screens of a web app called Branch Space make sense to the person using it.
Branch Space draws a project's git branches as lines flowing through space, and lets Claude Code build each branch in
the background; from the picture people start tasks, merge branches, chat with Claude and run jobs. The people using it
are developers: normal developer terms (branch, commit, merge, PR, push, diff, environment variables, …) are fine and
are not a problem. They may not read the code, so the app should say what changed, why and how it was checked. These screenshots were taken by an automatic tour, with made-up sample
data, in this folder. For each screen you get the situation the person is in, and the headings, buttons, links and
text boxes on the screen in order from top to bottom (read from the page):

${screens}

Open every one of these files with the Read tool and look at it. Judge each screen as it shows at its own size (on a
computer more fits side by side and things are clicked with a mouse; on a phone they are tapped). For each screen,
judge for that situation:
- Is what the person most needs right now easy to find: near the top, clearly labelled, not buried among other things?
- Is anything confusing: unclear or ambiguous wording (technical terms are fine), things that seem to contradict each other, a button whose
  effect isn't clear, the same thing offered twice?
- Is anything out of place or distracting for that situation, or is something the person would expect missing?
Leave out layout details such as spacing, text cut off and colours (another check covers those), and the made-up sample
content itself. Only mention what a person would really stumble on. Keep each finding to one short, concise sentence (no
code, no CSS), saying where on the screen it is.

Answer with only a JSON object, nothing before or after it, with one key per screen name. Each value is an object with
"verdict": one of "clear", "mostly clear" or "confusing", and "findings": a list of at most 5 findings, most important
first (an empty list when the screen makes sense). For example:
{"chat": {"verdict": "clear", "findings": []}, "settings": {"verdict": "mostly clear", "findings": ["The Save button sits below three unrelated sections, so it is easy to miss."]}}`;
}

export const SENSE_VERDICTS = ['clear', 'mostly clear', 'confusing'];

/**
 * Claude's answer as { screen: { verdict, findings } } for the screens asked about (null for one it said nothing
 * about); throws when there's no usable JSON in it.
 */
export function parseSense(text, screens) {
  const s = String(text ?? '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Claude did not answer with its findings.');
  const found = JSON.parse(s.slice(start, end + 1));
  const out = {};
  for (const name of screens) {
    const v = found[name];
    if (!v || typeof v !== 'object') {
      out[name] = null;
      continue;
    }
    const list = Array.isArray(v.findings) ? v.findings : Array.isArray(v) ? v : [];
    const findings = list.map((x) => String(x).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 6);
    const said = String(v.verdict ?? '').toLowerCase().trim();
    const verdict = SENSE_VERDICTS.includes(said) ? said : findings.length ? 'mostly clear' : 'clear';
    out[name] = { verdict, findings };
  }
  return out;
}

/**
 * Has Claude judge whether each screen with a situation makes sense (see senseShots), `parallel` groups at a time.
 * Sets `sense` on each screenshot it looked at: { verdict, findings, situation }, or { error, situation } when that
 * group failed. Returns how many screenshots it looked at.
 */
export async function senseOfScreens(rows, { screens, folder, bin = process.env.CLAUDE_BIN || 'claude', model = null, parallel = 3, size = 6, timeout = 15 * 60000, log = () => {}, run = runOnce }) {
  const batches = senseBatches(senseShots(rows, screens), size);
  let next = 0, done = 0;
  const worker = async () => {
    for (let i = next++; i < batches.length; i = next++) {
      const batch = batches[i];
      try {
        const found = parseSense(await run({ bin, folder, prompt: sensePrompt(batch), model, timeout }), batch.map((b) => b.screen));
        for (const b of batch) b.row.sense = found[b.screen] ? { ...found[b.screen], situation: b.situation } : { error: 'Claude did not say anything about this screen', situation: b.situation };
      } catch (err) {
        for (const b of batch) b.row.sense = { error: err.message, situation: b.situation };
      }
      done += 1;
      log(`Claude judged ${done} of ${batches.length} groups of screens.`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, batches.length) }, worker));
  return batches.flat().length;
}

/**
 * The verdicts in a run's rows, per screen and kind of size: { [screen]: { phone: sense, desktop: sense } }, each with
 * the screenshot's size and file added. Only rows Claude judged count.
 */
export function senseVerdicts(rows) {
  const out = {};
  for (const r of rows ?? []) {
    if (!r?.sense || !r.screen) continue;
    const kind = senseKind(r);
    out[r.screen] ??= {};
    out[r.screen][kind] ??= { ...r.sense, size: r.size, file: r.file };
  }
  return out;
}

/**
 * An earlier run's verdicts (see senseVerdicts), read from the report.json in its folder; empty when it has none (no
 * folder, no report, or a run without --sense).
 */
export function earlierSense(folder) {
  if (!folder) return {};
  try {
    return senseVerdicts(JSON.parse(fs.readFileSync(path.join(folder, 'report.json'), 'utf8')));
  } catch {
    return {};
  }
}

/**
 * Compares this run's verdicts with an earlier run's (see earlierSense), phone with phone and desktop with desktop:
 * sets `was` (the earlier verdict) on the `sense` of each screenshot whose verdict changed. Returns the changes as
 * [{ screen, kind, was, now }].
 */
export function compareSense(rows, earlier = {}) {
  const changes = [];
  for (const r of rows) {
    if (!r.sense || r.sense.error) continue;
    const kind = senseKind(r);
    const before = earlier[r.screen]?.[kind];
    if (!before || before.error || before.verdict === r.sense.verdict) continue;
    r.sense.was = before.verdict;
    changes.push({ screen: r.screen, kind, was: before.verdict, now: r.sense.verdict });
  }
  return changes;
}

const SENSE_RANK = { confusing: 0, 'mostly clear': 1, clear: 2 };
/** How bad a verdict is, for sorting: confusing first, then mostly clear, clear, and couldn't judge or none last. */
export const senseRank = (v) => (!v ? 4 : v.error ? 3 : SENSE_RANK[v.verdict] ?? 2);

/**
 * Each screen Claude judged in this run, its phone and desktop verdicts side by side, with the earlier run's where
 * this run didn't judge that kind of size (marked `earlier: true`, for example the phones in a --desktop-only run) and
 * what an earlier verdict of the same kind was when this run's differs (`was`). As [{ screen, situation, phone,
 * desktop, differs }], the worst first; `differs` says phone and desktop got different verdicts.
 */
export function senseScreens(rows, earlier = {}) {
  const now = senseVerdicts(rows);
  const out = [];
  for (const [screen, kinds] of Object.entries(now)) {
    const item = { screen, situation: (kinds.phone ?? kinds.desktop).situation };
    for (const kind of SENSE_KINDS) {
      const before = earlier[screen]?.[kind];
      const v = kinds[kind];
      if (v) item[kind] = before && !before.error && !v.error && before.verdict !== v.verdict ? { ...v, was: before.verdict } : v;
      else if (before && !before.error) item[kind] = { ...before, earlier: true };
    }
    item.differs = !!(item.phone && item.desktop && !item.phone.error && !item.desktop.error && item.phone.verdict !== item.desktop.verdict);
    out.push(item);
  }
  const worst = (it) => Math.min(senseRank(it.phone), senseRank(it.desktop));
  return out.sort((a, b) => worst(a) - worst(b) || a.screen.localeCompare(b.screen));
}

/** One kind's verdict in words: "confusing", "confusing (was clear)", "clear (earlier run)" or "couldn't judge it". */
export function verdictWords(v) {
  if (!v) return 'not judged';
  if (v.error) return "couldn't judge it";
  return `${v.verdict}${v.was ? ` (was ${v.was})` : ''}${v.earlier ? ' (earlier run)' : ''}`;
}

/** A screen's verdicts on one line: "phone: confusing · desktop: mostly clear" (only the kinds it has). */
export function verdictLine(item) {
  return SENSE_KINDS.filter((k) => item[k]).map((k) => `${k}: ${verdictWords(item[k])}`).join(' · ');
}

/** How many screens got each verdict, per kind: "phone: 2 confusing, 5 mostly clear, 9 clear" (this run's only). */
export function senseCounts(items, kind) {
  const judged = items.map((it) => it[kind]).filter((v) => v && !v.earlier);
  if (!judged.length) return null;
  const parts = ['confusing', 'mostly clear', 'clear'].map((v) => [v, judged.filter((x) => !x.error && x.verdict === v).length]).filter(([, n]) => n).map(([v, n]) => `${n} ${v}`);
  const failed = judged.filter((x) => x.error).length;
  if (failed) parts.push(`${failed} couldn't be judged`);
  return `${kind}: ${parts.join(', ')}`;
}
