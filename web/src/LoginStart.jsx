import { useEffect, useState } from 'react';
import { api } from './api.js';
import { SettingsSection, SettingSwitch } from './SettingsLayout.jsx';

// Settings → App → "Start Branch Space when I log in" (see server/loginStart.js). The switch shows what the computer
// says, not what was last clicked here; turning it on or off only changes what happens at the next login.

export function LoginStartSection() {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    let live = true;
    api('/api/login-start').then((s) => live && setState(s)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);

  const change = async (on) => {
    setSaving(true);
    setError(null);
    setChanged(false);
    try {
      setState(await api('/api/login-start', { on }));
      setChanged(true);
    } catch (e) {
      setError(e.message);
      // (It may have got part of the way: show how it really stands.)
      await api('/api/login-start').then(setState).catch(() => {});
    } finally {
      setSaving(false);
    }
  };

  const on = !!state?.on;
  return (
    <SettingsSection title="Start at login" scope="For this computer">
      <SettingSwitch checked={on} disabled={!state?.supported || saving || (!on && !state.canTurnOn)} onChange={change}
              title="Start Branch Space when I log in"
              hint="Branch Space then starts by itself in the background each time you log in to this computer: no terminal stays open, and no browser window opens. Switching this on or off doesn't touch the Branch Space running now." />
      {state?.reason && <p className="muted setting-note">{state.reason}</p>}
      {error && <p className="error">{error}</p>}
      {changed && !error && (
        <p className="muted setting-note" role="status">
          {on
            ? `From your next login, Branch Space starts by itself and you find it at ${window.location.origin}.`
            : 'From your next login, Branch Space no longer starts by itself.'}
        </p>
      )}
      {state?.about && <p className="muted setting-note">{state.about}</p>}
      {state?.note && <p className="warning setting-note">{state.note}</p>}
      {on && (
        <p className="muted setting-note">
          To stop it when it runs in the background, type <code>branch-space --stop</code> in a terminal. If it ever
          doesn't start, the app log below says why.
        </p>
      )}
    </SettingsSection>
  );
}
