// Where the Console's slot popover goes (see SlotPopover in Slots.jsx): right under the chip that opened it, kept inside
// the page. Worked out against the whole page (the popover is drawn at the page's level, outside the Console window, so
// the window's own edges never cut it off).

/** How wide the popover is at most, and how far it keeps from the page's edges and from its chip. */
export const POPOVER_WIDTH = 420;
const EDGE = 8;
const GAP = 6;

/**
 * Where the popover goes for a chip at `chip` ({ left, top, bottom, right }, as getBoundingClientRect gives it) on a page
 * `view` ({ w, h }) wide and high: under the chip and lined up with its left edge, moved left as far as needed to stay on
 * the page, and as high as the room under the chip allows (it scrolls inside beyond that). When there is too little
 * room under the chip (under a third of the page or 160px), it goes above the chip instead.
 */
export function popoverPlace(chip, view, width = POPOVER_WIDTH) {
  const w = Math.max(0, Math.min(width, view.w - 2 * EDGE));
  const left = Math.round(Math.max(EDGE, Math.min(chip.left, view.w - w - EDGE)));
  const below = view.h - chip.bottom - GAP - EDGE;
  const above = chip.top - GAP - EDGE;
  if (below < Math.min(160, view.h / 3) && above > below) {
    return { left, width: w, bottom: Math.round(view.h - chip.top + GAP), maxHeight: Math.round(Math.max(80, above)) };
  }
  return { left, width: w, top: Math.round(chip.bottom + GAP), maxHeight: Math.round(Math.max(80, below)) };
}

/** Whether two places are the same (so the popover isn't drawn again for nothing). */
export function samePlace(a, b) {
  if (!a || !b) return a === b;
  return ['left', 'width', 'top', 'bottom', 'maxHeight'].every((k) => a[k] === b[k]);
}
