import { useEffect, useState } from 'react';
import { dismissNewVersion, offeredVersion, onNewVersion, reloadForNewVersion } from './pageVersion.js';

/**
 * "A new version is ready – Reload": shown when the app was updated while this page stayed open and something was
 * typed into it, so it didn't reload by itself (see pageVersion.js). On every page: a project's and the start screen.
 */
export default function NewVersionBar() {
  const [build, setBuild] = useState(offeredVersion);
  useEffect(() => onNewVersion(setBuild), []);
  if (!build) return null;
  return (
    <div className="new-version-bar" role="status">
      <span>A new version is ready</span>
      <button
        className="primary"
        onClick={() => reloadForNewVersion(build)}
        title="Branch Space was updated while this page was open, so the page still runs its old code. Reloading loads the new one (text typed here and not sent yet is lost)."
      >
        Reload
      </button>
      <button className="new-version-later" onClick={dismissNewVersion} title="Keep this page as it is for now" aria-label="Later">
        ×
      </button>
    </div>
  );
}
