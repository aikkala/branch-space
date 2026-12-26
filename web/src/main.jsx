import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { projectIdFromPath } from './api.js';
import './styles.css';
import { applyOutputText } from './outputText.js';
import { applyTheme, loadTheme, followSystemTheme } from './themes.js';
import { useBrowserNotifications } from './Notifications.jsx';
import { followThemeColour, linkManifest } from './homeScreen.js';
import { watchKeyboard } from './keyboardGap.js';
import NewVersionBar from './NewVersionBar.jsx';

linkManifest(projectIdFromPath()); // "Add to Home Screen" opens this page again
followThemeColour();
watchKeyboard(); // where a phone's keyboard covers the page (an iPhone), windows keep their buttons above it
applyTheme(loadTheme()); // the theme chosen in Settings, before anything is drawn (the system's, until one is chosen)
followSystemTheme(); // and while none is chosen, it follows the system's light/dark changes

// The start screen and a project's page each load only their own code; big views of a project's page load when first
// opened (see App.jsx). A file of theirs that is gone, as after the app was updated while this page stayed open,
// loads the page again, which gets the new files (at most once a minute, so a real fault can't keep reloading).
const App = lazy(() => import('./App.jsx'));
const Launcher = lazy(() => import('./Launcher.jsx'));
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem('branch-space-reloaded-at') || 0);
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem('branch-space-reloaded-at', String(Date.now()));
  event.preventDefault();
  location.reload();
});

// Each open project has its own page at /p/<id>/ (so each can be in its own browser tab); / is the start screen.
// Every page (a project's or the start screen) can show the browser notifications of every open project.
function Root() {
  useBrowserNotifications();
  return (
    <>
      <Suspense fallback={<div className="splash">Starting Branch Space…</div>}>
        {projectIdFromPath() ? <App /> : <Launcher />}
      </Suspense>
      <NewVersionBar />
    </>
  );
}

applyOutputText();
createRoot(document.getElementById('root')).render(<Root />);
