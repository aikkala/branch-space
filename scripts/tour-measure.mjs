// The phone tour's checks, run in the page just before each screenshot (see phone-tour.mjs and report.md there).
//
// measurePage() runs inside the browser (it is sent there as text by measureScript), so it may only use what a page
// has: no imports, nothing from around it. It finds:
//   sideways  the page scrolls sideways
//   off       things partly off the left or right edge of the screen
//   below     things partly hidden under the bottom of the screen, or of a pane that doesn't scroll
//   small     buttons too small for a finger (only on a touch screen)
//   wrapped   buttons, tabs and link-buttons whose label takes more than one line (buttons marked data-tour-wrap-ok,
//             or inside something matching one of `wrapOk`, may wrap and are left out)
//   rows      rows of buttons or tabs that broke into two rows (rows marked data-tour-stack, or matching one of
//             `stackOk`, are meant to stack and are left out)
//   grids     buttons in a fixed grid that don't fit their cell: wider than the grid, spilling past their own edge, or
//             pushed over a neighbour (a grid marked data-tour-grid-ok is left out)
//   overlaps  visible buttons, inputs or text on top of one another, or covered by a sticky or fixed bar that can't
//             be scrolled away (things behind a dialog or full-screen sheet are not counted)
//   clipped   text cut off by its box
//   ellipsis  text shortened with "…" (or to a few lines), which is often on purpose
//   missing   what the screen should show (`shows`) but doesn't: the tour didn't reach it
//   keyboard  with the on-screen keyboard open (`typing`): the input or its button out of sight
// Each list is capped at `cap` entries. `wrapped`, `rows` and `grids` are failing checks (FAILING_KINDS): the tour fails when
// either finds anything, as a row that breaks unevenly is out of room, not a choice (rows that wrap on purpose go on
// the tour's allowed lists). The rest are findings to look at; text shortened with "…" is often on purpose.

