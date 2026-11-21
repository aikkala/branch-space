import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import Launcher from './Launcher.jsx';
import { serverMode } from './api.js';
import './styles.css';

// The same page serves the start screen and an open project; ask the server which one it is showing.
function Root() {
  const [mode, setMode] = useState(null);
  useEffect(() => {
    serverMode().then((h) => setMode(h?.mode ?? 'project'));
  }, []);
  if (!mode) return <div className="splash">Starting Branch Space…</div>;
  return mode === 'launcher' ? <Launcher /> : <App />;
}

createRoot(document.getElementById('root')).render(<Root />);
