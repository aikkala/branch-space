import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { Starfield } from './Starfield.jsx';
import { Hunks } from './DiffDialog.jsx';
import { Modal } from './Dialogs.jsx';
import { Window, usePhone, useSidewaysPhone } from './Window.jsx';
import { MoreMenu } from './TopBarFit.jsx';
import { phoneCodeArea, pinchView, tapWords } from './touch.js';
import {
  codeSpaceLayout, placeSymbols, searchNodes, fitView, viewAt, flightView, clampK, MIN_K, MAX_K, hash32, SYMBOL_STEP,
} from './codespaceLayout.js';
import { describeMoreLabel, partProgress, partsToDescribe, progressText } from './describeProgress.js';
import { INFO_START, infoZoom, infoOpen, infoFolded, infoTabText } from './codespaceInfo.js';
import { hasSymbolLinks, isSymbolKind, linksOf } from './codespaceFocus.js';
import { LINE_FILTERS, testPartIds, hiddenTestFiles, keepLine, onlyTestsUse, saveLineFilter, savedLineFilter, shownLineFilter, testedByNote } from './lineFilter.js';
import { CodeFocus } from './CodeFocus.jsx';
import { CodeOverview } from './CodeOverview.jsx';
import { overviewArea, HINT_ROOM } from './codespaceOverview.js';
import { workflowSteps, filesToLoad, routeSegments, markWorkflowChanges } from './workflowTour.js';
import { WorkflowPicker, WorkflowTour } from './WorkflowTour.jsx';
import { reviewWalk, walkCaption } from './guidedWalk.js';

/**
 * Code Space (see docs/code-space.md): a branch's code as a space. Parts of the project are clouds, files are
 * glowing bodies inside them, and zooming in on a file shows its classes and functions around it (semantic zoom:
 * what is drawn depends on how far you are zoomed in). Lines show which files use which and, zoomed in close, which
 * classes and functions call or create which; pointing at something colours its lines by which way they go (what it
 * uses, what uses it). Clicking something opens
 * a panel with what it is for, where that description came from, what it uses and its code. Its "Show connections"
 * swaps the space for the focus view (CodeFocus.jsx): just that thing, what it uses and what uses it. Workflows
 * from system.yaml can be followed step by step (WorkflowTour.jsx): their route is drawn through the space and the
 * tour flies from step to step. The overview (CodeOverview.jsx, switched on in the top bar) shows how the project is put
 * together instead: its parts as boxes in rows, parts that use others above the parts they rely on.
 *
 * Everything is drawn in screen coordinates (positions × zoom + pan), so text stays the same size at every zoom
 * and only what is on screen is drawn.
 */

const FILE_K = 0.22; // files are drawn from this zoom on
const INFO_FOLD_K = FILE_K * 2; // zoomed in this far, the info box folds down to a small tab
const SYMBOL_K = 1.5; // classes and functions from this zoom on
const FEW_FILES = 10; // this few files (or classes and functions) on screen: every one shows its name, not only the ones pointed at
const AREA_K = FILE_K * 0.6; // comparing starts no closer than this: only the parts of the project, no files yet
const GROUP_EDGE_K = 0.6; // lines between parts of the project, below this zoom
const FILE_EDGE_K = 0.3; // lines between files, from this zoom on
const MAX_FILE_DOTS = 2500;
const MAX_EDGES = 1500;
const MAX_SYMBOL_EDGES = 1500;
const PALETTE = 8; // --c-cs-0 … --c-cs-7
const TOPBAR = 64;
const PANEL_W = 392;
const FLIGHT_MS = 850;

export const KIND_TEXT = {
  subsystem: 'Part of the project',
  file: 'File',
  class: 'Class (a group of related code)',
  function: 'Function',
  method: 'Method (a function inside a class)',
};
const KIND_ICON = { subsystem: '◌', file: '●', class: '◆', function: 'ƒ', method: '·' };
export const SOURCE_TEXT = {
  claude: 'Written by Claude',
  docstring: 'Taken from a comment in the code',
  code: 'Worked out from the code',
};
export const STATUS_TEXT = {
  fresh: 'Up to date',
  stale: 'May be out of date: the code has changed since this was written',
  undescribed: 'Not described yet',
};
// Comparing: what happened to a file, class or function.
export const CHANGE_TEXT = { new: 'New', changed: 'Changed', removed: 'Taken out' };
const CHANGE_ORDER = { new: 0, changed: 1, removed: 2 };

const PR_OPTION = ' PR'; // the branch picker's entry for the PR being looked at (branch names can't have spaces)

const colourOf = (groupId) => hash32(String(groupId)) % PALETTE;
const FOCUS_TOP = 118; // the focus view starts below the box that says what it shows
// …and ends above the hint at the bottom of the screen (overviewArea in codespaceOverview.js does the same). On a
// phone that box is folded into the bar's "Key & summary" button and the hint is hidden: it fills what is under the bar.
const focusArea = (a, phone) => (phone ? { ...a, top: a.top + 8, height: Math.max(a.height - 16, 100) }
  : { ...a, top: a.top + FOCUS_TOP, height: Math.max(a.height - FOCUS_TOP - HINT_ROOM, 100) });
const clip = (s, n) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s);
const smooth = (a, b, v) => Math.min(1, Math.max(0, (v - a) / (b - a)));
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const symbolLabel = (n) => (n.kind === 'class' ? n.name : `${n.name}()`);

/** A soft curve from a to b, bending to one side (so a→b and b→a don't sit on top of each other). */
function curve(ax, ay, bx, by) {
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const dx = bx - ax;
  const dy = by - ay;
  return `M${ax},${ay} Q${mx - dy * 0.18},${my + dx * 0.18} ${bx},${by}`;
}

/**
 * The Code Space of `branch` (any branch or commit). `sha`: the branch's current commit, so the space reloads when
 * Claude adds work; `branches`: names for the branch picker; `onBranch(name)` switches; `onBack()` returns to the
 * branches (or to the PR review, `backLabel`). `active`: whether this space is the one on screen (keyboard shortcuts
 * only work then).
 *
 * Comparing (`compare`, toggled with `onCompare`): a branch is shown against where it started; `pr` ({ number,
 * title, base, branch }) shows a PR's code (downloaded from GitHub) against the branch it is meant for. New code
 * glows green, changed amber, removed shows as red ghosts, changed descriptions get a ✎ and unchanged code dims.
 * `canCompare`: false for the main line (it has nothing to be compared with). Unchanged code that uses changed code
 * is marked "may be affected" (a dashed ring). `onReview()` opens the review view of what is being compared.
 * Comparing also starts with no lines to tests when the saved choice is all lines (see `shownLineFilter`).
 *
 * `target` ({ key, id } or { key, workflow }, optional): once the code is loaded, fly to the part, file, class or
 * function `id` and open its panel, or follow workflow `workflow` step by step. A new `key` aims again (the review's
 * "Show in Code Space" and its "where to look closely" items use this).
 *
 * Working from the map: `onNewTask(focus)` opens the New task form about a node ("New task here"; focus is
 * { id, kind, name, path, label }); "Describe this project" starts Claude describing it and calls `onDescribing(job)`.
 */
