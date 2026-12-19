#!/usr/bin/env node
// The phone tour's colour check (`--styles`): just before each picture, every element in sight is listed with its
// computed colours (text, background, borders, shadows, SVG fill and stroke, filters, opacity), and the two runs can
// then be compared exactly, element by element. This shows whether a change to the colours (moving them into CSS
// variables, say) left a theme exactly as it was, which a picture comparison can't promise (stars and fireflies are
// placed at random; an opacity set on an element's own attribute, such as a star's random brightness, is left out).
//
//   node scripts/tour-styles.mjs <before folder> <after folder> [--max 20]
//
// Both folders are tour folders (their styles/ subfolder), or styles/ folders themselves. Prints each picture whose
// colours differ, with the first differences, and ends with exit code 1 when any do.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The computed properties compared. */
export const STYLE_PROPS = [
  'color', 'background-color', 'background-image', 'border-top-color', 'border-right-color', 'border-bottom-color',
  'border-left-color', 'outline-color', 'box-shadow', 'text-shadow', 'fill', 'stroke', 'stop-color', 'filter',
  'opacity', 'caret-color', 'text-decoration-color', 'accent-color',
];

/**
 * JavaScript run in the page (an expression): every element in sight, and its ::before and ::after, as
 * { "<path>": "<property>=<value>;…" }, the path made of tag names, classes and places among the siblings. Animations
 * are stopped at their start and transitions finished first, so the values don't depend on the moment.
 */
export function stylesScript() {
  return `(() => {
    for (const a of document.getAnimations()) { try { if (a instanceof CSSTransition) a.finish(); else { a.pause(); a.currentTime = 0; } } catch {} }
    const props = ${JSON.stringify(STYLE_PROPS)};
    const out = {};
    const name = (el) => {
      const cls = typeof el.className === 'string' ? el.className : el.className?.baseVal ?? '';
      const i = el.parentElement ? [...el.parentElement.children].indexOf(el) : 0;
      return el.localName + (cls.trim() ? '.' + cls.trim().split(/\\s+/).join('.') : '') + ':' + i;
    };
    const walk = (el, at) => {
      const key = at + '>' + name(el);
      const shown = el.getClientRects().length || el.closest('defs, mask, linearGradient, radialGradient, pattern, filter');
      if (shown) {
        for (const pseudo of [null, '::before', '::after']) {
          const cs = getComputedStyle(el, pseudo);
          if (pseudo && (cs.content === 'none' || cs.content === 'normal')) continue;
          // (An opacity written on the element itself is the page's own doing, such as each star's, picked at random.)
          out[key + (pseudo ?? '')] = props.map((p) => p + '=' + (p === 'opacity' && !pseudo && el.hasAttribute('opacity') ? 'attribute' : cs.getPropertyValue(p))).join(';');
        }
      }
      for (const c of el.children) walk(c, key);
    };
    walk(document.documentElement, '');
    return out;
  })()`;
}

/** The differences between two pictures' colours: [{ key, before, after }], before or after null where one is missing. */
export function compareStyles(before, after) {
  const diffs = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[key] ?? null;
    const b = after[key] ?? null;
    if (a === b) continue;
    if (a && b) {
      const pa = Object.fromEntries(a.split(';').map((s) => s.split(/=(.*)/s, 2)));
      const pb = Object.fromEntries(b.split(';').map((s) => s.split(/=(.*)/s, 2)));
      const changed = Object.keys({ ...pa, ...pb }).filter((p) => pa[p] !== pb[p]);
      diffs.push({ key, before: changed.map((p) => `${p}=${pa[p]}`).join('; '), after: changed.map((p) => `${p}=${pb[p]}`).join('; ') });
    } else diffs.push({ key, before: a, after: b });
  }
  return diffs;
}

/** Compare two tour folders' styles/: { compared, differing: [{ file, diffs }], missing: [file] }. */
export function compareStyleFolders(beforeDir, afterDir) {
  const dir = (d) => (fs.existsSync(path.join(d, 'styles')) ? path.join(d, 'styles') : d);
  const b = dir(beforeDir);
  const a = dir(afterDir);
  const files = fs.readdirSync(b).filter((f) => f.endsWith('.json')).sort();
  const differing = [];
  const missing = [];
  let compared = 0;
  for (const f of files) {
    if (!fs.existsSync(path.join(a, f))) { missing.push(f); continue; }
    compared++;
    const diffs = compareStyles(JSON.parse(fs.readFileSync(path.join(b, f), 'utf8')), JSON.parse(fs.readFileSync(path.join(a, f), 'utf8')));
    if (diffs.length) differing.push({ file: f, diffs });
  }
  return { compared, differing, missing };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const maxAt = args.indexOf('--max');
  const max = maxAt >= 0 ? Number(args.splice(maxAt, 2)[1]) : 20;
  if (args.length !== 2) {
    console.error('Usage: node scripts/tour-styles.mjs <before folder> <after folder> [--max 20]');
    process.exit(2);
  }
  const { compared, differing, missing } = compareStyleFolders(args[0], args[1]);
  for (const { file, diffs } of differing) {
    console.log(`${file}: ${diffs.length} element(s) differ`);
    for (const d of diffs.slice(0, max)) console.log(`  ${d.key}\n    before: ${d.before}\n    after:  ${d.after}`);
  }
  if (missing.length) console.log(`Not in the after folder: ${missing.join(', ')}`);
  console.log(`${compared} pictures compared, ${differing.length} with different colours.`);
  process.exit(differing.length ? 1 : 0);
}
