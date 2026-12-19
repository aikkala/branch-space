import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import Launcher from './Launcher.jsx';
import { projectIdFromPath } from './api.js';
import './styles.css';
import { applyOutputText } from './outputText.js';
import { applyTheme, loadTheme, followSystemTheme } from './themes.js';
import { useBrowserNotifications } from './Notifications.jsx';
import { followThemeColour, linkManifest } from './homeScreen.js';
import { watchKeyboard } from './keyboardGap.js';

linkManifest(projectIdFromPath()); // "Add to Home Screen" opens this page again
followThemeColour();
watchKeyboard(); // where a phone's keyboard covers the page (an iPhone), windows keep their buttons above it
applyTheme(loadTheme()); // the theme chosen in Settings, before anything is drawn (the system's, until one is chosen)
followSystemTheme(); // and while none is chosen, it follows the system's light/dark changes

// Each open project has its own page at /p/<id>/ (so each can be in its own browser tab); / is the start screen.
// Every page (a project's or the start screen) can show the browser notifications of every open project.
function Root() {
  useBrowserNotifications();
  return projectIdFromPath() ? <App /> : <Launcher />;
}

applyOutputText();
createRoot(document.getElementById('root')).render(<Root />);