export function CodeSpace({ active, branch, sha, branches, onBranch, onBack, backLabel = '← Branch Space', pr = null, compare = false, onCompare, canCompare = true, onNewTask, onDescribing, onReview, target = null }) {
  const stageRef = useRef(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [model, setModel] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [extra, setExtra] = useState(() => new Map()); // file path -> symbol nodes loaded later (big projects)
  const requested = useRef(new Set());
  const [view, setViewState] = useState(null);
  const viewRef = useRef(null);
  const flight = useRef(null);
  const [selected, setSelected] = useState(null);
  const [hover, setHover] = useState(null);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [pick, setPick] = useState(0);
  const [changesOpen, setChangesOpen] = useState(false);
  const [describing, setDescribing] = useState(false); // the "Describe this project" form is open
  const [info, setInfo] = useState(INFO_START); // the info box: folded to a tab when zoomed in, unless opened
  const searchRef = useRef(null);
  const [prRefs, setPrRefs] = useState(null); // { head, base, comparedTo }: the PR's code, once downloaded
  const [focusView, setFocusView] = useState(null); // { id, depth }: the focus view on one thing, instead of the space
  const [tour, setTour] = useState(null); // { id, step }: the workflow being followed, and the step it is at (or null)
  const [overview, setOverview] = useState(false); // the overview of the project's parts, instead of the space
  const [keptLineFilter, setKeptLineFilter] = useState(savedLineFilter);
  const [reviewLineFilter, setReviewLineFilter] = useState(null); // picked while comparing
  const lineFilter = shownLineFilter(keptLineFilter, { comparing: compare, reviewPick: reviewLineFilter }); // which lines to draw (see lineFilter.js)
  // Only the person's own pick is saved, never the one a review starts with.
  const setLineFilter = (id) => {
    setKeptLineFilter(id);
    setReviewLineFilter(compare ? id : null);
    saveLineFilter(id);
  };

  const setView = useCallback((v) => {
    const next = typeof v === 'function' ? v(viewRef.current) : v;
    viewRef.current = next;
    setViewState(next);
  }, []);
  const stopFlight = () => {
    if (flight.current) cancelAnimationFrame(flight.current);
    flight.current = null;
  };

  // ---- loading ----------------------------------------------------------------------------------------------
  // A PR: download its code first (and find out what to compare it with).
  const prNumber = pr?.number ?? null;
  // Whether code is still on its way (read by `target`, which waits for it; refs, so they are right at once).
  const prWaiting = useRef(false);
  const inFlight = useRef(false);
  useEffect(() => {
    setPrRefs(null);
    prWaiting.current = !!prNumber;
    if (!prNumber) return undefined;
    let stale = false;
    setLoading(true);
    const q = new URLSearchParams();
    if (pr.base) q.set('base', pr.base);
    if (pr.branch) q.set('branch', pr.branch);
    api(`/api/prs/${prNumber}/codespace?${q}`)
      .then((r) => {
        if (stale) return;
        prWaiting.current = false;
        setPrRefs(r);
      })
      .catch((err) => {
        if (stale) return;
        prWaiting.current = false;
        setError(err.message);
        setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [prNumber]); // eslint-disable-line react-hooks/exhaustive-deps

  const ref = pr ? prRefs?.head : branch;
  const compareQuery = !compare ? ''
    : pr ? (prRefs ? `&base=${prRefs.base}&baseLabel=${encodeURIComponent(prRefs.comparedTo)}` : '')
    : '&compare=1';
  useEffect(() => {
    if (!ref) return undefined;
    let stale = false;
    setLoading(true);
    inFlight.current = true;
    api(`/api/codespace?ref=${encodeURIComponent(ref)}${compareQuery}`)
      .then((m) => {
        if (stale) return;
        setModel((old) => (old?.sha === m.sha && old?.compare?.mergeBase === m.compare?.mergeBase ? old : m));
        setError(null);
      })
      .catch((err) => !stale && setError(err.message))
      .finally(() => {
        if (stale) return;
        inFlight.current = false;
        setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [ref, compareQuery, sha]);

  useEffect(() => {
    setExtra(new Map());
    requested.current = new Set();
  }, [model]);

  // Classes and functions of `paths` that weren't sent with the model (big projects send them as you zoom in).
  const loadSymbols = useCallback((paths) => {
    if (!model || !paths.length) return;
    const want = paths.filter((p) => !requested.current.has(p)).slice(0, 40);
    if (!want.length) return;
    for (const p of want) requested.current.add(p);
    const forBase = model.compare ? `&base=${model.compare.mergeBase}` : '';
    api(`/api/codespace?ref=${model.sha}${forBase}&only=${want.map(encodeURIComponent).join(',')}`)
      .then((m) => {
        setExtra((old) => {
          const next = new Map(old);
          for (const p of want) next.set(p, []);
          for (const n of m.nodes) if (n.path && n.id.includes('#') && next.has(n.path)) next.get(n.path).push(n);
          return next;
        });
      })
      .catch(() => {
        for (const p of want) requested.current.delete(p);
      });
  }, [model]);

  // ---- the model, indexed -------------------------------------------------------------------------------------
  const layout = useMemo(() => (model ? codeSpaceLayout(model) : null), [model]);
  const index = useMemo(() => {
    const nodes = model ? [...model.nodes] : [];
    for (const list of extra.values()) nodes.push(...list);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const symbolsOf = new Map(); // file id -> its classes and functions
    const filesOf = new Map(); // subsystem id -> its files
    const childrenOf = new Map();
    for (const n of nodes) {
      if (n.kind === 'file') {
        if (!filesOf.has(n.parent)) filesOf.set(n.parent, []);
        filesOf.get(n.parent).push(n);
      } else if (n.kind !== 'subsystem') {
        if (!symbolsOf.has(n.path)) symbolsOf.set(n.path, []);
        symbolsOf.get(n.path).push(n);
      }
      if (n.parent) {
        if (!childrenOf.has(n.parent)) childrenOf.set(n.parent, []);
        childrenOf.get(n.parent).push(n);
      }
    }
    // Comparing: everything that changed, and the files and parts of the project with a change in them (the rest dims).
    const touched = new Set();
    const changed = [];
    if (model?.compare) {
      for (const n of nodes) {
        // `changedInside`: a file with changes to its classes and functions (sent even when they weren't).
        if (!n.change && !n.descriptionChanged && !n.changedInside) continue;
        if (n.kind === 'file') changed.push(n);
        for (let p = n; p && !touched.has(p.id); p = byId.get(p.parent)) touched.add(p.id);
      }
      changed.sort((a, b) => (CHANGE_ORDER[a.change] ?? 3) - (CHANGE_ORDER[b.change] ?? 3) || String(a.path).localeCompare(String(b.path)));
    }
    const groups = nodes.filter((n) => n.kind === 'subsystem' && (filesOf.get(n.id) ?? []).some((f) => f.change !== 'removed'));
    // Whether classes and functions are linked to each other (not only files): the focus view then uses their links.
    const symbolLinks = hasSymbolLinks(nodes);
    return { nodes, byId, symbolsOf, filesOf, childrenOf, touched, changed, groups, symbolLinks };
  }, [model, extra]);

  // The focus view's middle isn't in this code (another branch): back to the space.
  useEffect(() => {
    if (focusView && model && !index.byId.has(focusView.id)) setFocusView(null);
  }, [index]); // eslint-disable-line react-hooks/exhaustive-deps
  // Parts of the project with code files Claude hasn't described yet, or out-of-date descriptions (for "Describe the rest").
  const undescribedGroups = useMemo(() => partsToDescribe(index.groups, index.filesOf), [index]);

  // Where each file's classes and functions go (worked out the first time the file is looked at closely).
  const symbolCache = useMemo(() => new Map(), [layout, index]);
  const symbolsAt = useCallback((fileId) => {
    if (symbolCache.has(fileId)) return symbolCache.get(fileId);
    const f = layout?.files.get(fileId);
    const syms = index.symbolsOf.get(fileId);
    const at = f && syms?.length ? placeSymbols({ id: fileId, ...f }, syms) : new Map();
    symbolCache.set(fileId, at);
    return at;
  }, [layout, index, symbolCache]);

  const positionOf = useCallback((id) => {
    if (!layout) return null;
    if (layout.groups.has(id)) return layout.groups.get(id);
    if (layout.files.has(id)) return layout.files.get(id);
    const n = index.byId.get(id);
    if (!n?.path) return null;
    const p = symbolsAt(n.path).get(id);
    return p ? { ...p, r: 4 } : null;
  }, [layout, index, symbolsAt]);

  // ---- camera -----------------------------------------------------------------------------------------------
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ width: r.width, height: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // On a phone the bar is compact (two rows upright, one sideways; less-used controls in "More") and the panel is a
  // sheet along the bottom (see phoneCodeArea). The key and the summary boxes fold into the bar's "Key & summary"
  // button, opening under the bar over the picture; tapping the picture folds them away again.
  const phone = usePhone();
  const sideways = useSidewaysPhone();
  const [boxesOpen, setBoxesOpen] = useState(false);
  // Sideways the bar is one row, so search is a button that opens into the search box (and folds back when left empty).
  const [searchShown, setSearchShown] = useState(false);
  const searchFolded = phone && sideways && !searchShown;
  useEffect(() => {
    if (searchShown) searchRef.current?.focus();
  }, [searchShown]);
  const headerRef = useRef(null);
  const [barBottom, setBarBottom] = useState(TOPBAR); // where the bar ends on a phone, measured as it changes
  useEffect(() => {
    const el = headerRef.current;
    if (!el || !phone) return undefined;
    const measure = () => setBarBottom(el.offsetTop + el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [phone]);
  const areaFor = useCallback((withPanel) => {
    if (phone) return phoneCodeArea(size, barBottom, withPanel);
    const panel = withPanel && size.width > 800 ? PANEL_W : 0;
    return { left: 0, top: TOPBAR, width: Math.max(size.width - panel, 100), height: Math.max(size.height - TOPBAR, 100) };
  }, [size, phone, barBottom]);

  const fitAll = useCallback(() => {
    if (!layout || !size.width) return;
    stopFlight();
    setFocusView(null);
    setOverview(false);
    setView(fitView(layout.bounds, areaFor(!!selected), model?.compare ? AREA_K : 2.5));
  }, [layout, size, selected, areaFor, setView, model]);

  // Show everything the first time; after that the view stays put when switching branches (same file, same place).
  // Comparing starts zoomed out to the parts of the project (files and then classes and functions show as you zoom
  // in), also each time a comparison is newly shown.
  const startedCompare = useRef(null);
  useEffect(() => {
    if (!layout || !size.width) return;
    const base = model?.compare?.mergeBase ?? null;
    if (!viewRef.current || (base && startedCompare.current !== base)) {
      stopFlight();
      setView(fitView(layout.bounds, areaFor(false), base ? AREA_K : 2.5));
    }
    startedCompare.current = base;
  }, [layout, size, areaFor, setView, model]);

  // Another branch (or new work on this one): the layout is stable, so the view usually still shows the same
  // code. Keep what is selected exactly where it was on screen; if nothing at all is in view any more (e.g. the
  // other branch groups its files differently), show everything.
  const prevLayout = useRef(null);
  useEffect(() => {
    const before = prevLayout.current;
    prevLayout.current = layout;
    const v = viewRef.current;
    if (!before || !layout || !v || before === layout) return;
    const sel = selected && index.byId.get(selected);
    if (selected && !sel) setSelected(null);
    const anchor = sel ? (sel.kind === 'subsystem' || sel.kind === 'file' ? sel.id : sel.path) : null;
    const was = anchor && (before.groups.get(anchor) ?? before.files.get(anchor));
    const now = anchor && (layout.groups.get(anchor) ?? layout.files.get(anchor));
    if (was && now) {
      stopFlight();
      setView({ ...v, x: v.x + (was.x - now.x) * v.k, y: v.y + (was.y - now.y) * v.k });
      return;
    }
    const W = size.width;
    const H = size.height;
    const seen = [...layout.groups.values()].some((g) => {
      const X = g.x * v.k + v.x;
      const Y = g.y * v.k + v.y;
      const R = g.r * v.k;
      return X + R > 0 && X - R < W && Y + R > 0 && Y - R < H;
    });
    if (!seen && W) {
      stopFlight();
      setView(fitView(layout.bounds, areaFor(!!sel), 2.5));
    }
  }, [layout]); // eslint-disable-line react-hooks/exhaustive-deps

  const flyTo = useCallback((target) => {
    stopFlight();
    const from = viewRef.current;
    if (!from) {
      setView(target);
      return;
    }
    const area = areaFor(true);
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / FLIGHT_MS);
      setView(flightView(from, target, t, area));
      flight.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    flight.current = requestAnimationFrame(step);
  }, [areaFor, setView]);
  useEffect(() => stopFlight, []);

  /** Fly to node `id` at a zoom that shows it well, and (unless `select` is false) open its panel. */
  const focus = useCallback((id, { select = true } = {}) => {
    const n = index.byId.get(id);
    const p = positionOf(id);
    if (!n || !p) return;
    if (select) setSelected(id);
    const area = areaFor(select || !!selected);
    const fitR = Math.min(area.width, area.height) * 0.42;
    let k;
    if (n.kind === 'subsystem') k = Math.min(SYMBOL_K * 0.9, fitR / p.r);
    else if (n.kind === 'file') k = Math.max(SYMBOL_K * 1.4, Math.min(6, fitR / p.r));
    else k = 6.5;
    if (n.kind === 'file' && n.symbolCount > 0 && !index.symbolsOf.has(n.id)) loadSymbols([n.id]);
    flyTo(viewAt(p.x, p.y, clampK(k), area));
  }, [index, positionOf, areaFor, selected, flyTo, loadSymbols]);

  const onWheel = (e) => {
    if (!viewRef.current) return;
    stopFlight();
    const r = stageRef.current.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    setView((v) => {
      const k = clampK(v.k * Math.exp(-e.deltaY * 0.0015));
      return { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
    });
  };

  // Two fingers (touch screens) zoom the picture around the point between them, as on the branch picture; while
  // they do, the first finger's drag doesn't move it and lifting it doesn't count as a tap.
  const fingers = useRef({ at: new Map(), pinch: null, pinched: false });
  const onTouchDown = (e) => {
    if (e.pointerType !== 'touch' || !viewRef.current) return;
    const f = fingers.current;
    const r = stageRef.current.getBoundingClientRect();
    const at = (ev) => ({ x: ev.clientX - r.left, y: ev.clientY - r.top });
    f.at.set(e.pointerId, at(e));
    if (f.at.size === 2) {
      e.stopPropagation();
      stopFlight();
      const [a, b] = [...f.at.values()];
      f.pinch = { view: viewRef.current, a, b };
      f.pinched = true;
    }
    if (f.at.size !== 1) return;
    const move = (ev) => {
      if (!f.at.has(ev.pointerId)) return;
      f.at.set(ev.pointerId, at(ev));
      if (!f.pinch || f.at.size < 2) return;
      const [a1, b1] = [...f.at.values()];
      setView(pinchView(f.pinch.view, f.pinch.a, f.pinch.b, a1, b1, { min: MIN_K, max: MAX_K }));
    };
    const up = (ev) => {
      if (!f.at.delete(ev.pointerId)) return;
      if (f.at.size < 2) f.pinch = null;
      if (f.at.size) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      // after the pan's own pointerup (registered before this one) has seen that it was a pinch
      setTimeout(() => { f.pinched = false; });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // Dragging anywhere that isn't a file or a class/function moves around; a click without moving selects the part
  // of the project under the pointer (or closes the panel on empty space).
  const onPointerDown = (e) => {
    if (e.button !== 0 || e.target.closest('[data-pick]') || !viewRef.current) return;
    stopFlight();
    const start = { cx: e.clientX, cy: e.clientY, ...viewRef.current };
    const groupId = e.target.closest('[data-group]')?.dataset.group ?? null;
    let moved = false;
    const id = e.pointerId;
    const move = (ev) => {
      if (ev.pointerId !== id || fingers.current.pinched) return;
      if (!moved && Math.hypot(ev.clientX - start.cx, ev.clientY - start.cy) < 4) return;
      moved = true;
      setView((v) => ({ ...v, x: start.x + ev.clientX - start.cx, y: start.y + ev.clientY - start.cy }));
    };
    const up = (ev) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (moved || fingers.current.pinched) return;
      if (groupId) focus(groupId);
      else setSelected(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---- the focus view -------------------------------------------------------------------------------------------
  /** Show `id` with what it uses and what uses it, instead of the whole space. */
  const showConnections = useCallback((id) => {
    setOverview(false);
    setFocusView((f) => ({ id, depth: f?.depth ?? 1 }));
    setSelected(id);
  }, []);
  /** Leave the focus view and fly to `id` in the space. */
  const openInSpace = useCallback((id) => {
    setFocusView(null);
    setOverview(false);
    focus(id);
  }, [focus]);
  // Picking something (search, the panel's links): in the focus view it becomes the middle (a part of the project
  // has no connections of its own to show, so that flies to it in the space instead).
  const pending = useRef(null); // a class or function picked before its file's classes and functions were loaded
  const pickNode = useCallback((id) => {
    const n = index.byId.get(id);
    if (!n && id.includes('#')) {
      // Big projects: a link to a class or function not loaded yet. Load its file's, go to the file meanwhile.
      const file = id.slice(0, id.indexOf('#'));
      pending.current = { id, inFocus: !!focusView };
      loadSymbols([file]);
      if (!focusView && index.byId.has(file)) focus(file);
      return;
    }
    if (focusView && n && n.kind !== 'subsystem') showConnections(id);
    else openInSpace(id);
  }, [focusView, index, showConnections, openInSpace, loadSymbols, focus]);
  useEffect(() => {
    const p = pending.current;
    if (!p || !index.byId.has(p.id)) return;
    pending.current = null;
    if (p.inFocus) showConnections(p.id);
    else focus(p.id);
  }, [index]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- workflows: following one step by step ------------------------------------------------------------------
  // Comparing: what happened to each workflow (server/workflowChanges.js), and the ones taken out on this branch,
  // which can still be followed (their steps as they were).
  const workflowChanges = model?.compare?.workflows ?? null;
  const changeOf = useMemo(() => new Map((workflowChanges ?? []).map((w) => [w.id, w])), [workflowChanges]);
  const workflows = useMemo(() => {
    const now = model?.system?.workflows ?? [];
    const gone = (workflowChanges ?? []).filter((w) => w.status === 'removed')
      .map((w) => ({ id: w.id, name: w.name, description: w.description, steps: w.steps.map((st) => ({ id: st.id, text: st.text })) }));
    return [...now, ...gone];
  }, [model, workflowChanges]);
  const tourWorkflow = tour ? workflows.find((w) => w.id === tour.id) ?? null : null;
  const comparingModel = !!model?.compare;
  const tourChange = tourWorkflow ? changeOf.get(tourWorkflow.id) ?? null : null;
  const tourSteps = useMemo(() => (tourWorkflow
    ? markWorkflowChanges(workflowSteps(tourWorkflow, index, { comparing: comparingModel }), tourChange, index)
    : []), [tourWorkflow, index, comparingModel, tourChange]);
  // Big projects: the classes and functions the steps point at may not have been sent yet.
  useEffect(() => {
    const want = filesToLoad(tourSteps);
    if (want.length) loadSymbols(want);
  }, [tourSteps, loadSymbols]);
  // This branch has no such workflow: end the tour.
  useEffect(() => {
    if (tour && model && !tourWorkflow) setTour(null);
  }, [tour, model, tourWorkflow]);
  /** Go to step `i` of the tour: fly to it in the space and open its panel. */
  const goToStep = useCallback((i) => {
    const s = tourSteps[i];
    if (!s) return;
    setTour((t) => t && { ...t, step: i });
    if (s.node) {
      openInSpace(s.id);
    } else if (s.state === 'loading') {
      pending.current = { id: s.id, inFocus: false }; // flies there once its file's classes and functions arrive
      setFocusView(null);
      focus(s.file.id, { select: false });
    } else {
      setSelected(null); // its code isn't here: show where its file is, if that still is
      if (s.file) {
        setFocusView(null);
        focus(s.file.id, { select: false });
      }
    }
  }, [tourSteps, openInSpace, focus]);
  const startTour = (id) => {
    if (phone) setBoxesOpen(true); // its steps and "Next step" are in the boxes
    setOverview(false);
    setTour({ id, step: null });
    setSelected(null);
  };

  // ---- aimed at from outside (the review view): a spot to fly to, or a workflow to follow ----------------------
  const [aim, setAim] = useState(null);
  useEffect(() => {
    if (target) setAim(target);
  }, [target?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!aim || !model || !layout || !size.width || inFlight.current || prWaiting.current) return;
    if (compare && !model.compare) return; // the comparison is still on its way
    setAim(null);
    setFocusView(null);
    setOverview(false);
    // Arriving at a stop of the guided walk (the review's spots are its stops): the walk carries on from there.
    const stopAt = walk.stops.findIndex((st) => (aim.workflow ? st.workflow === aim.workflow : st.id === aim.id));
    setWalkAt(stopAt >= 0 && (aim.workflow || aim.id) ? stopAt : null);
    if (aim.workflow) {
      if (workflows.some((w) => w.id === aim.workflow)) startTour(aim.workflow);
      return;
    }
    setTour(null);
    const id = aim.id;
    if (!id) return;
    if (index.byId.has(id)) {
      focus(id);
    } else if (id.includes('#')) {
      // Big projects: its file's classes and functions weren't sent yet. Go to the file while they load.
      const file = id.slice(0, id.indexOf('#'));
      pending.current = { id, inFocus: false };
      loadSymbols([file]);
      if (index.byId.has(file)) focus(file, { select: false });
    }
  }, [aim, model, layout, size.width, loading, prRefs, compare, index, workflows, focus, loadSymbols]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- comparing: the guided walk through the change, and the "!" on spots worth a close look ----------------
  // The same order and spots as the review view's steps 3 and 4 (see guidedWalk.js).
  const walk = useMemo(() => reviewWalk(model, index.byId), [model, index.byId]);
  const [walkAt, setWalkAt] = useState(null); // the stop the walk is at (null: not walking)
  useEffect(() => setWalkAt(null), [model?.sha, model?.compare?.mergeBase]);
  /** Fly to show all of `ids` together (a workflow's changed steps). */
  const fitIds = useCallback((ids) => {
    const at = ids.map((id) => positionOf(id) ?? (id.includes('#') ? positionOf(id.slice(0, id.indexOf('#'))) : null)).filter(Boolean);
    if (!at.length) return;
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of at) {
      const r = Math.max(p.r ?? 4, 40);
      b.minX = Math.min(b.minX, p.x - r);
      b.minY = Math.min(b.minY, p.y - r);
      b.maxX = Math.max(b.maxX, p.x + r);
      b.maxY = Math.max(b.maxY, p.y + r);
    }
    flyTo(fitView(b, areaFor(false), SYMBOL_K * 0.9));
  }, [positionOf, areaFor, flyTo]);
  /** Go to stop `i` of the walk: follow its workflow, or fly to its part, file, class or function and open its panel. */
  const goToStop = useCallback((i) => {
    const stop = walk.stops[i];
    if (!stop) return;
    setWalkAt(i);
    setFocusView(null);
    setOverview(false);
    if (stop.workflow) {
      setSelected(null);
      if (workflows.some((w) => w.id === stop.workflow)) setTour({ id: stop.workflow, step: null });
      fitIds(stop.ids);
      return;
    }
    setTour(null);
    const id = stop.id;
    if (index.byId.has(id)) {
      focus(id);
    } else if (id.includes('#')) {
      // Big projects: its file's classes and functions weren't sent yet. Go to the file while they load.
      const file = id.slice(0, id.indexOf('#'));
      pending.current = { id, inFocus: false };
      loadSymbols([file]);
      if (index.byId.has(file)) focus(file, { select: false });
    }
  }, [walk, workflows, index, focus, fitIds, loadSymbols]);
  const walkStep = useCallback((d) => {
    const count = walk.stops.length;
    if (!count) return;
    goToStop(walkAt == null ? 0 : Math.min(count - 1, Math.max(0, walkAt + d)));
  }, [walk, walkAt, goToStop]);
  const endWalk = () => {
    setWalkAt(null);
    setTour(null);
  };

  // ---- keyboard -----------------------------------------------------------------------------------------------
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e) => {
      if (document.querySelector('.backdrop:not(.minimised)')) return; // a dialog is open
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
      if (e.key === '/' && !typing) {
        e.preventDefault();
        setSearchShown(true);
        searchRef.current?.focus();
      } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !typing && walkAt != null) {
        e.preventDefault();
        walkStep(e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.key === 'Escape' && !typing) {
        if (overview) setOverview(false);
        else if (focusView) setFocusView(null);
        else if (selected) setSelected(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, selected, focusView, overview, walkAt, walkStep]);

  // ---- search -------------------------------------------------------------------------------------------------
  const results = useMemo(() => (query.trim() ? searchNodes(index.nodes, query, 8) : []), [index, query]);
  useEffect(() => setPick(0), [query]);
  const choose = (n) => {
    if (!n) return;
    setSearchOpen(false);
    searchRef.current?.blur();
    if (overview) {
      openInSpace(n.id); // from the overview, a search result is shown in the space
      return;
    }
    pickNode(n.id);
  };

  // ---- what is on screen --------------------------------------------------------------------------------------
  const k = view?.k ?? 1;
  useEffect(() => setInfo((s) => infoZoom(s, k, INFO_FOLD_K)), [k]);
  const sx = (x) => x * k + (view?.x ?? 0);
  const sy = (y) => y * k + (view?.y ?? 0);
  const onScreen = (x, y, r, m = 40) => {
    const X = sx(x);
    const Y = sy(y);
    const R = r * k;
    return X + R > -m && X - R < size.width + m && Y + R > -m && Y - R < size.height + m;
  };

  // Files on screen (and, when zoomed in, their classes and functions).
  const visibleFiles = useMemo(() => {
    if (!layout || !view || k < FILE_K * 0.7) return [];
    const out = [];
    for (const [id, f] of layout.files) if (onScreen(f.x, f.y, f.r)) out.push(id);
    return out;
  }, [layout, view, size]); // eslint-disable-line react-hooks/exhaustive-deps

  // Big projects: ask for the classes and functions of the files in view that weren't sent yet.
  useEffect(() => {
    if (!model?.omitted?.symbols || k < SYMBOL_K) return undefined;
    const t = setTimeout(() => {
      const missing = visibleFiles.filter((id) => (index.byId.get(id)?.symbolCount ?? 0) > 0 && !index.symbolsOf.has(id));
      loadSymbols(missing);
    }, 250);
    return () => clearTimeout(t);
  }, [visibleFiles, k, model, index, loadSymbols]);

  const focusId = hover ?? selected;
  const focusNode = focusId ? index.byId.get(focusId) : null;
  // What lights up: a file or a part of the project its own lines; a class or function its own (calls), or its
  // file's where calls aren't worked out (languages other than JavaScript/TypeScript and Python).
  const focusLinks = focusNode ? linksOf(focusNode, index.byId, index.symbolLinks) : null;
  const litId = focusLinks?.viaFile ? focusLinks.viaFile.id : focusNode ? focusId : null;
  const litNode = litId ? index.byId.get(litId) : null;
  const litSymbol = !!litNode && isSymbolKind(litNode.kind);
  const lit = useMemo(() => {
    if (!litNode) return null;
    const { uses, usedBy } = linksOf(litNode, index.byId, index.symbolLinks);
    return new Set([litNode.id, ...uses, ...usedBy]);
  }, [litNode, index]);
  // A class or function lit up: the files its connections are in stay bright.
  const litFiles = useMemo(() => (litSymbol && lit ? new Set([...lit].map((id) => id.split('#')[0])) : null), [litSymbol, lit]);
  // "No lines to tests": the test files whose lines to what is lit are left out, for the note on it ("tested by 2 files").
  const testedBy = useMemo(() => {
    if (!litNode) return null;
    return testedByNote(hiddenTestFiles(lineFilter, litNode.id, linksOf(litNode, index.byId, index.symbolLinks), index.byId).length);
  }, [litNode, lineFilter, index]);
  /** Which way a lit line goes: ' uses' (from what is lit), ' usedby' (into it), or ''. */
  const direction = (from, to) => (from === litId ? ' uses' : to === litId ? ' usedby' : '');

  const g = layout;
  const groupNodes = index.nodes.filter((n) => n.kind === 'subsystem');
  const testParts = lineFilter === 'no-tests' ? testPartIds(index.nodes) : null; // zoomed out, the line to a tests-only group goes too
  const fileAlpha = smooth(FILE_K * 0.7, FILE_K * 1.5, k);
  const symbolAlpha = smooth(SYMBOL_K * 0.85, SYMBOL_K * 1.3, k);
  const groupEdgeAlpha = 1 - smooth(GROUP_EDGE_K * 0.6, GROUP_EDGE_K, k);
  const fileEdgeAlpha = smooth(FILE_EDGE_K * 0.7, FILE_EDGE_K * 1.4, k);
  const tooMany = visibleFiles.length > MAX_FILE_DOTS;

  const comparing = !!model?.compare;
  const edges = [];
  if (g && view) {
    if (groupEdgeAlpha > 0) {
      for (const n of groupNodes) {
        const a = g.groups.get(n.id);
        for (const to of n.uses) {
          const b = g.groups.get(to);
          if (!a || !b) continue;
          const on = !!lit && lit.has(n.id) && lit.has(to) && (litId === n.id || litId === to);
          if (!keepLine(lineFilter, n.id, to, { on, focus: litId, byId: index.byId, testParts })) continue;
          const quiet = comparing && !(index.touched.has(n.id) && index.touched.has(to)); // comparing: lines not between changed parts fade
          edges.push({ key: `${n.id}>${to}`, d: curve(sx(a.x), sy(a.y), sx(b.x), sy(b.y)), on, dir: on ? direction(n.id, to) : '', alpha: groupEdgeAlpha * (quiet ? 0.25 : 1), group: true });
        }
      }
    }
    if (fileEdgeAlpha > 0 && !tooMany) {
      const seen = new Set();
      const addEdge = (from, to) => {
        const key = `${from}>${to}`;
        if (seen.has(key) || edges.length > MAX_EDGES) return;
        seen.add(key);
        const a = g.files.get(from);
        const b = g.files.get(to);
        if (!a || !b) return;
        const on = litId === from || litId === to;
        if (!keepLine(lineFilter, from, to, { on, focus: litId, byId: index.byId })) return;
        // Zoomed in on classes and functions, their lines take over from the files'.
        const quiet = comparing && !index.touched.has(from) && !index.touched.has(to);
        edges.push({ key, d: curve(sx(a.x), sy(a.y), sx(b.x), sy(b.y)), on, dir: on ? direction(from, to) : '', alpha: fileEdgeAlpha * (1 - 0.65 * symbolAlpha) * (quiet ? 0.3 : 1) });
      };
      // The lit file's lines first, so they are never the ones left out.
      if (litNode?.kind === 'file') {
        for (const to of litNode.uses) addEdge(litId, to);
        for (const from of litNode.usedBy) addEdge(from, litId);
      }
      for (const id of visibleFiles) {
        const n = index.byId.get(id);
        if (!n) continue;
        for (const to of n.uses) addEdge(id, to);
        for (const from of n.usedBy) addEdge(from, id);
      }
    }
  }

  const fileCore = Math.min(10, Math.max(2.4, 5 * k));
  const symbolsDrawn = [];
  if (g && view && symbolAlpha > 0 && !tooMany) {
    for (const id of visibleFiles) {
      const at = symbolsAt(id);
      for (const [sid, p] of at) {
        const n = index.byId.get(sid);
        if (!n || !onScreen(p.x, p.y, 2, 120)) continue;
        const parent = n.parent && at.get(n.parent);
        symbolsDrawn.push({ n, p, parent });
      }
    }
  }
  const symbolRoom = SYMBOL_STEP * k;

  // Lines between classes and functions (what calls or creates what): between the ones drawn, and always the lit one's.
  const symbolEdges = [];
  if (g && view && !tooMany && fileAlpha > 0 && (symbolsDrawn.length || litSymbol)) {
    const drawnAt = new Map(symbolsDrawn.map(({ n, p }) => [n.id, p]));
    const seen = new Set();
    const add = (from, to) => {
      const key = `${from}>${to}`;
      if (seen.has(key) || symbolEdges.length >= MAX_SYMBOL_EDGES) return;
      seen.add(key);
      const a = drawnAt.get(from) ?? positionOf(from);
      const b = drawnAt.get(to) ?? positionOf(to);
      if (!a || !b) return;
      const on = from === litId || to === litId;
      if (!keepLine(lineFilter, from, to, { on, focus: litId, byId: index.byId })) return;
      symbolEdges.push({ key, d: curve(sx(a.x), sy(a.y), sx(b.x), sy(b.y)), on, dir: on ? direction(from, to) : '' });
    };
    if (litSymbol) {
      for (const to of litNode.uses) add(litId, to);
      for (const from of litNode.usedBy) add(from, litId);
    }
    if (symbolAlpha > 0) {
      for (const { n } of symbolsDrawn) {
        for (const to of n.uses) add(n.id, to);
        for (const from of n.usedBy) add(from, n.id);
      }
    }
  }

  // Where the "tested by 2 files" note goes: under what is pointed at or picked, if it is drawn (a class or function
  // too small to draw: under its file).
  let testedByAt = null;
  if (testedBy && g && view && !tooMany && fileAlpha > 0 && focusNode) {
    const drawn = isSymbolKind(focusNode.kind) && symbolsDrawn.find((d) => d.n.id === focusId);
    const f = focusNode.kind === 'file' ? g.files.get(focusId) : !drawn && focusNode.path ? g.files.get(focusNode.path) : null;
    if (drawn) testedByAt = { x: sx(drawn.p.x) + 10, y: sy(drawn.p.y) + 18, anchor: 'start' };
    else if (f) testedByAt = { x: sx(f.x), y: sy(f.y) + fileCore + (symbolAlpha > 0.5 ? 16 : 28), anchor: 'middle' };
  }

  // The workflow being followed: its route from step to step, and a numbered badge on each step.
  const route = [];
  const routeBadges = [];
  if (tourWorkflow && g && view) {
    for (const seg of routeSegments(tourSteps, positionOf)) {
      const ax = sx(seg.a.x);
      const ay = sy(seg.a.y);
      const bx = sx(seg.b.x);
      const by = sy(seg.b.y);
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 24) continue; // too close together to draw a line between
      const cut = 12 / len; // stop short of the badges, so the arrowhead shows
      route.push({
        key: `${seg.from.number}>${seg.to.number}`,
        d: curve(ax + (bx - ax) * cut, ay + (by - ay) * cut, bx - (bx - ax) * cut, by - (by - ay) * cut),
        gap: seg.gap,
        on: tour.step != null && (seg.to.number - 1 === tour.step || seg.from.number - 1 === tour.step),
      });
    }
    for (let i = 0; i < tourSteps.length; i++) {
      const s = tourSteps[i];
      if (s.state !== 'found') continue;
      const p = positionOf(s.id);
      if (!p) continue;
      routeBadges.push({ i, s, X: sx(p.x), Y: sy(p.y) });
    }
  }

  const selectedNode = selected ? index.byId.get(selected) : null;
  const counts = model?.counts;
  // Comparing: the class names that colour a node by what happened to it ('' when not comparing).
  const changeClass = (n) => {
    if (!comparing) return '';
    const parts = [n.change ? `ch-${n.change} cs-t-${n.change}` : index.touched.has(n.id) ? 'ch-inside' : n.affected ? 'ch-affected' : 'ch-same'];
    if (n.descriptionChanged) parts.push('ch-desc');
    if (n.affected) parts.push('affected');
    return ` ${parts.join(' ')}`;
  };
  const changeTitle = (n) => {
    if (!comparing) return '';
    const what = [n.change && CHANGE_TEXT[n.change], n.descriptionChanged && 'description changed', n.affected && 'may be affected: it uses code that changed'].filter(Boolean).join(', ');
    const look = walk.marks.get(n.id);
    return `${what ? `\n${what[0].toUpperCase()}${what.slice(1)}` : ''}${look ? `\n! Worth a close look: ${look}` : ''}`;
  };

  // The bar's controls that a phone puts in "More" (on a computer they stay in the bar).
  const viewSwitch = (
    <span className="cs-view-switch" role="group" aria-label="What to show">
      <button className={overview ? '' : 'on'} aria-pressed={!overview} onClick={() => setOverview(false)}
              title="Fly through the whole code: parts, files, classes and functions">Space</button>
      <button className={overview ? 'on' : ''} aria-pressed={overview} disabled={!model}
              onClick={() => { setOverview(true); setSelected(null); setFocusView(null); }}
              title="How this project is put together: its parts, and which use which">Overview</button>
    </span>
  );
  const linesEl = !overview && !focusView && (
    <select className="cs-lines" value={lineFilter} onChange={(e) => setLineFilter(e.target.value)}
            title={LINE_FILTERS.find((f) => f.id === lineFilter)?.title}>
      {LINE_FILTERS.map((f) => <option key={f.id} value={f.id} title={f.title}>{f.label}</option>)}
    </select>
  );
  const compareEl = canCompare && onCompare && (
    <label className="cs-compare" title={pr ? 'Colour what this PR adds, changes and takes out, compared with the branch it is meant for'
      : 'Colour what this branch adds, changes and takes out, compared with where it started'}>
      <input type="checkbox" checked={compare} onChange={(e) => onCompare(e.target.checked)} />
      Show what changed
    </label>
  );

  return (
    <div className={`codespace${comparing ? ' comparing' : ''}`} aria-hidden={!active}>
      <div className="stage" ref={stageRef} onPointerDown={phone && boxesOpen ? () => setBoxesOpen(false) : undefined}>
        {overview && model && (
          <CodeOverview nodes={index.nodes} calls={index.symbolLinks && !model.omitted?.symbols} area={overviewArea(areaFor(false), { phone })}
                        colourOf={colourOf} comparing={comparing} onOpen={openInSpace} />
        )}
        {!overview && focusView && model && (
          <CodeFocus centreId={focusView.id} depth={focusView.depth} index={index} area={focusArea(areaFor(!!selectedNode), phone)}
                     colourOf={(n) => colourOf(n.kind === 'subsystem' ? n.id : n.kind === 'file' ? n.parent : index.byId.get(n.path)?.parent)}
                     changeClass={changeClass} changeTitle={changeTitle} kindIcon={KIND_ICON}
                     onCentre={showConnections} onOpen={openInSpace} />
        )}
        {!focusView && <Starfield view={view ?? { x: 0, y: 0 }} />}
        {!focusView && !overview && <svg className="graph cs-graph" onWheel={onWheel} onPointerDown={onPointerDown} onPointerDownCapture={onTouchDown}
             onDoubleClick={(e) => {
               const id = e.target.closest('[data-pick]')?.dataset.pick ?? e.target.closest('[data-group]')?.dataset.group;
               if (id) focus(id);
             }}>
          <defs>
            {[...Array.from({ length: PALETTE }, (_, i) => i), 'same'].map((i) => (
              <radialGradient key={i} id={`cs-halo-${i}`} className={typeof i === 'number' ? `cs-c${i}` : `cs-t-${i}`}>
                <stop offset="0" className="cs-halo-in" />
                <stop offset="0.55" className="cs-halo-mid" />
                <stop offset="1" className="cs-halo-out" />
              </radialGradient>
            ))}
            {[...Array.from({ length: PALETTE }, (_, i) => i), 'new', 'changed', 'removed', 'same'].map((i) => (
              <radialGradient key={`f${i}`} id={`cs-glow-${i}`} className={typeof i === 'number' ? `cs-c${i}` : `cs-t-${i}`}>
                <stop offset="0" className="cs-glow-in" />
                <stop offset="1" className="cs-halo-out" />
              </radialGradient>
            ))}
            <marker id="cs-route-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" className="cs-route-arrowhead" />
            </marker>
          </defs>

          {/* parts of the project: soft clouds */}
          {g && view && groupNodes.map((n) => {
            const p = g.groups.get(n.id);
            if (!p || !onScreen(p.x, p.y, p.r)) return null;
            const c = colourOf(n.id);
            const R = p.r * k;
            const files = index.filesOf.get(n.id)?.length ?? 0;
            const far = k < FILE_K;
            const ty = far ? (R > 40 ? sy(p.y) : sy(p.y) - R - 8) : Math.min(sy(p.y) + R - 14, Math.max(sy(p.y) - R + 26, TOPBAR + 34));
            return (
              <g key={n.id} className={`cs-group cs-c${c}${selected === n.id ? ' on' : ''}${lit && !lit.has(n.id) && focusNode?.kind === 'subsystem' ? ' dim' : ''}${comparing && !index.touched.has(n.id) ? ' ch-same' : ''}`} data-group={n.id}
                 onPointerEnter={() => setHover(n.id)} onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}>
                <circle cx={sx(p.x)} cy={sy(p.y)} r={R} fill={`url(#cs-halo-${comparing && !index.touched.has(n.id) ? 'same' : c})`} className="cs-cloud" />
                <circle cx={sx(p.x)} cy={sy(p.y)} r={R} className="cs-rim" />
                {R > 6 && (
                  <text x={sx(p.x)} y={ty} className={`cs-group-name${far ? ' far' : ''}`}>{clip(n.name, Math.max(20, Math.floor(R / 5)))}</text>
                )}
                {far && R > 40 && (
                  <text x={sx(p.x)} y={ty + 18} className="cs-group-count">{plural(files, 'file', 'files')}</text>
                )}
                {comparing && walk.groups.get(n.id) > 0 && R > 6 && (
                  <g className="cs-look" transform={`translate(${sx(p.x)},${ty + (far && R > 40 ? 38 : 20)})`}>
                    <rect x={walk.groups.get(n.id) > 9 ? -17 : -14} y={-9} width={walk.groups.get(n.id) > 9 ? 34 : 28} height={18} rx={9} />
                    <text y={4}>{`! ${walk.groups.get(n.id)}`}</text>
                  </g>
                )}
                <title>{`${n.name}${n.description ? `\n${n.description}` : ''}\n${plural(files, 'file', 'files')} · click to look inside${comparing && walk.groups.get(n.id) ? `\n! ${plural(walk.groups.get(n.id), 'spot', 'spots')} in here worth a close look` : ''}`}</title>
              </g>
            );
          })}

          {/* lines: what uses what */}
          <g className={`cs-edges${lit ? ' has-lit' : ''}`}>
            {edges.map((e) => (
              <path key={e.key} d={e.d} className={`cs-edge${e.group ? ' group' : ''}${e.on ? ` on${e.dir}` : ''}`} style={{ opacity: e.on ? 1 : e.alpha }} />
            ))}
          </g>

          {/* files */}
          {g && view && fileAlpha > 0 && !tooMany && (
            <g style={{ opacity: fileAlpha }}>
              {visibleFiles.map((id) => {
                const n = index.byId.get(id);
                const f = g.files.get(id);
                if (!n || !f) return null;
                const c = colourOf(n.parent);
                const X = sx(f.x);
                const Y = sy(f.y);
                const room = 2 * f.r * k;
                const isOn = selected === id;
                const showName = room > 64 || isOn || hover === id || visibleFiles.length <= FEW_FILES;
                const big = symbolAlpha > 0.5;
                const dim = lit && !(litFiles ? litFiles.has(id) : lit.has(id)) && !(focusNode && focusNode.path === id);
                return (
                  <g key={id} className={`cs-file cs-c${c} ${n.status ?? ''}${isOn ? ' on' : ''}${dim ? ' dim' : ''}${changeClass(n)}`} data-pick={id}
                     onClick={() => setSelected(id)}
                     onPointerEnter={() => setHover(id)} onPointerLeave={() => setHover((h) => (h === id ? null : h))}>
                    <circle cx={X} cy={Y} r={fileCore * (comparing && n.change ? 4.2 : 3.2)} fill={`url(#cs-glow-${comparing ? n.change ?? 'same' : c})`} className="cs-glow" />
                    <circle cx={X} cy={Y} r={fileCore} className="cs-core" />
                    {isOn && <circle cx={X} cy={Y} r={fileCore + 5} className="cs-ring" />}
                    {!comparing && n.status === 'stale' && <circle cx={X} cy={Y} r={fileCore + 3} className="cs-stale-ring" />}
                    {comparing && n.affected && <circle cx={X} cy={Y} r={fileCore + 7} className="cs-affected-ring" />}
                    {comparing && n.descriptionChanged && <text x={X + fileCore + 2} y={Y - fileCore - 1} className="cs-desc-mark">✎</text>}
                    {comparing && walk.marks.has(id) && <LookBadge x={X - fileCore - 6} y={Y - fileCore - 6} />}
                    {showName && (
                      <text x={X} y={big ? Y - fileCore - 8 : Y + fileCore + 14} className={`cs-file-name${big ? ' big' : ''}`}>
                        {clip(n.name, Math.max(visibleFiles.length <= FEW_FILES ? 24 : 10, Math.floor(room / 7)))}
                      </text>
                    )}
                    <title>{`${n.path}${n.description ? `\n${n.description}` : ''}${n.symbolCount ? `\n${plural(n.symbolCount, 'class or function', 'classes and functions')}` : ''}${changeTitle(n)}`}</title>
                  </g>
                );
              })}
            </g>
          )}

          {/* lines between classes and functions: what calls or creates what */}
          {symbolEdges.length > 0 && (
            <g className={`cs-edges${litSymbol ? ' has-lit' : ''}`}>
              {symbolEdges.map((e) => (
                <path key={e.key} d={e.d} className={`cs-edge symbol${e.on ? ` on${e.dir}` : ''}`} style={{ opacity: e.on ? 1 : symbolAlpha }} />
              ))}
            </g>
          )}

          {/* classes and functions */}
          {symbolsDrawn.length > 0 && (
            <g style={{ opacity: symbolAlpha }}>
              {symbolsDrawn.map(({ n, p, parent }) => parent && (
                <line key={`l${n.id}`} x1={sx(parent.x)} y1={sy(parent.y)} x2={sx(p.x)} y2={sy(p.y)} className={`cs-member-line${comparing && n.change === 'removed' ? ' ghost' : ''}`} />
              ))}
              {symbolsDrawn.map(({ n, p }) => {
                const X = sx(p.x);
                const Y = sy(p.y);
                const isOn = selected === n.id;
                const size = Math.min(7, Math.max(2, (n.kind === 'method' ? 2.2 : 3) * Math.sqrt(k)));
                const showName = isOn || hover === n.id || symbolRoom > 58 || (n.kind === 'class' && symbolRoom > 30) || symbolsDrawn.length <= FEW_FILES;
                const c = colourOf(index.byId.get(n.path)?.parent);
                const dim = litSymbol && !lit.has(n.id);
                return (
                  <g key={n.id} className={`cs-symbol ${n.kind} cs-c${c} ${n.status ?? ''}${isOn ? ' on' : ''}${dim ? ' dim' : ''}${changeClass(n)}`} data-pick={n.id}
                     onClick={() => setSelected(n.id)}
                     onPointerEnter={() => setHover(n.id)} onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}>
                    <circle cx={X} cy={Y} r={Math.max(size * 2.2, 7)} className="cs-hit" />
                    {n.kind === 'class'
                      ? <rect x={X - size} y={Y - size} width={size * 2} height={size * 2} transform={`rotate(45 ${X} ${Y})`} className="cs-dot" />
                      : <circle cx={X} cy={Y} r={size} className="cs-dot" />}
                    {isOn && <circle cx={X} cy={Y} r={size + 5} className="cs-ring" />}
                    {!comparing && n.status === 'stale' && <circle cx={X} cy={Y} r={size + 3} className="cs-stale-ring" />}
                    {comparing && n.change && <circle cx={X} cy={Y} r={size + 3.5} className="cs-change-ring" />}
                    {comparing && n.affected && <circle cx={X} cy={Y} r={size + 4} className="cs-affected-ring" />}
                    {comparing && n.descriptionChanged && <text x={X - size - 11} y={Y - size + 1} className="cs-desc-mark">✎</text>}
                    {comparing && walk.marks.has(n.id) && <LookBadge x={X} y={Y - size - 9} small />}
                    {showName && <text x={X + size + 5} y={Y + 4} className="cs-symbol-name">{clip(symbolLabel(n), 28)}</text>}
                    <title>{`${KIND_TEXT[n.kind]}: ${n.qualified ?? n.name}${n.description ? `\n${n.description}` : ''}${changeTitle(n)}`}</title>
                  </g>
                );
              })}
            </g>
          )}

          {/* "No lines to tests": how many test files test what is pointed at, now that their lines are left out */}
          {testedByAt && (
            <text x={testedByAt.x} y={testedByAt.y} textAnchor={testedByAt.anchor} className="cs-tested-note">{testedBy}</text>
          )}

          {/* the workflow being followed: its route, step by step */}
          {route.length > 0 && (
            <g className="cs-route">
              {route.map((r) => (
                <path key={r.key} d={r.d} markerEnd="url(#cs-route-arrow)" className={`cs-route-line${r.gap ? ' gap' : ''}${r.on ? ' on' : ''}`} />
              ))}
            </g>
          )}
          {routeBadges.length > 0 && (
            <g className="cs-route-badges">
              {routeBadges.map(({ i, s, X, Y }) => (
                <g key={`${i}:${s.id}`} className={`cs-route-badge${i === tour.step ? ' on' : ''}`} data-pick={s.id} onClick={() => goToStep(i)}>
                  <circle cx={X} cy={Y} r={i === tour.step ? 11 : 9} />
                  <text x={X} y={Y + 4}>{s.number}</text>
                  <title>{`Step ${s.number}: ${s.name}${s.text ? `\n${s.text}` : ''}`}</title>
                </g>
              ))}
            </g>
          )}
        </svg>}

        {view && model && !(comparing && walk.stops.length > 0 && !overview && !focusView) && (
          <div className="hint cs-hint">
            {/* Written for a mouse; tapWords says "tap" (and "pinch to zoom") on a touch screen. */}
            {tapWords(loading ? 'Loading…'
              : overview ? 'Each box is a part of the project. Point at a box or arrow to see what is behind it; click a box to fly into it. Scroll to zoom, drag to move around.'
              : focusView ? 'Click a box to put it in the middle. Double-click one to see it in the space.'
              : tourWorkflow ? 'Follow the workflow with “Next step”, or click a step to fly to it.'
              : tooMany ? 'Zoom in to see the files.'
              : k < FILE_K ? 'Each cloud is a part of the project (a folder or group of files). Click one to fly in, or scroll to zoom.'
              : k < SYMBOL_K ? (counts?.symbols > 0 ? 'Each dot is a file. Click one to read about it, or zoom in on it to see its classes and functions.' : 'Each dot is a file. Click one to read about it and see its code.')
              : symbolsDrawn.length > 0 ? 'Click a file, class or function to read about it and see its code.'
              : 'Each dot is a file. Click one to see what is inside it.')}
          </div>
        )}
      </div>

      <header className={`topbar cs-topbar${phone ? ' phone' : ''}${sideways ? ' sideways' : ''}${phone && sideways && searchShown ? ' searching' : ''}`} ref={headerRef}>
        <div className="cs-title">
          <button className="fit cs-back" onClick={onBack} title={pr || /review/i.test(backLabel) ? 'Back to the review' : 'Back to the branches'}>{backLabel}</button>
          <span className="cs-heading">Code Space</span>
          {!phone && viewSwitch}
          <label className="cs-branch-pick" title="Pick the branch whose code to show">
          <span className="cs-branch-label">{pr ? 'PR' : 'Branch'}</span>
          <select className="cs-branch" value={pr ? PR_OPTION : branch ?? ''} onChange={(e) => e.target.value !== PR_OPTION && onBranch(e.target.value)} aria-label="Branch whose code to show">
            {pr && <option value={PR_OPTION}>{`PR #${pr.number}${pr.title ? `: ${clip(pr.title, 40)}` : ''}`}</option>}
            {!pr && !branches.includes(branch) && branch && <option value={branch}>{branch}</option>}
            {branches.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
          </label>
          {!phone && compareEl}
          {loading && <span className="spinner" title={pr && !prRefs ? 'Downloading the PR' : 'Loading'} />}
        </div>
        {searchFolded ? (
          <button className="fit cs-search-button" onClick={() => setSearchShown(true)} title="Search names and descriptions" aria-label="Search">⌕</button>
        ) : (
          <div className="cs-search">
            <input ref={searchRef} value={query} placeholder={phone ? 'Search' : 'Search names and descriptions  ( / )'}
                   onChange={(e) => { setQuery(e.target.value); setSearchOpen(true); }}
                   onFocus={(e) => { e.target.select(); setSearchOpen(true); }}
                   onBlur={() => setTimeout(() => { setSearchOpen(false); setSearchShown(false); }, 150)}
                   onKeyDown={(e) => {
                     if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => Math.min(p + 1, results.length - 1)); }
                     else if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => Math.max(p - 1, 0)); }
                     else if (e.key === 'Enter') choose(results[pick]);
                     else if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur(); }
                   }} />
            {searchOpen && query.trim() && (
              <ul className="cs-results">
                {results.length === 0 && <li className="muted small">Nothing matches “{query.trim()}”.</li>}
                {results.map((n, i) => (
                  <li key={n.id} className={i === pick ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); choose(n); }} onMouseEnter={() => setPick(i)}>
                    <span className={`cs-kind-icon ${n.kind}`}>{KIND_ICON[n.kind]}</span>
                    <span className="cs-result-text">
                      <b>{n.kind === 'subsystem' || n.kind === 'file' ? n.name : n.qualified ?? n.name}</b>
                      {n.path && n.kind !== 'file' && <span className="muted small"> · {n.path}</span>}
                      {n.kind === 'file' && n.path !== n.name && <span className="muted small"> · {n.path}</span>}
                      {n.description && <span className="cs-result-desc">{clip(n.description, 110)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <button className="fit cs-show-all" onClick={fitAll} title="Zoom out so the whole project fits on screen">Show all</button>
        {!phone && linesEl}
        {phone && (
          <button className={`fit cs-boxes-button${boxesOpen ? ' on' : ''}`} aria-pressed={boxesOpen} onClick={() => setBoxesOpen((o) => !o)}
                  title="Show or hide the key to the colours and the summary of the project"
                  aria-label="Key and summary">ⓘ<span className="cs-boxes-label"> Key &amp; summary</span></button>
        )}
        {phone && (
          <span className="cs-more">
            <MoreMenu count={1}>
              <span className="tb-item">{viewSwitch}</span>
              {linesEl && <span className="tb-item">{linesEl}</span>}
              {compareEl && <span className="tb-item">{compareEl}</span>}
            </MoreMenu>
          </span>
        )}
        <div className="legend cs-legend">
          <span><span className="cs-kind-icon file">●</span> file</span>
          <span><span className="cs-kind-icon class">◆</span> class</span>
          <span><span className="cs-kind-icon function">●</span> function</span>
          <span title="A function that belongs to a class: drawn smaller, joined to its class"><span className="cs-kind-icon method">●</span> method</span>
          {comparing ? null : (
            <>
              <span title="Point at or pick something: the lines to what it uses take this colour"><i className="cs-key-edge uses" /> uses</span>
              <span title="Point at or pick something: the lines from what uses it take this colour"><i className="cs-key-edge usedby" /> used by</span>
              <span><i className="cs-key-stale" /> may be out of date</span>
            </>
          )}
        </div>
      </header>

      {comparing && !focusView && !overview && (
        <>
          <ChangeKey folded={phone} open={boxesOpen} />
          {walk.stops.length > 0 && (
            <WalkBar stops={walk.stops} at={walkAt} onStep={walkStep} onStart={() => goToStop(0)} onEnd={endWalk} />
          )}
        </>
      )}

      <div className={`cs-side${phone ? ' folded' : ''}${boxesOpen ? ' open' : ''}`}>
      {overview && model && <OverviewBox comparing={comparing} calls={index.symbolLinks && !model.omitted?.symbols}
                                         hasSystem={!!model.system?.subsystems?.length} onBack={() => setOverview(false)} />}
      {!overview && focusView && model && (
        <FocusBox node={index.byId.get(focusView.id)} depth={focusView.depth} index={index}
                  onDepth={(depth) => setFocusView((f) => f && { ...f, depth })}
                  onBack={() => openInSpace(focusView.id)} />
      )}
      {!overview && !focusView && tourWorkflow && (
        <WorkflowTour workflow={tourWorkflow} steps={tourSteps} current={tour.step} kindIcon={KIND_ICON} change={tourChange}
                      onStep={goToStep} onClose={() => setTour(null)} />
      )}
      {!overview && !focusView && !tourWorkflow && comparing && (
        <ChangesBox compare={model.compare} changed={index.changed} open={changesOpen} onToggle={() => setChangesOpen((o) => !o)}
                    onPick={(id) => focus(id)} isPr={!!pr} onReview={onReview}
                    workflows={workflowChanges} onWorkflow={startTour} />
      )}
      {!overview && !focusView && !tourWorkflow && (model || error) && infoFolded(info, !!error) && (
        <button className="cs-info-tab" onClick={() => setInfo((s) => infoOpen(s, true))}
                title={model && !model.hasFolder ? 'Not described yet: open this to see how descriptions get made' : 'Show the summary, the counts and what you can do from here'}>
          <span className="cs-info-tab-text">
            {infoTabText(counts, !!model?.hasFolder, !!onDescribing).map((p, i) => (
              <span key={i} className={p.stale ? 'cs-stale-text' : ''}>{i > 0 && ' · '}{p.text}</span>
            ))}
          </span>
          <span className="cs-info-tab-arrow" aria-hidden="true">▾</span>
        </button>
      )}
      {!overview && !focusView && !tourWorkflow && (model || error) && !infoFolded(info, !!error) && (
        <div className="cs-info">
          {info.zoomedIn && info.opened && (
            <button className="cs-info-close" onClick={() => setInfo((s) => infoOpen(s, false))}
                    title="Fold this box down to a small tab" aria-label="Fold this box down">▴</button>
          )}
          {error && <p className="error small">{error}</p>}
          {model?.system?.summary && <p className="cs-summary">{model.system.summary}</p>}
          {counts && (
            <p className="muted small">
              {plural(counts.files, 'file', 'files')} · {plural(counts.symbols, 'class or function', 'classes and functions')}
              {counts.described > 0 && <> · {plural(counts.fresh, 'description', 'descriptions')} up to date{counts.stale > 0 && <>, <span className="cs-stale-text">{counts.stale} may be out of date</span></>}</>}
            </p>
          )}
          {model && !model.hasFolder && (
            <>
              <p className="muted small">No descriptions written for this project yet: what you see comes from the code and its comments.</p>
              <p className="muted small">
                Claude writes them: {onDescribing ? 'press the button to have it do so now, or they' : 'they'} appear as it works on tasks (it adds short descriptions of the parts it changes).
              </p>
              {onDescribing && <button className="cs-describe" onClick={() => setDescribing(true)}>Describe this project…</button>}
            </>
          )}
          {model?.hasFolder && (
            <p className="small cs-info-actions">
              {onDescribing && undescribedGroups.length > 0 && (
                <button className="link" onClick={() => setDescribing(true)}
                        title={`Parts with files not described yet or descriptions that may be out of date: ${undescribedGroups.map((p) => `${groupLabel(p.group)} (${progressText(p)})`).join(', ')}`}>{describeMoreLabel(undescribedGroups)}</button>
              )}
            </p>
          )}
          {model?.leftovers?.length > 0 && (
            <p className="muted small" title={model.leftovers.map((l) => `${l.path}${l.symbol ? ` › ${l.symbol}` : ''}`).join('\n')}>
              {plural(model.leftovers.length, 'description is', 'descriptions are')} about code that is no longer there.
            </p>
          )}
          {model?.omitted?.symbols > 0 && (
            <p className="muted small">Big project: classes and functions load as you zoom in, so search finds only those loaded so far.</p>
          )}
          {model?.errors?.length > 0 && (
            <p className="error small" title={model.errors.map((e) => `${e.path}: ${e.error}`).join('\n')}>
              {plural(model.errors.length, 'description file could', 'description files could')} not be read and {model.errors.length === 1 ? 'was' : 'were'} skipped.
            </p>
          )}
        </div>
      )}

      {!overview && !focusView && !tourWorkflow && workflows.length > 0 && <WorkflowPicker workflows={workflows} onPick={startTour} changes={workflowChanges ? changeOf : null} />}

      </div>

      {describing && model && (
        <DescribeDialog
          groups={index.groups}
          filesOf={index.filesOf}
          existing={model.hasFolder}
          preselect={model.hasFolder ? undescribedGroups.map((p) => p.group.id) : null}
          onCancel={() => setDescribing(false)}
          onStarted={(job) => {
            setDescribing(false);
            onDescribing(job);
          }}
        />
      )}

      {selectedNode && !overview && (
        <NodePanel
          key={selectedNode.id}
          node={selectedNode}
          index={index}
          sha={model?.sha}
          compare={model?.compare ?? null}
          onPick={pickNode}
          onZoom={() => openInSpace(selectedNode.id)}
          onConnections={focusView?.id === selectedNode.id ? null : () => showConnections(selectedNode.id)}
          onNeedSymbols={(p) => loadSymbols([p])}
          onClose={() => setSelected(null)}
          onNewTask={onNewTask ? () => onNewTask(focusOf(selectedNode)) : null}
          look={comparing ? walk.marks.get(selectedNode.id) ?? null : null}
          lineFilter={lineFilter}
        />
      )}
    </div>
  );
}

// ---- the focus view's box: what is shown, one or two steps, back to the space -----------------------------------

/** The box beside the focus view: what it shows, one or two steps out, and the way back to the whole space. */
function FocusBox({ node, depth, index, onDepth, onBack }) {
  if (!node) return null;
  const isSymbol = isSymbolKind(node.kind);
  const file = isSymbol ? index.byId.get(node.path) : null;
  const viaFile = !!linksOf(node, index.byId, index.symbolLinks).viaFile;
  return (
    <div className="cs-focus-box">
      <p className="small">
        <b>Connections of {isSymbol ? symbolLabel(node) : node.name}</b>: what uses it on the left, what it uses on the right.
      </p>
      {isSymbol && viaFile && (
        <p className="muted small">
          Code Space can’t tell which classes and functions call each other in this language, so this shows the connections of the file it is in
          {file ? <> (<b>{file.name}</b>)</> : ''}.
        </p>
      )}
      <div className="cs-focus-controls">
        <span className="cs-focus-steps" role="group" aria-label="How far out to show">
          <button className={depth === 1 ? 'on' : ''} onClick={() => onDepth(1)} title="Only what it uses directly and what uses it directly">One step</button>
          <button className={depth === 2 ? 'on' : ''} onClick={() => onDepth(2)} title="Also what those use, and what uses those">Two steps</button>
        </span>
        <button onClick={onBack} title="Back to the whole space, flying to this">← Back to the space</button>
      </div>
    </div>
  );
}

// ---- the overview's box: how to read it, and the way back to the space -------------------------------------------

/** The box beside the overview: how to read the picture, and the way back to the space. */
function OverviewBox({ comparing, calls, hasSystem, onBack }) {
  return (
    <div className="cs-focus-box">
      <p className="small">
        <b>How this project is put together.</b> Each box is a part of the project{hasSystem ? '' : ' (here, a folder)'}. Parts that use
        others sit higher up; the parts they rely on sit lower down.
      </p>
      <p className="muted small">
        The thicker an arrow, the more links between the two parts ({calls ? 'files using files, and classes and functions calling each other' : 'files using files'}).
        A dashed arrow points up: those parts use each other in a loop.
        {comparing && <> Parts marked <span className="cs-ov-changed">changed</span> have changes in what is being compared.</>}
      </p>
      <p className="muted small">
        Scroll or pinch to zoom, drag to move around. Double-click or double-tap an empty spot (or press “Fit”) to see it
        all fitted to the screen again.
      </p>
      <div className="cs-focus-controls">
        <button onClick={onBack} title="Back to the whole space">← Back to the space</button>
      </div>
    </div>
  );
}

// ---- comparing: the summary of what changed ------------------------------------------------------------------

/** The "!" on a spot worth a close look (the review's "Where to look closely"). */
function LookBadge({ x, y, small = false }) {
  const r = small ? 6 : 7;
  return (
    <g className="cs-look" transform={`translate(${x},${y})`}>
      <circle r={r} />
      <text y={small ? 3.5 : 4}>!</text>
    </g>
  );
}

/** The small key in the corner when comparing: what each colour and mark means (and nothing else is coloured). */
function ChangeKey({ folded, open }) {
  return (
    <div className={`cs-change-key${folded ? ' folded' : ''}${open ? ' open' : ''}`} aria-label="What the colours mean">
      <span><i className="cs-key-change new" /> new</span>
      <span><i className="cs-key-change changed" /> changed</span>
      <span><i className="cs-key-change removed" /> taken out</span>
      <span title="Not changed, but it uses something that was, so it may now behave differently"><i className="cs-key-affected" /> may be affected</span>
      <span title="Worth a close look: a description that may be out of date, or code that may be affected"><i className="cs-look-key">!</i> look closely</span>
      <span title="Not changed: shown faded, for context"><i className="cs-key-change same" /> not changed</span>
    </div>
  );
}

/**
 * The guided walk's bar at the bottom: "Step 2 of 4: …" with Previous and Next, which fly from one important changed
 * spot to the next (stops from guidedWalk.js). Before the walk starts it offers to start it.
 */
function WalkBar({ stops, at, onStep, onStart, onEnd }) {
  if (at == null) {
    return (
      <div className="cs-walk idle">
        <span className="cs-walk-caption">Walk through this change in {plural(stops.length, 'stop', 'stops')}, from the big picture to the spots worth a close look.</span>
        <button className="cs-walk-next" onClick={onStart}>Start the walk →</button>
      </div>
    );
  }
  const stop = stops[at];
  return (
    <div className={`cs-walk${stop.attention ? ' look' : ''}`} role="group" aria-label="Guided walk through the change">
      <button onClick={() => onStep(-1)} disabled={at === 0} title="The stop before (← key)">← Previous</button>
      <span className="cs-walk-caption" title={walkCaption(stop, at, stops.length)}>
        {stop.attention && <span className="cs-look-key" aria-hidden="true">!</span>}
        {walkCaption(stop, at, stops.length)}
      </span>
      {at < stops.length - 1
        ? <button className="cs-walk-next" onClick={() => onStep(1)} title="The next stop (→ key)">Next →</button>
        : <button className="cs-walk-next" onClick={onEnd} title="End the walk">Done</button>}
      <button className="cs-walk-close" onClick={onEnd} title="End the walk" aria-label="End the walk">×</button>
    </div>
  );
}

/** "2 new, 1 changed" from { new, changed, removed } (only what isn't zero), or null when nothing changed. */
function changeSummary(c) {
  const parts = ['new', 'changed', 'removed'].filter((k) => c?.[k] > 0)
    .map((k) => <span key={k} className={`cs-change-text ${k}`}>{c[k].toLocaleString()} {k === 'removed' ? 'taken out' : k}</span>);
  return parts.length ? parts.reduce((acc, p, i) => (i ? [...acc, ', ', p] : [p]), []) : null;
}

/** What a branch or PR changes, compared with its base, with a list of the files to fly to. */
function ChangesBox({ compare, changed, open, onToggle, onPick, isPr, onReview, workflows = null, onWorkflow }) {
  const affected = compare.affected;
  const touched = (workflows ?? []).filter((w) => w.status !== 'same');
  const files = changeSummary(compare.files);
  const symbols = changeSummary(compare.symbols);
  return (
    <div className="cs-changes">
      <p className="small">
        <b>{isPr ? 'What this PR changes' : 'What this branch changes'}</b> compared with <b>{compare.base}</b>
      </p>
      {!changed.length && <p className="muted small">No changes to the code{isPr ? '' : ' yet'}.</p>}
      {files && <p className="small">Files: {files}</p>}
      {symbols && <p className="small">Classes and functions: {symbols}</p>}
      {compare.descriptions > 0 && (
        <p className="small"><span className="cs-desc-key">✎</span> {plural(compare.descriptions, 'description', 'descriptions')} written or reworded</p>
      )}
      {(affected?.files > 0 || affected?.symbols > 0) && (
        <p className="small" title="Not changed, but they use something that was, so they may now behave differently">
          <i className="cs-key-affected" /> May be affected:{' '}
          {[affected.files > 0 && plural(affected.files, 'file', 'files'), affected.symbols > 0 && plural(affected.symbols, 'class or function', 'classes and functions')].filter(Boolean).join(', ')}
        </p>
      )}
      {touched.length > 0 && (
        <div className="small cs-changes-workflows">
          Workflows it touches:{' '}
          {touched.map((w, i) => (
            <span key={w.id}>
              {i > 0 && ', '}
              <button className={`link small cs-change-text ${w.status === 'new' ? 'new' : w.status === 'removed' ? 'removed' : 'changed'}`}
                      onClick={() => onWorkflow(w.id)} title={`This change ${w.words.join('; ')}. Click to follow it step by step.`}>
                {w.name}
              </button>
            </span>
          ))}
        </div>
      )}
      {onReview && (
        <button className="small cs-review-button" onClick={onReview}
                title="Go through the change step by step: what was asked, the parts it touches, where to look closely and the changed lines">
          Review step by step
        </button>
      )}
      {changed.length > 0 && (
        <button className="link small" onClick={onToggle}>{open ? 'Hide the list' : `List the files (${changed.length})`}</button>
      )}
      {open && (
        <ul className="cs-links cs-changes-list">
          {changed.slice(0, 300).map((n) => (
            <li key={n.id}>
              <button className="cs-node-link" onClick={() => onPick(n.id)} title={n.change ? CHANGE_TEXT[n.change] : 'Changes inside'}>
                <i className={`cs-key-change ${n.change ?? 'inside'}`} /> {n.path}
                {n.descriptionChanged && <span className="cs-desc-key"> ✎</span>}
              </button>
            </li>
          ))}
          {changed.length > 300 && <li className="muted small">and {changed.length - 300} more</li>}
        </ul>
      )}
    </div>
  );
}

// ---- the panel about one node -------------------------------------------------------------------------------

function NodeLink({ id, index, onPick }) {
  const n = index.byId.get(id);
  if (!n && id.includes('#')) {
    // A class or function whose file's classes and functions aren't loaded yet (big projects).
    const file = id.slice(0, id.indexOf('#'));
    return (
      <button className="cs-node-link" onClick={() => onPick(id)} title={file}>
        <span className="cs-kind-icon function">{KIND_ICON.function}</span>
        {id.slice(id.indexOf('#') + 1)}<span className="muted small"> {file}</span>
      </button>
    );
  }
  if (!n) return null;
  return (
    <button className="cs-node-link" onClick={() => onPick(id)} title={n.description ?? n.path ?? n.name}>
      <span className={`cs-kind-icon ${n.kind}`}>{KIND_ICON[n.kind]}</span>
      {n.kind === 'class' || n.kind === 'function' || n.kind === 'method' ? symbolLabel(n) : n.name}
      {n.kind === 'file' && n.path !== n.name && <span className="muted small"> {n.path.slice(0, n.path.length - n.name.length)}</span>}
    </button>
  );
}

function LinkList({ ids, index, onPick, max = 30 }) {
  const sorted = [...ids].sort((a, b) => String(index.byId.get(a)?.name ?? a).localeCompare(String(index.byId.get(b)?.name ?? b)));
  return (
    <ul className="cs-links">
      {sorted.slice(0, max).map((id) => <li key={id}><NodeLink id={id} index={index} onPick={onPick} /></li>)}
      {sorted.length > max && <li className="muted small">and {sorted.length - max} more</li>}
    </ul>
  );
}

/** Comparing: the lines of a class, function or file that changed (taken out in red, put in in green). */
function Changes({ from, to, node, oldPath }) {
  const isFile = node.kind === 'file';
  const [show, setShow] = useState(!isFile);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!show) return undefined;
    let stale = false;
    const q = new URLSearchParams({ from, to, path: node.path });
    if (oldPath) q.set('oldPath', oldPath);
    if (!isFile) {
      q.set('symbol', node.qualified);
      q.set('kind', node.kind);
    }
    api(`/api/diff?${q}`)
      .then((d) => !stale && setData(d))
      .catch((err) => !stale && setError(err.message));
    return () => {
      stale = true;
    };
  }, [show, from, to, node, oldPath, isFile]);
  if (!show) return <button className="wide" onClick={() => setShow(true)}>Show what changed in the file</button>;
  if (error) return <p className="error small">{error}</p>;
  if (!data) return <p className="activity small"><span className="spinner" />Getting the changes…</p>;
  if (data.binary) return <p className="muted small">This isn't a text file, so its changes can't be shown.</p>;
  if (!data.hunks.length) return <p className="muted small">{oldPath ? 'It was only moved; the code is the same.' : 'Only spacing changed.'}</p>;
  return (
    <div className="cs-diff">
      <p className="muted small">
        <span className="diff-key del">taken out</span> <span className="diff-key add">put in</span>
        {!isFile && data.symbol && !data.symbol.found && ' · all the changes in its file (its exact place couldn’t be found)'}
      </p>
      <Hunks hunks={data.hunks} focused={!isFile && !!data.symbol?.found} />
      {data.truncated && <p className="muted small">The changes are long; only the first part is shown.</p>}
    </div>
  );
}

function Source({ sha, node }) {
  const isFile = node.kind === 'file';
  const [show, setShow] = useState(!isFile);
  const [src, setSrc] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!show || !sha) return undefined;
    let stale = false;
    const symbol = isFile ? '' : `&symbol=${encodeURIComponent(node.qualified)}`;
    api(`/api/codespace/source?ref=${sha}&path=${encodeURIComponent(node.path)}${symbol}`)
      .then((s) => !stale && setSrc(s))
      .catch((err) => !stale && setError(err.message));
    return () => {
      stale = true;
    };
  }, [show, sha, node, isFile]);
  if (!show) return <button className="wide" onClick={() => setShow(true)}>Show the file's code</button>;
  if (error) return <p className="error small">{error}</p>;
  if (!src) return <p className="activity small"><span className="spinner" />Loading the code…</p>;
  const lines = src.text.split('\n');
  return (
    <>
      <pre className="cs-source">
        {lines.map((l, i) => (
          <span key={i} className="cs-source-line"><span className="ln">{src.line + i}</span>{l || ' '}{'\n'}</span>
        ))}
      </pre>
      {src.truncated && <p className="muted small">Only the first {lines.length} lines are shown.</p>}
    </>
  );
}

/** What "New task here" tells the New task form about a node: { id, kind, name, path, label }. */
export function focusOf(n) {
  const isSymbol = n.kind === 'class' || n.kind === 'function' || n.kind === 'method';
  const name = isSymbol ? n.qualified ?? n.name : n.name;
  const label = n.kind === 'subsystem' ? `the part “${n.name}”`
    : n.kind === 'file' ? `the file ${n.path}`
    : `the ${n.kind} ${n.kind === 'class' ? name : `${name}()`}`;
  return { id: n.id, kind: n.kind, name, path: n.path ?? null, label };
}

function NodePanel({ node, index, sha, compare, onPick, onZoom, onConnections, onNeedSymbols, onClose, onNewTask, look = null, lineFilter = 'all' }) {
  const n = node;
  const isSymbol = n.kind === 'class' || n.kind === 'function' || n.kind === 'method';
  const file = isSymbol ? index.byId.get(n.path) : n.kind === 'file' ? n : null;
  const missingSymbols = n.kind === 'file' && n.symbolCount > 0 && !index.symbolsOf.has(n.id);
  useEffect(() => {
    if (missingSymbols) onNeedSymbols(n.id);
  }, [missingSymbols, n.id, onNeedSymbols]);

  const trail = [];
  for (let p = n.parent && index.byId.get(n.parent); p; p = p.parent && index.byId.get(p.parent)) trail.unshift(p);
  const children = (index.childrenOf.get(n.id) ?? []).filter((c) => n.kind !== 'subsystem' || c.kind === 'file');
  // A class's or function's own connections (calls), or its file's where those aren't worked out.
  const { uses, usedBy, viaFile } = linksOf(n, index.byId, index.symbolLinks);
  const ownCalls = isSymbol && !viaFile;
  const testedBy = testedByNote(hiddenTestFiles(lineFilter, viaFile?.id ?? n.id, { uses, usedBy }, index.byId).length);
  const where = n.path && n.kind !== 'subsystem'
    ? `${n.path}${n.line ? `, line ${n.line}${n.end && n.end !== n.line ? `–${n.end}` : ''}` : ''}${compare && n.change === 'removed' ? ' (before it was taken out)' : ''}`
    : null;
  const removed = compare && n.change === 'removed';
  const oldPath = file?.oldPath ?? null;
  const changeChip = compare && n.change && {
    new: `New: not in ${compare.base}`,
    changed: oldPath && n.kind === 'file' ? `Moved from ${oldPath}` : `Changed since ${compare.base}`,
    removed: `Taken out: it is only in ${compare.base}`,
  }[n.change];

  return (
    <Window as="aside" className="panel cs-panel" id="cs-panel" restoreKey={n.id} onClose={onClose}>
      <h2 className="branch-name"><span className={`cs-kind-icon ${n.kind}`}>{KIND_ICON[n.kind]}</span> {isSymbol ? symbolLabel(n) : n.name}</h2>
      <div className="chip">{KIND_TEXT[n.kind]}</div>
      {changeChip && <div className={`chip cs-change-chip ${n.change}`}>{changeChip}</div>}
      {compare && !n.change && n.changedInside && <div className="chip cs-change-chip inside">Some of its classes or functions changed</div>}
      {compare && n.affected && <div className="chip cs-change-chip affected">May be affected</div>}
      {look && <p className="small cs-look-note"><span className="cs-look-key" aria-hidden="true">!</span> <b>Worth a close look.</b> {look}</p>}
      {where && <p className="muted small cs-where">{where}</p>}
      {trail.length > 0 && (
        <p className="small cs-trail">
          In{' '}
          {trail.map((t, i) => (
            <span key={t.id}>
              {i > 0 && ' › '}
              <button className="link" onClick={() => onPick(t.id)}>{t.name}</button>
            </span>
          ))}
        </p>
      )}
      {compare && n.affected && n.affectedBy?.length > 0 && (
        <div className="cs-affected-note small">
          <p>Not changed, but it uses {n.affectedBy.length === 1 ? 'something that was' : 'things that were'}, so it may now behave differently:</p>
          <LinkList ids={n.affectedBy} index={index} onPick={onPick} max={8} />
        </div>
      )}
      <div className="cs-panel-actions">
        <button onClick={onZoom}>Fly to it</button>
        {onConnections && n.kind !== 'subsystem' && !removed && (
          <button onClick={onConnections} title="Show only this, what it uses and what uses it, in a small diagram">Show connections</button>
        )}
        {onNewTask && !removed && (
          <button className="primary" onClick={onNewTask} title="Start a task about this part of the code: Claude gets what Code Space knows about it">New task here</button>
        )}
      </div>

      <section>
        <h3>What it is for</h3>
        {n.description ? (
          <>
            <p className={`cs-desc${n.status === 'stale' ? ' stale' : ''}`}>{n.description}</p>
            {compare && n.descriptionChanged && (
              <p className="small cs-desc-before">
                <span className="cs-desc-key">✎</span>{' '}
                {n.previousDescription ? <>Reworded. Before: “{n.previousDescription}”</> : `Newly described (since ${compare.base})`}
              </p>
            )}
            <p className="small cs-source-of">
              {SOURCE_TEXT[n.descriptionSource] ?? ''}
              {n.status && n.status !== 'undescribed' && n.descriptionSource === 'claude' && (
                <span className={`cs-status ${n.status}`}> · {STATUS_TEXT[n.status]}</span>
              )}
            </p>
          </>
        ) : (
          <p className="muted">
            Not described yet.{n.kind !== 'subsystem' && ' Claude adds short descriptions of the important parts as part of its tasks.'}
          </p>
        )}
        {n.responsibilities?.length > 0 && (
          <>
            <p className="small muted">What it does:</p>
            <ul className="cs-resp">{n.responsibilities.map((r, i) => <li key={i}>{r}</li>)}</ul>
          </>
        )}
        {n.notes && <p className="small cs-notes"><b>Good to know:</b> {n.notes}</p>}
        {n.descriptionError && <p className="error small">Its descriptions file could not be read: {n.descriptionError}</p>}
        {n.kind === 'file' && n.read === false && (
          <p className="muted small">This file is too big (or the project has too many files) to look inside it.</p>
        )}
      </section>

      {n.kind === 'subsystem' && (
        <section>
          <h3>Files ({children.length})</h3>
          <LinkList ids={children.map((c) => c.id)} index={index} onPick={onPick} max={60} />
        </section>
      )}
      {(n.kind === 'file' || n.kind === 'class') && (children.length > 0 || missingSymbols) && (
        <section>
          <h3>{n.kind === 'file' ? 'Classes and functions' : 'Methods'}</h3>
          {missingSymbols && !children.length ? <p className="activity small"><span className="spinner" />Loading…</p> : (
            <ul className="cs-links">
              {[...children].sort((a, b) => (a.line ?? 0) - (b.line ?? 0)).map((c) => (
                <li key={c.id}>
                  <NodeLink id={c.id} index={index} onPick={onPick} />
                  {c.kind === 'class' && (index.childrenOf.get(c.id)?.length ?? 0) > 0 && (
                    <ul className="cs-links nested">
                      {[...index.childrenOf.get(c.id)].sort((a, b) => (a.line ?? 0) - (b.line ?? 0)).map((m) => <li key={m.id}><NodeLink id={m.id} index={index} onPick={onPick} /></li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {n.kind === 'file' && n.constants?.length > 0 && (
        <section>
          <h3>Constants</h3>
          <ul className="cs-constants">
            {n.constants.map((c) => (
              <li key={c.name} title={`Line ${c.line}${c.status === 'stale' ? ` · ${STATUS_TEXT.stale}` : ''}`}>
                <code>{c.name}</code>
                {c.description && <span className={`small${c.status === 'stale' ? ' cs-desc stale' : ''}`}> {c.description}</span>}
                {c.status === 'stale' && <span className="small cs-status stale"> · May be out of date</span>}
                {c.notes && <p className="small cs-notes"><b>Good to know:</b> {c.notes}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(uses.length > 0 || usedBy.length > 0 || (ownCalls && !removed)) && (
        <section>
          <h3><i className="cs-key-edge uses" /> {isSymbol && viaFile ? 'Its file uses' : 'Uses'}</h3>
          {uses.length ? <LinkList ids={uses} index={index} onPick={onPick} /> : <p className="muted small">Nothing else in the project.</p>}
          <h3 className="cs-h3-gap"><i className="cs-key-edge usedby" /> {isSymbol && viaFile ? 'Its file is used by' : 'Used by'}</h3>
          {usedBy.length ? <LinkList ids={usedBy} index={index} onPick={onPick} /> : <p className="muted small">Nothing else in the project.</p>}
          {onlyTestsUse(n, usedBy, index.byId) && (
            <p className="muted small cs-tests-only">Only tests use it: nothing else in the project does.</p>
          )}
          {testedBy && (
            <p className="muted small cs-tests-only">
              {testedBy[0].toUpperCase() + testedBy.slice(1)}, listed above. “No lines to tests” leaves out their lines.
            </p>
          )}
          {ownCalls && (
            <p className="muted small cs-links-note">
              The classes and functions it calls or creates, and the ones that call or create it. Calls Code Space can’t
              be sure of (through a variable, or to a method it inherits) are left out.
            </p>
          )}
        </section>
      )}

      {compare && n.change === 'changed' && (isSymbol || n.language) && (
        <section>
          <h3>What changed</h3>
          <Changes from={compare.mergeBase} to={sha} node={n} oldPath={oldPath} />
        </section>
      )}
      {(isSymbol || (n.kind === 'file' && n.language)) && (
        <section>
          <h3>{removed ? 'The code, before it was taken out' : 'The code'}</h3>
          <Source sha={removed ? compare.mergeBase : sha} node={n} />
        </section>
      )}
    </Window>
  );
}

// ---- working from the map: describing the project, and what the map saves ------------------------------------

/** How a part of the project is named to Claude when describing: its folder (`server/`) or its name. */
const groupLabel = (g) => (g.id.startsWith('folder:') ? (g.path ? `${g.path}/` : 'the top-level files') : g.name);

/**
 * "Describe this project": Claude writes the project's descriptions on a new branch (code-space/describe), to be
 * looked over and merged like any other. It reads a lot of the code, so the form says what it may cost and lets
 * the person pick the parts of the project to describe. `preselect`: the parts ticked at first (all when null).
 * When the project already has descriptions (`existing`), each part says how many of its code files are described,
 * and Claude is told which files of a partly described part still need one.
 */
function DescribeDialog({ groups, filesOf, existing, preselect, onCancel, onStarted }) {
  const [picked, setPicked] = useState(() => new Set(preselect ?? groups.map((g) => g.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const progress = useMemo(() => new Map(groups.map((g) => [g.id, partProgress(filesOf.get(g.id) ?? [])])), [groups, filesOf]);
  // A part that is already (partly) described: only the code files it is missing and those with out-of-date
  // descriptions; otherwise all its files.
  const partly = (g) => {
    const p = progress.get(g.id);
    return existing && p.described > 0 && (p.missing.length > 0 || p.stale.length > 0);
  };
  const filesIn = (g) => (filesOf.get(g.id) ?? []).filter((f) => f.change !== 'removed').length;
  const toLook = (g) => (partly(g) ? new Set([...progress.get(g.id).missing, ...progress.get(g.id).stale]).size : filesIn(g));
  const staleTotal = groups.reduce((n, g) => n + progress.get(g.id).staleCount, 0);
  const total = groups.reduce((n, g) => n + filesIn(g), 0);
  const chosen = groups.filter((g) => picked.has(g.id));
  const chosenFiles = chosen.reduce((n, g) => n + toLook(g), 0);
  const chosenStale = chosen.reduce((n, g) => n + progress.get(g.id).staleCount, 0);
  const toggle = (id) => setPicked((p) => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const start = async (e) => {
    e.preventDefault();
    if (!chosen.length) return;
    setBusy(true);
    setError(null);
    try {
      const listed = (key) => Object.fromEntries(chosen.filter(partly)
        .filter((g) => progress.get(g.id)[key].length > 0)
        .map((g) => [groupLabel(g), progress.get(g.id)[key]]));
      const { job } = await api('/api/codespace/describe', {
        parts: chosen.map(groupLabel), all: groups.map(groupLabel), missing: listed('missing'), stale: listed('stale'),
      });
      onStarted(job);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={onCancel}>
      <form onSubmit={start}>
        <h2>{!existing ? 'Describe this project' : staleTotal > 0 ? 'Describe more and update descriptions' : 'Describe more of the project'}</h2>
        <p className="muted">
          Claude reads through the code and writes short descriptions of what each part is for: first the big picture,
          then the important files, classes and functions, part by part. It works on a new branch,
          <b> code-space/describe</b>, made from the main line, which you can look over and merge like any other.
          {existing && ' The descriptions already written are kept: in a part that is partly described, Claude only describes the files that have no description yet.'}
          {existing && staleTotal > 0 && ' It also checks the descriptions that may be out of date (the code changed since they were written) and rewrites each one, or marks it as still right.'}
          {existing && chosenStale > 0 && ` In the parts ticked, that is ${plural(chosenStale, 'description', 'descriptions')}.`}
        </p>
        <p className="cs-describe-cost">
          This can take a while and use a noticeable share of your Claude usage limit
          {chosenFiles > 0 && <>: Claude will look through {plural(chosenFiles, 'file', 'files')}</>}
          {chosenFiles < total && <> (of {total.toLocaleString()})</>}. Pick fewer parts to use less.
        </p>
        <div className="cs-describe-parts">
          {groups.map((g) => (
            <label key={g.id} className="check">
              <input type="checkbox" checked={picked.has(g.id)} onChange={() => toggle(g.id)} disabled={busy} />
              <span>{g.name} <span className="muted small">· {existing ? progressText(progress.get(g.id)) : plural(filesIn(g), 'file', 'files')}</span></span>
            </label>
          ))}
        </div>
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !chosen.length}>{busy ? 'Starting…' : 'Start describing'}</button>
        </div>
      </form>
    </Modal>
  );
}
