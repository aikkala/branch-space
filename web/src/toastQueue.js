// The notices at the bottom of the page (Toast in App.jsx): which are on screen, which wait in line, and how a repeat
// or a closing notice changes that. Pure, so it can be tested without a page.
//
// The list keeps the notices on screen first, in the order they came on screen, then the waiting ones in the order
// they came. Each is { id, text, kind, action, count, bump, shown, leaving }: `count` is how many times the same
// notice was asked for, `bump` changes each time a repeat should restart its timer, and `leaving` marks one that is
// fading out (it no longer takes a place on screen, and is removed with removeToast once its fade is over).

/** How many notices show at once: one on a phone (the same query as the phone .toasts rules), three otherwise. */
export const toastLimit = (phone) => (phone ? 1 : 3);

/** How long a notice takes to fade out before it is removed (the .toast-slot.leaving transition in styles.css). */
export const TOAST_LEAVE_MS = 200;

/** Errors and notices with a button go ahead of ordinary ones in the line, and may push an ordinary one off screen. */
export const urgentToast = (t) => t.kind === 'error' || !!t.action;

/** The notices that take a place on screen (shown and not fading out). */
const onScreen = (list) => list.filter((t) => t.shown && !t.leaving);

/** How many notices wait in line. */
export const waitingCount = (list) => list.filter((t) => !t.shown).length;

/**
 * Puts waiting notices on screen while there is room, urgent ones first (each group in the order they came). When an
 * urgent one waits and the screen is full, the oldest ordinary notice on screen starts leaving to make room for it.
 */
export function fillToasts(list, limit) {
  let out = list;
  for (;;) {
    const waiting = out.filter((t) => !t.shown);
    if (!waiting.length) return out;
    const next = waiting.find(urgentToast) ?? waiting[0];
    if (onScreen(out).length >= limit) {
      const ordinary = urgentToast(next) && onScreen(out).find((t) => !urgentToast(t));
      if (!ordinary) return out;
      out = out.map((t) => (t === ordinary ? { ...t, leaving: true } : t));
    }
    const shown = out.filter((t) => t.shown);
    out = [...shown, { ...next, shown: true }, ...out.filter((t) => !t.shown && t.id !== next.id)];
  }
}

/**
 * Adds a notice. The same text and kind as one on screen or waiting (not one already fading out) adds no copy: that
 * one counts one more, restarts its timer and takes the newest button (say, the Undo for the latest move).
 */
export function addToast(list, { id, text, kind = 'info', action = null }, limit) {
  const same = list.find((t) => !t.leaving && t.text === text && t.kind === kind);
  if (same) {
    return fillToasts(list.map((t) => (t === same ? { ...t, count: t.count + 1, bump: t.bump + 1, action: action ?? t.action } : t)), limit);
  }
  return fillToasts([...list, { id, text, kind, action, count: 1, bump: 0, shown: false, leaving: false }], limit);
}

/**
 * Starts closing a notice: one on screen fades out (and makes room for the next in line), one still waiting simply
 * goes. Closing one that is already leaving, or gone, changes nothing (the same list comes back).
 */
export function leaveToast(list, id, limit) {
  const t = list.find((x) => x.id === id);
  if (!t || t.leaving) return list;
  if (!t.shown) return list.filter((x) => x.id !== id);
  return fillToasts(list.map((x) => (x.id === id ? { ...x, leaving: true } : x)), limit);
}

/** Removes a notice once its fade is over. */
export function removeToast(list, id, limit) {
  if (!list.some((x) => x.id === id)) return list;
  return fillToasts(list.filter((x) => x.id !== id), limit);
}

/** The notice that carries the "+N" badge for those waiting: the newest one on screen that isn't leaving. */
export function badgeToastId(list) {
  if (!waitingCount(list)) return null;
  const visible = onScreen(list);
  return visible.length ? visible[visible.length - 1].id : null;
}
