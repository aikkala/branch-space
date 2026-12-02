// "Add to Home Screen" on a phone: links the page to the app's details for it (server/homeScreen.js), so the icon
// opens this very page (a project's, or the start screen), and keeps the colour phones give their status bar and
// browser bar in step with the theme chosen in Settings. The icons and iPhone's own tags are in web/index.html.

/** Where the app's details for the page of the project `projectId` (or the start screen, for null) are. */
export const manifestUrl = (projectId) => (projectId ? `/api/manifest?project=${encodeURIComponent(projectId)}` : '/api/manifest');

/** Adds the page's `<link rel="manifest">` (or points the one there at this page's details). */
export function linkManifest(projectId, doc = document) {
  let link = doc.querySelector('link[rel="manifest"]');
  if (!link) {
    link = doc.createElement('link');
    link.rel = 'manifest';
    doc.head.appendChild(link);
  }
  link.href = manifestUrl(projectId);
  return link;
}

/** Colours the phone's bars with the theme's background (--bg) now and whenever the theme changes. */
export function followThemeColour(win = window) {
  const doc = win.document;
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const match = () => {
    const bg = win.getComputedStyle(doc.documentElement).getPropertyValue('--bg').trim();
    if (bg) meta.setAttribute('content', bg);
  };
  match();
  win.addEventListener('branch-space-theme', match);
}
