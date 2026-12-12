// Which of the project page's movable windows is in front, like windows on a desktop: the chat, the branch or commit
// panel, the task list and the Console. Whichever one the person clicks, types in, drags or resizes, or which is
// opened from somewhere else, comes to the top (see useWindowLayer in Window.jsx). The order is a list, bottom
// first; each window's place in it gives its z-index, within the band the windows have always used (7–10), so
// menus, dialogs, messages and the folded windows' tabs (all higher in styles.css) stay above every window.

/** The windows that take part, bottom first: the order on a fresh page (the Console over the chat, as before). */
export const WINDOW_LAYERS = ['chat', 'panel', 'tasks', 'console'];

/** The z-index of the bottom window; the others follow one above another (7, 8, 9, 10). */
export const WINDOW_Z_BASE = 7;

/** The order with `name` moved to the top. The same list when it is there already (or isn't one of the windows). */
export function bringForward(order, name) {
  if (!order.includes(name) || order.at(-1) === name) return order;
  return [...order.filter((n) => n !== name), name];
}

/** The z-index for window `name` in `order`, or null for a window that isn't in it (it keeps its styles.css one). */
export function windowZ(order, name) {
  const i = order.indexOf(name);
  return i < 0 ? null : WINDOW_Z_BASE + i;
}
