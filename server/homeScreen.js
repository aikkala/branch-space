// "Add to Home Screen" on a phone (or "Install" in a desktop browser): the web app manifest that tells the phone
// Branch Space's name, icon and colours, and that it opens full-screen without the browser's address bar.
//
// Every page gets its own: a project's page (/p/<id>/) starts at that project and the start screen at the start
// screen, so the icon opens the page it was added from. All of them cover the whole app (scope "/"), so moving
// between projects and the start screen stays inside the full-screen app. The icons are in web/public/icons/
// (drawn by scripts/make-icons.mjs).

/** The background of the Space theme (--bg in web/src/styles.css), behind the app while it starts. */
export const APP_BACKGROUND = '#060814';

const ICONS = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
  { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
];

/**
 * The manifest for the page of the project `projectId` (its name `projectName`, when known), or for the start
 * screen when there is no project. Its `id` is the page, so each project added to the home screen is an app of its
 * own and adding a second one doesn't replace the first.
 */
export function appManifest({ projectId = null, projectName = null } = {}) {
  const start = projectId ? `/p/${encodeURIComponent(projectId)}/` : '/';
  return {
    id: start,
    name: projectId && projectName ? `${projectName} · Branch Space` : 'Branch Space',
    short_name: 'Branch Space',
    description: projectId && projectName
      ? `The branches of ${projectName}, built by Claude Code.`
      : 'Your projects\' branches as lines flowing through space, built by Claude Code.',
    start_url: start,
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: APP_BACKGROUND,
    theme_color: APP_BACKGROUND,
    icons: ICONS,
  };
}

/**
 * The request handler for /api/manifest (?project=<id> for a project's page). `nameOf(id)` gives the project's
 * name, or null when it isn't known (the manifest then just says "Branch Space").
 */
export function manifestHandler(nameOf) {
  return (req, res) => {
    const projectId = req.query.project ? String(req.query.project) : null;
    const projectName = projectId ? nameOf(projectId) : null;
    res.type('application/manifest+json').set('Cache-Control', 'no-cache').send(JSON.stringify(appManifest({ projectId, projectName })));
  };
}
