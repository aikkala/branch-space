// After an update, pages already open (often on a phone, or the home-screen app) keep the JavaScript they loaded.
// Every /api answer names the page build the server now serves (see server/pageBuild.js, PAGE_HEADER); when it
// isn't this page's own build, the page reloads, or, while something is typed into it, offers to with a small bar
// (NewVersionBar.jsx), so nothing typed is lost.

/* global __PAGE_BUILD__ */
/** This page's own build (set by vite.config.js; null on the Vite dev server, which never reloads for this). */
export const PAGE_BUILD = typeof __PAGE_BUILD__ === 'undefined' ? null : __PAGE_BUILD__;
/** The /api answers' header with the build the server serves (lower case, as fetch's Headers has it). */
export const PAGE_HEADER = 'x-branch-space-page';
// The build this browser tab last reloaded for, so a page that still comes back old can't keep reloading.
const TRIED_KEY = 'branch-space-reloaded-for';

/**
 * What to do when the server serves page build `served` and this page is build `loaded`: 'none', 'reload' or
 * 'offer' (show "A new version is ready – Reload"). It offers instead of reloading while something is typed into the
 * page (`typing`), and when this tab already reloaded for that build (`triedFor`) and still runs another.
 */
export function pageVersionAction({ loaded, served, typing = false, triedFor = null }) {
  if (!loaded || !served || loaded === served) return 'none';
  if (typing || triedFor === served) return 'offer';
  return 'reload';
}

const TEXT_INPUTS = new Set(['', 'text', 'search', 'url', 'email', 'password', 'number', 'tel']);

/** Is something typed into the page that a reload would lose: text in a text box, or the field being typed in now? */
export function somethingTyped(doc = typeof document === 'undefined' ? null : document) {
  if (!doc) return false;
  const active = doc.activeElement;
  if (active && (active.isContentEditable || active.tagName === 'TEXTAREA' || (active.tagName === 'INPUT' && TEXT_INPUTS.has(active.type || '')))) return true;
  return [...doc.querySelectorAll('textarea')].some((t) => t.value.trim() !== '');
}

// ---- the watcher: one per page ---------------------------------------------------------------------------------
let offered = null; // the build the bar offers, or null
let lastServed = null;
const listeners = new Set();

/** Call `fn(build | null)` whenever the bar should show (with the build it offers) or go; returns the unsubscribe. */
export function onNewVersion(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The build "A new version is ready" offers now, or null. */
export const offeredVersion = () => offered;

function offer(build) {
  offered = build;
  for (const fn of listeners) fn(build);
}

/** Load the page again, noting the build it reloads for. */
export function reloadForNewVersion(build = offered ?? lastServed) {
  try {
    if (build) sessionStorage.setItem(TRIED_KEY, build);
  } catch {
    /* reload all the same */
  }
  location.reload();
}

/** Put the bar away until the server serves yet another build. */
export function dismissNewVersion() {
  offer(null);
}

/** The server named `served` as its page build (api.js calls this with each answer's PAGE_HEADER). */
export function notePageBuild(served) {
  if (!served || served === lastServed) return;
  lastServed = served;
  let triedFor = null;
  try {
    triedFor = sessionStorage.getItem(TRIED_KEY);
  } catch {
    /* no sessionStorage: offer rather than risk reloading again and again */
    triedFor = served;
  }
  const action = pageVersionAction({ loaded: PAGE_BUILD, served, typing: somethingTyped(), triedFor });
  if (action === 'reload') reloadForNewVersion(served);
  else offer(action === 'offer' ? served : null);
}