/** Runs in the page. `opts`: { touch, shows: [text or 'css:<selector>'], typing: { input, button }, stackOk: [selector], wrapOk: [selector], cap }. */
export function measurePage(opts = {}) {
  const { touch = true, shows = [], typing = null, stackOk = [], wrapOk = [], cap = 12 } = opts;
  const W = innerWidth, H = innerHeight;
  const doc = document.scrollingElement || document.documentElement;
  const css = (el) => getComputedStyle(el);
  const visible = (el) => { const cs = css(el); return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05; };
  // Shown at all: itself and everything around it (a parent fading out to nothing hides it too).
  const shownMemo = new Map();
  const shown = (el) => {
    if (!el || el === document.documentElement || el === document.body) return true;
    if (shownMemo.has(el)) return shownMemo.get(el);
    const cs = css(el);
    // A box that only passes its children on (display: contents) draws nothing itself.
    if (cs.display === 'contents') { const v = shown(el.parentElement); shownMemo.set(el, v); return v; }
    // checkVisibility also knows what a closed <details> holds (laid out, but not drawn).
    const drawn = !el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true });
    const ok = drawn && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05 && shown(el.parentElement);
    shownMemo.set(el, ok);
    return ok;
  };
  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const name = (el) => clean(el.getAttribute?.('aria-label') || el.title || el.innerText || (el.labels?.[0] && el.labels[0].innerText) || (el.type !== 'checkbox' && el.type !== 'radio' && el.value) || el.placeholder || (typeof el.className === 'string' && el.className) || el.tagName).slice(0, 50);
  const quote = (s) => `“${clean(s).slice(0, 40)}${clean(s).length > 40 ? '…' : ''}”`;
  const inSvg = (el) => !!el.closest('svg');
  const marked = (el, attr) => !!el.closest(`[${attr}]`);
  const lists = { off: [], below: [], small: [], wrapped: [], rows: [], grids: [], overlaps: [], clipped: [], ellipsis: [], keyboard: [] };
  const add = (kind, text) => { if (!lists[kind].includes(text)) lists[kind].push(text); };
  const isControl = (el) => el.matches('button, input:not([type=hidden]), textarea, select, [role=button], [role=tab], a[href]');
  const all = [...document.body.querySelectorAll('*')].filter((el) => !inSvg(el) && el.getClientRects().length && shown(el));

  // ---- sideways (as before) ----------------------------------------------------------------------------------------
  // Inside something that scrolls or clips sideways, sticking out is fine.
  const clippedX = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = css(p).overflowX; if (o !== 'visible') { const r = p.getBoundingClientRect(); return r.left >= -1 && r.right <= W + 1; } } return false; };
  for (const el of all) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > H) continue;
    // Partly on the screen and partly off it (wholly off it is out of sight on purpose, like the top bar behind Code Space).
    if ((r.right > W + 1 || r.left < -1) && r.right > 0 && r.left < W && !clippedX(el) && el.children.length === 0) add('off', `${name(el)} [${Math.round(r.left)}…${Math.round(r.right)}]`);
    if (!touch) continue;
    // Links inside running text, and boxes inside a bigger label that takes the tap, are fine as they are.
    const inText = el.matches('a') && css(el).display === 'inline';
    const label = el.closest('label');
    const bigLabel = label && label !== el && label.getBoundingClientRect().height >= 28;
    // A button whose ::after reaches around it (button.link on a touch screen) takes taps there too.
    const after = getComputedStyle(el, '::after');
    const grow = (a, b) => (after.position === 'absolute' && after.content !== 'none' ? -(parseFloat(a) || 0) - (parseFloat(b) || 0) : 0);
    const hw = r.width + grow(after.left, after.right), hh = r.height + grow(after.top, after.bottom);
    if (el.matches('button, a[href], [role=button], [role=tab], input[type=checkbox], input[type=radio], select') && !el.disabled && !inText && !bigLabel && (hw < 28 || hh < 28) && r.right > 0 && r.left < W)
      add('small', `${name(el)} ${Math.round(hw)}×${Math.round(hh)}`);
  }

  // ---- below the bottom edge ----------------------------------------------------------------------------------------
  // Mirrors "off": a thing partly under the bottom of the screen, or of a pane that clips it and doesn't scroll. Inside
  // something that scrolls (or a page that scrolls) it can be reached, so that's fine.
  const pageScrolls = () => {
    const html = css(document.documentElement).overflowY, body = css(document.body).overflowY;
    return doc.scrollHeight > H + 1 && !/hidden|clip/.test(html) && !/hidden|clip/.test(body);
  };
  const scrollsY = (el) => /auto|scroll/.test(css(el).overflowY) && el.scrollHeight > el.clientHeight + 1;
  const belowFate = (el) => {
    const r = el.getBoundingClientRect();
    let fixed = false;
    for (let p = el; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const cs = css(p);
      if (p !== el && cs.overflowY !== 'visible') {
        // Inside something that scrolls: it can be reached (the pane itself is checked on its own).
        if (/auto|scroll/.test(cs.overflowY)) return null;
        const pr = p.getBoundingClientRect();
        if (r.top >= pr.bottom - 2) return null; // wholly hidden: out of sight on purpose
        if (r.bottom > pr.bottom + 2) return `${Math.round(r.bottom - pr.bottom)}px hidden by the pane around it`;
      }
      if (cs.position === 'fixed') { fixed = true; break; }
    }
    if (pageScrolls() && !fixed) return null;
    return r.top < H - 2 && r.bottom > H + 2 ? `${Math.round(r.bottom - H)}px below the screen` : null;
  };
  for (const el of all) {
    if (!(el.children.length === 0 || isControl(el) || scrollsY(el)) || !visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.right < 0 || r.left > W || r.bottom < 0) continue;
    const fate = belowFate(el);
    if (fate) add('below', `${name(el)} (${fate})`);
  }

  // ---- labels on more than one line ---------------------------------------------------------------------------------
  const textNodes = (root) => {
    const out = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue.trim() && n.parentElement && !inSvg(n.parentElement) && shown(n.parentElement)) out.push(n);
    return out;
  };
  const rangeRects = (node) => { const rg = document.createRange(); rg.selectNodeContents(node); return [...rg.getClientRects()].filter((q) => q.width > 0.5 && q.height > 0.5); };
  // How many lines some boxes of text take: boxes whose middles sit at about the same height are on one line.
  const lineCount = (rects) => {
    const mids = rects.map((q) => ({ y: (q.top + q.bottom) / 2, h: q.height })).sort((a, b) => a.y - b.y);
    let n = 0, last = -Infinity, lastH = 0;
    for (const m of mids) { if (m.y - last > Math.min(m.h, lastH || m.h) / 2) { n += 1; last = m.y; lastH = m.h; } }
    return n;
  };
  const blocky = (el) => [...el.querySelectorAll('*')].some((c) => c.tagName === 'BR' || (/^(block|flex|grid|list-item|table)$/.test(css(c).display) && c.getClientRects().length));
  const buttonLike = (el) => el.matches('button, [role=button], [role=tab], summary, input[type=submit], input[type=button]')
    || (el.matches('a[href]') && css(el).display !== 'inline' && (css(el).backgroundColor.replace(/\s/g, '') !== 'rgba(0,0,0,0)' || parseFloat(css(el).borderTopWidth) > 0));
  for (const el of all) {
    if (!buttonLike(el) || marked(el, 'data-tour-wrap-ok') || wrapOk.some((s) => el.closest(s))) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) continue;
    const text = clean(el.innerText);
    // A long text in a button is content (a list entry), not a label.
    if (!text || text.length > 60) continue;
    const nodes = textNodes(el);
    // Lines placed one under the other on purpose (a small second line, as on the phone top bar) are fine: then only
    // a piece of text that itself wraps counts.
    const lines = blocky(el) ? Math.max(0, ...nodes.map((n) => lineCount(rangeRects(n)))) : lineCount(nodes.flatMap(rangeRects));
    if (lines > 1) add('wrapped', `${quote(text)} ${lines} lines, ${Math.round(r.width)}px wide`);
  }

  // ---- rows of buttons broken into two rows ---------------------------------------------------------------------------
  const oneButton = (el) => buttonLike(el) || el.matches('a[href], select, input[type=submit], input[type=button]');
  // A button, or a small group of them (a few buttons side by side, wrapped in a span or div of their own).
  const rowButton = (el) => {
    if (oneButton(el)) return true;
    const kids = [...el.children].filter((c) => c.getClientRects().length && shown(c));
    return kids.length > 0 && kids.length <= 4 && kids.some(oneButton) && kids.every((c) => oneButton(c) || c.matches('label, input, span:empty, [aria-hidden=true]'));
  };
  for (const p of all) {
    const cs = css(p);
    const flexRow = /flex/.test(cs.display) && !/column/.test(cs.flexDirection);
    const inlineRow = /^(block|inline-block)$/.test(cs.display);
    if (!flexRow && !inlineRow) continue;
    const kids = [...p.children].filter((c) => rowButton(c) && c.getClientRects().length && shown(c) && !/absolute|fixed/.test(css(c).position) && (flexRow || /^inline/.test(css(c).display)));
    if (kids.length < 2 || marked(p, 'data-tour-stack') || stackOk.some((s) => p.matches(s))) continue;
    // Links and buttons inside a sentence ("Its line: Hide this line · Hide all") flow with the words, like any text.
    if ([...p.childNodes].some((n) => n.nodeType === 3 && /[a-z0-9]/i.test(n.nodeValue))) continue;
    const pr = p.getBoundingClientRect();
    if (pr.bottom < 0 || pr.top > H || pr.right < 0 || pr.left > W) continue;
    const boxes = kids.map((c) => c.getBoundingClientRect()).sort((a, b) => a.top - b.top);
    const lines = [[boxes[0]]];
    let bottom = boxes[0].bottom;
    for (const b of boxes.slice(1)) {
      if (b.top >= bottom - 2) { lines.push([b]); bottom = b.bottom; } else { lines[lines.length - 1].push(b); bottom = Math.max(bottom, b.bottom); }
    }
    const rows = lines.length;
    // Buttons stacked one per row, each (nearly) as wide as the row, are a column on purpose; a row that broke leaves
    // some rows with several buttons, or a lone button with room beside it.
    const inner = pr.width - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const ragged = lines.some((l) => l.length > 1) || lines.some((l) => l[0].width < 0.6 * inner);
    if (!ragged) continue;
    if (rows > 1) add('rows', `${kids.length} buttons (${kids.slice(0, 3).map((k) => quote(name(k))).join(', ')}${kids.length > 3 ? ', …' : ''}) in ${rows} rows, ${Math.round(pr.width)}px wide`);
  }

  // ---- buttons in a fixed grid that don't fit their cell ---------------------------------------------------------------
  // A grid can't break its buttons into uneven rows, but a cell that is too narrow makes its button stick out of the
  // grid, spill its label past its own edge, or sit on top of the next one.
  for (const g of all) {
    if (!/grid/.test(css(g).display) || marked(g, 'data-tour-grid-ok')) continue;
    const gr = g.getBoundingClientRect();
    if (gr.bottom < 0 || gr.top > H || gr.right < 0 || gr.left > W) continue;
    const kids = [...g.children].filter((c) => rowButton(c) && c.getClientRects().length && shown(c) && !/absolute|fixed/.test(css(c).position));
    if (!kids.length) continue;
    const gcs = css(g);
    const left = gr.left + (parseFloat(gcs.paddingLeft) || 0), right = gr.right - (parseFloat(gcs.paddingRight) || 0);
    const boxes = kids.map((c) => c.getBoundingClientRect());
    kids.forEach((c, i) => {
      const r = boxes[i];
      const why = [];
      if (r.right > right + 1 || r.left < left - 1) why.push(`sticks out of the grid [${Math.round(r.left)}…${Math.round(r.right)}, the grid is ${Math.round(left)}…${Math.round(right)}]`);
      if (oneButton(c) && c.scrollWidth > c.clientWidth + 1 && css(c).overflowX === 'visible') why.push(`its label spills ${c.scrollWidth - c.clientWidth}px past its edge`);
      const over = boxes.findIndex((b, j) => j > i && Math.min(r.right, b.right) - Math.max(r.left, b.left) > 1 && Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 1);
      if (over >= 0) why.push(`on top of ${quote(name(kids[over]))}`);
      if (why.length) add('grids', `${quote(name(c))} ${Math.round(r.width)}px wide in a grid ${Math.round(gr.width)}px wide: ${why.join('; ')}`);
    });
  }

  // ---- overlaps ---------------------------------------------------------------------------------------------------------
  // What a box's content is cut to by the things around it that clip (or scroll) it, and by the screen.
  const clipMemo = new Map();
  const contentClip = (el) => {
    if (!el || el === document.documentElement) return { left: 0, top: 0, right: W, bottom: H };
    if (clipMemo.has(el)) return clipMemo.get(el);
    const cs = css(el);
    const base = { ...(cs.position === 'fixed' ? { left: 0, top: 0, right: W, bottom: H } : contentClip(el.parentElement)) };
    if (el !== document.body) {
      const r = el.getBoundingClientRect();
      if (cs.overflowX !== 'visible') { base.left = Math.max(base.left, r.left); base.right = Math.min(base.right, r.right); }
      if (cs.overflowY !== 'visible') { base.top = Math.max(base.top, r.top); base.bottom = Math.min(base.bottom, r.bottom); }
    }
    clipMemo.set(el, base);
    return base;
  };
  const cut = (q, c) => ({ left: Math.max(q.left, c.left), top: Math.max(q.top, c.top), right: Math.min(q.right, c.right), bottom: Math.min(q.bottom, c.bottom) });
  const area = (q) => Math.max(0, q.right - q.left) * Math.max(0, q.bottom - q.top);
  const related = (a, b) => a === b || a.contains(b) || b.contains(a);
  // The fixed or sticky thing an element sits in, if any.
  // Layers: things lifted over the page (fixed or sticky, or placed absolutely with a z-index of their own).
  const isLayer = (p) => { const cs = css(p); return cs.position === 'fixed' || cs.position === 'sticky' || (cs.position === 'absolute' && cs.zIndex !== 'auto'); };
  const layerOf = (el) => { for (let p = el; p && p !== document.body; p = p.parentElement) if (isLayer(p)) return p; return null; };
  const layersOver = (hit, el) => { const out = []; for (let p = hit; p && p !== document.body; p = p.parentElement) if (!p.contains(el) && isLayer(p)) out.push(p); return out; };
  const big = (el) => { const r = el.getBoundingClientRect(); return area(cut(r, { left: 0, top: 0, right: W, bottom: H })) >= 0.45 * W * H; };
  // A bar across the screen (a top bar, a row of tabs, a bottom bar), as opposed to a menu or a box that pops up.
  const barShaped = (el) => { const cs = css(el); const r = el.getBoundingClientRect(); return (cs.position === 'fixed' || cs.position === 'sticky') && r.width >= 0.6 * Math.min(W, (el.parentElement ?? document.body).getBoundingClientRect().width || W) && r.height <= 0.35 * H; };
  // Menus, pop-ups and hints are meant to sit on top of what is under them.
  const popup = (el) => /^(menu|listbox|dialog|tooltip|alertdialog)$/.test(el.getAttribute('role') ?? '') || el.getAttribute('aria-modal') === 'true'
    || /menu|popover|dropdown|tooltip|\btip\b|toast|hint|peek/i.test(typeof el.className === 'string' ? el.className : '') || (css(el).position === 'absolute' && !barShaped(el));
  // Whether an element paints something one can see (so covering with it hides what is under it).
  const paints = (el) => {
    const cs = css(el);
    return isControl(el) || /^(IMG|SVG|CANVAS|VIDEO)$/i.test(el.tagName) || cs.backgroundImage !== 'none'
      || !/rgba\(\d+, \d+, \d+, 0\)|transparent/.test(cs.backgroundColor) || [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
  };
  const items = [];
  for (const el of all) {
    if (!isControl(el) || !visible(el) || el.closest('button, a[href], [role=button], [role=tab]') !== el && el.parentElement?.closest('button, a[href], [role=button], [role=tab]')) continue;
    if (el.matches('input[type=checkbox], input[type=radio]') && Number(css(el).opacity) < 0.1) continue;
    const q = cut(el.getBoundingClientRect(), contentClip(el.parentElement));
    if (q.right - q.left >= 4 && q.bottom - q.top >= 4) items.push({ el, q, what: name(el) });
  }
  for (const n of textNodes(document.body)) {
    if (items.length > 2500) break;
    const owner = n.parentElement;
    if (owner.closest('button, input, textarea, select, [role=button], [role=tab], a[href]') || !visible(owner)) continue;
    for (const fr of rangeRects(n)) {
      const q = cut(fr, contentClip(owner));
      if (q.right - q.left >= 4 && q.bottom - q.top >= 4) items.push({ el: owner, q, what: clean(n.nodeValue), text: true });
    }
  }
  // Each thing: is what is drawn at its middle (and towards its ends) itself, or something else on top of it?
  const behindOverlay = new Set();
  const covered = [];
  for (const it of items) {
    const { q } = it;
    const y = (q.top + q.bottom) / 2;
    const xs = [(q.left + q.right) / 2, q.left + Math.min(6, (q.right - q.left) / 4), q.right - Math.min(6, (q.right - q.left) / 4)];
    for (const x of xs) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || related(hit, it.el) || inSvg(hit)) continue;
      const over = layersOver(hit, it.el);
      // Under a dialog, its backdrop or a full-screen sheet: not on show, so not counted at all.
      if (over.some(big)) { behindOverlay.add(it); break; }
      // Under a menu or a pop-up: on purpose.
      if (over.some(popup)) continue;
      const layer = over.find(barShaped) ?? over[0] ?? null;
      let top = hit;
      while (top && top !== document.body && !top.contains(it.el) && !paints(top)) top = top.parentElement;
      if (!top || top === document.body || top.contains(it.el)) continue; // something see-through
      const tr = top.getBoundingClientRect();
      if (area(cut(q, tr)) < 9) continue; // only a tap area reaching around a button (::after)
      if (layer && barShaped(layer)) {
        // A sticky or fixed bar on top of it: fine if scrolling moves it out from under the bar.
        let scroller = it.el.parentElement;
        while (scroller && scroller !== document.body && !(/auto|scroll/.test(css(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1)) scroller = scroller.parentElement;
        const sc = !scroller || scroller === document.body ? doc : scroller;
        const lr = layer.getBoundingClientRect();
        const barAtTop = (lr.top + lr.bottom) / 2 < H / 2;
        const canScroll = sc === doc && !pageScrolls() ? false : barAtTop ? sc.scrollTop > 1 : sc.scrollTop + sc.clientHeight < sc.scrollHeight - 1;
        if (canScroll) continue;
        covered.push(`${quote(it.what)} under the bar ${quote(name(layer))}`);
      } else covered.push(`${quote(it.what)} under ${quote(name(top))}`);
      break;
    }
  }
  for (const c of covered) add('overlaps', c);
  // Two things drawn across each other (both still showing, like text running over text).
  // (Only within one layer: something in a sticky or fixed bar over the page is judged above, by what is drawn on top.)
  const live = items.filter((it) => !behindOverlay.has(it)).map((it) => ({ ...it, layer: layerOf(it.el) }));
  for (let i = 0; i < live.length && lists.overlaps.length < cap; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j];
      if (a.layer !== b.layer || related(a.el, b.el)) continue;
      const k = cut(a.q, b.q);
      const ix = k.right - k.left, iy = k.bottom - k.top;
      if (ix < 4 || iy < Math.max(4, 0.4 * Math.min(a.q.bottom - a.q.top, b.q.bottom - b.q.top))) continue;
      add('overlaps', `${quote(a.what)} across ${quote(b.what)}`);
      break;
    }
  }

  // ---- clipped text -----------------------------------------------------------------------------------------------------
  // What clips a box's content without scrolling (overflow hidden or clip); scrolled-away text is fine.
  const hardMemo = new Map();
  const hardClip = (el) => {
    if (!el || el === document.documentElement || el === document.body) return { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
    if (hardMemo.has(el)) return hardMemo.get(el);
    const cs = css(el);
    // Inside something that scrolls, what is out of its view is scrolled away, not cut off.
    const free = cs.position === 'fixed' || /auto|scroll/.test(cs.overflowX) || /auto|scroll/.test(cs.overflowY);
    const base = { ...(free ? { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity } : hardClip(el.parentElement)) };
    const r = el.getBoundingClientRect();
    if (/hidden|clip/.test(cs.overflowX)) { base.left = Math.max(base.left, r.left); base.right = Math.min(base.right, r.right); }
    if (/hidden|clip/.test(cs.overflowY)) { base.top = Math.max(base.top, r.top); base.bottom = Math.min(base.bottom, r.bottom); }
    hardMemo.set(el, base);
    return base;
  };
  const tiny = (el) => { const r = el.getBoundingClientRect(); return r.width <= 2 || r.height <= 2 || css(el).clipPath !== 'none' || css(el).clip !== 'auto'; };
  for (const el of all) {
    if (lists.clipped.length >= cap && lists.ellipsis.length >= cap) break;
    if (isControl(el) && el.matches('input, textarea, select')) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.nodeValue.trim());
    if (!own.length || !visible(el) || tiny(el) || marked(el, 'data-tour-clip-ok')) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) continue;
    const cs = css(el);
    const text = clean(el.innerText);
    if (/hidden|clip/.test(cs.overflowX) && cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) { add('ellipsis', quote(text)); continue; }
    if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none' && el.scrollHeight > el.clientHeight + 2) { add('ellipsis', `${quote(text)} (${cs.webkitLineClamp} lines)`); continue; }
    if ((/hidden|clip/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 2) || (/hidden|clip/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 3)) { add('clipped', `${quote(text)} cut off by its box`); continue; }
    // Cut off by a box around it that clips without scrolling.
    const c = hardClip(el.parentElement);
    for (const n of own) {
      const rs = rangeRects(n);
      if (!rs.length) continue;
      const box = { left: Math.min(...rs.map((q) => q.left)), top: Math.min(...rs.map((q) => q.top)), right: Math.max(...rs.map((q) => q.right)), bottom: Math.max(...rs.map((q) => q.bottom)) };
      const seen = cut(box, c);
      if (area(seen) < 1) continue; // wholly hidden: folded away on purpose
      if (box.right > c.right + 2 || box.left < c.left - 2 || box.bottom > c.bottom + 3 || box.top < c.top - 3) { add('clipped', `${quote(n.nodeValue)} cut off by the box around it`); break; }
    }
  }

  // ---- what the screen should show ------------------------------------------------------------------------------------
  const onScreen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W && shown(el); };
  const showsText = (want) => {
    const w = clean(want).toLowerCase();
    return textNodes(document.body).some((n) => {
      const owner = n.parentElement;
      if (!clean(n.nodeValue).toLowerCase().includes(w) && !clean(owner.innerText).toLowerCase().includes(w)) return false;
      return rangeRects(n).some((q) => q.bottom > 0 && q.top < H && q.right > 0 && q.left < W);
    }) || [...document.querySelectorAll('input, textarea, [aria-label]')].some((el) => clean(el.value || el.placeholder || el.getAttribute('aria-label')).toLowerCase().includes(w) && onScreen(el));
  };
  const missing = [];
  for (const s of [].concat(shows || [])) {
    const ok = s.startsWith('css:') ? [...document.querySelectorAll(s.slice(4))].some(onScreen) : showsText(s);
    if (!ok) missing.push(s.startsWith('css:') ? `nothing on screen matches ${s.slice(4)}` : `no “${s}” on screen`);
  }

  // ---- with the on-screen keyboard open ---------------------------------------------------------------------------------
  if (typing) {
    const fully = (el) => { const r = el.getBoundingClientRect(); return r.top >= -1 && r.bottom <= H + 1 && r.left >= -1 && r.right <= W + 1; };
    const reachable = (el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint((r.left + r.right) / 2, (Math.max(r.top, 0) + Math.min(r.bottom, H)) / 2); return !!hit && related(hit, el); };
    const findOne = (want) => (want.startsWith('css:') ? [...document.querySelectorAll(want.slice(4))] : [...document.querySelectorAll('button, [role=button], input[type=submit]')].filter((b) => clean(b.innerText || b.value).toLowerCase().startsWith(want.toLowerCase())))
      .find((el) => el.getClientRects().length && shown(el));
    for (const [what, want] of [['The input', typing.input], ['Its button', typing.button]]) {
      if (!want) continue;
      const el = findOne(want);
      if (!el) { add('keyboard', `${what} (${want.replace(/^css:/, '')}) isn't there`); continue; }
      const r = el.getBoundingClientRect();
      if (!fully(el)) add('keyboard', `${what} ${quote(name(el))} is ${r.top >= H ? 'wholly' : 'partly'} hidden (${Math.round(r.top)}…${Math.round(r.bottom)}px, the screen ends at ${H}px)`);
      else if (!reachable(el)) add('keyboard', `${what} ${quote(name(el))} is covered by something`);
    }
    if (typing.input && document.activeElement !== findOne(typing.input) && !findOne(typing.input)?.contains(document.activeElement)) add('keyboard', 'The input did not take the focus');
  }

  const capped = Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.slice(0, cap)]));
  return { sideways: doc.scrollWidth > W + 1, pageWidth: doc.scrollWidth, ...capped, missing };
}

/** The JavaScript text the tour hands screenshot.mjs as its `measure`. */
export function measureScript(opts = {}) {
  return `(${measurePage.toString()})(${JSON.stringify(opts)})`;
}

/** The kinds of problem measurePage finds, in the order the report lists them, with their plain names. */
export const PROBLEM_KINDS = [
  ['off', 'Sticks out sideways'],
  ['below', 'Cut off at the bottom'],
  ['overlaps', 'On top of each other'],
  ['clipped', 'Text cut off'],
  ['ellipsis', 'Text shortened with “…”'],
  ['wrapped', 'Button labels on two lines'],
  ['rows', 'Button rows broken in two'],
  ['grids', 'Buttons too wide for their grid cell'],
  ['small', 'Too small to tap'],
  ['keyboard', 'With the keyboard open'],
];

/**
 * The kinds that fail the tour (the rest are findings to look at): button labels on two lines and rows of buttons
 * broken in two, and buttons that don't fit their cell in a grid, unless the tour's allowed lists (STACK_OK, WRAP_OK in phone-tour.mjs, or the data-tour-stack and
 * data-tour-wrap-ok marks in the page) say that row or button wraps on purpose.
 */
export const FAILING_KINDS = ['wrapped', 'rows', 'grids'];
