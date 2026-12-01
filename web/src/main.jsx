import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import Launcher from './Launcher.jsx';
import { projectIdFromPath } from './api.js';
import './styles.css';
import { applyTheme, loadTheme } from './themes.js';
import { useBrowserNotifications } from './Notifications.jsx';

applyTheme(loadTheme()); // the theme chosen in Settings, before anything is drawn

// Each open project has its own page at /p/<id>/ (so each can be in its own browser tab); / is the start screen.
// Every page (a project's or the start screen) can show the browser notifications of every open project.
function Root() {
  useBrowserNotifications();
  return projectIdFromPath() ? <App /> : <Launcher />;
}

createRoot(document.getElementById('root')).render(<Root />);
