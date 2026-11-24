import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import Launcher from './Launcher.jsx';
import { projectIdFromPath } from './api.js';
import './styles.css';
import { applyTheme, loadTheme } from './themes.js';

applyTheme(loadTheme()); // the theme chosen in Settings, before anything is drawn

// Each open project has its own page at /p/<id>/ (so each can be in its own browser tab); / is the start screen.
function Root() {
  return projectIdFromPath() ? <App /> : <Launcher />;
}

createRoot(document.getElementById('root')).render(<Root />);
