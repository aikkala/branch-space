import { useEffect, useState } from 'react';
import { api, projectIdFromPath } from './api.js';
import {
  OPEN_PLACE_EVENT,
  claimDelay,
  claimNotification,
  clickAction,
  loadBrowserOn,
  notificationOptions,
  placeUrl,
  saveBrowserOn,
} from './notifications.js';

// Notifications, so the person doesn't have to keep the Branch Space tab in view: the browser's own notifications,
// shown by one open Branch Space page for every open project (useBrowserNotifications), and the Settings section
// that switches them on, picks the events, and sets up phone alerts sent by the server (see server/notify.js).

const supported = () => typeof window !== 'undefined' && 'Notification' in window;

/**
 * Listens for notifications from the server on every Branch Space page (a project's page or the start screen) and,
 * when they are switched on in this browser, shows each with the browser's own notification, once even with several
 * tabs open. Clicking one brings the tab forward and opens the right place.
 */
export function useBrowserNotifications() {
  useEffect(() => {
    if (!supported() || typeof EventSource === 'undefined') return undefined;
    const here = projectIdFromPath();
    const stream = new EventSource('/api/notifications/stream');
    const timers = new Set();
    stream.onmessage = (e) => {
      let n;
      try {
        n = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!n?.id || !loadBrowserOn() || Notification.permission !== 'granted') return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (!claimNotification(n.id)) return; // another tab shows it
        const { title, ...options } = notificationOptions(n);
        let shown;
        try {
          shown = new Notification(title, options);
        } catch {
          return; // e.g. a phone browser that only shows notifications from a service worker
        }
        shown.onclick = () => {
          window.focus();
          shown.close();
          openFrom(n, here);
        };
      }, claimDelay(n, here));
      timers.add(timer);
    };
    return () => {
      stream.close();
      for (const t of timers) clearTimeout(t);
    };
  }, []);
}

/** Clicking notification `n` on the page showing `here`: open its place here, or its project's page. */
function openFrom(n, here) {
  const action = clickAction(n, here);
  if (action === 'here') {
    if (n.open) window.dispatchEvent(new CustomEvent(OPEN_PLACE_EVENT, { detail: n.open }));
  } else if (action === 'go') {
    window.location.href = placeUrl(n.project.id, n.open);
  } else if (action === 'open') {
    const tab = window.open(placeUrl(n.project.id, n.open), `branch-space-${n.project.id}`);
    if (!tab) window.location.href = placeUrl(n.project.id, n.open);
  }
}

/**
 * Settings' "Notifications" part, for all projects: browser notifications (on or off in this browser, asking the
 * browser's permission when switched on), which events to be told about, and phone alerts to an ntfy.sh topic (or a
 * similar push service) with a "Send a test" button. `Section` and `Switch` are Settings' card and on/off row.
 */
export function NotificationsSection({ Section, Switch }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [browserOn, setBrowserOn] = useState(() => loadBrowserOn() && supported() && Notification.permission === 'granted');
  const [browserNote, setBrowserNote] = useState(null);
  const [url, setUrl] = useState(null); // the phone address being typed, until saved
  const [testing, setTesting] = useState(false);
  const [testNote, setTestNote] = useState(null);

  useEffect(() => {
    let live = true;
    api('/api/notifications').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);

  const save = async (changes) => {
    setSaving(true);
    setError(null);
    try {
      setData(await api('/api/notifications', changes));
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const switchBrowser = async (on) => {
    setBrowserNote(null);
    if (!on) {
      saveBrowserOn(false);
      setBrowserOn(false);
      return;
    }
    if (!supported()) {
      setBrowserNote("This browser can't show notifications.");
      return;
    }
    let permission = Notification.permission;
    if (permission === 'default') {
      try {
        permission = await Notification.requestPermission();
      } catch {
        permission = Notification.permission;
      }
    }
    if (permission !== 'granted') {
      setBrowserNote(permission === 'denied'
        ? 'The browser is set to block notifications from Branch Space. Allow them in the browser\'s site settings (the icon left of the address), then switch this on again.'
        : 'The browser didn\'t allow notifications. Switch this on again and choose “Allow”.');
      return;
    }
    saveBrowserOn(true);
    setBrowserOn(true);
  };

  const showSample = () => {
    try {
      new Notification('Branch Space', { body: 'This is how notifications look. They come while any Branch Space tab is open.', tag: 'branch-space-sample' });
    } catch {
      setBrowserNote("This browser can't show notifications from a page.");
    }
  };

  const typed = url ?? data?.settings.phone.url ?? '';
  const saveUrl = async () => {
    if (url == null || url.trim() === data.settings.phone.url) return setUrl(null);
    if (await save({ phone: { url } })) setUrl(null);
  };
  const sendTest = async () => {
    setTesting(true);
    setTestNote(null);
    setError(null);
    try {
      await api('/api/notifications/test', { url: typed });
      setTestNote('Sent. It should arrive on your phone in a few seconds.');
    } catch (e) {
      setError(e.message);
    } finally {
      setTesting(false);
    }
  };
  const phone = data?.settings.phone;

  return (
    <Section title="Notifications" scope="Saved for all projects">
      <p className="muted">
        Get told when Claude needs you or something has happened, in every open project, so you don't have to keep this tab in view.
      </p>
      <Switch checked={browserOn} onChange={switchBrowser}
              title="Browser notifications (this browser)"
              hint="Shown by your computer while any Branch Space tab is open, even in the background. Clicking one takes you to the right place, such as the branch's chat for a question." />
      {browserOn && (
        <div className="setting-row">
          <p className="muted">Want to see one?</p>
          <button onClick={showSample}>Show a sample</button>
        </div>
      )}
      {browserNote && <p className="error">{browserNote}</p>}

      <div className="notify-phone">
        <Switch checked={!!phone?.on} onChange={(on) => save({ phone: { on, ...(url != null ? { url } : {}) } }).then((ok) => ok && setUrl(null))}
                title="Phone alerts"
                hint="Sent by Branch Space itself, so they come even when no tab is open (as long as Branch Space runs)." />
        <div className="setting-row notify-phone-url">
          <input type="url" className="plain" placeholder="https://ntfy.sh/your-own-topic" value={typed} disabled={!data || saving}
                 aria-label="Address to send phone alerts to"
                 onChange={(e) => setUrl(e.target.value)} onBlur={saveUrl}
                 onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          <button onClick={sendTest} disabled={testing || !typed.trim()}>
            {testing ? 'Sending…' : 'Send a test'}
          </button>
        </div>
        <p className="muted setting-note">
          Install the free ntfy app on your phone, subscribe to a topic with a name only you would guess, and enter its
          address here (for example https://ntfy.sh/ followed by that name). Each alert is one short line: the
          project's name, the task's title and what happened. No code or file contents are ever sent, but anyone who
          knows the topic's name can read the alerts.
        </p>
        {testNote && <p className="muted setting-note">{testNote}</p>}
        {phone?.on && data?.lastPhoneError && <p className="error">The last alert couldn't be sent: {data.lastPhoneError}</p>}
      </div>

      <p className="notify-events-heading"><strong>Tell me when</strong></p>
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="notify-events">
          {data.events.map((e) => (
            <label key={e.id} className="check notify-event">
              <input type="checkbox" checked={!!data.settings.events[e.id]} disabled={saving}
                     onChange={(ev) => save({ events: { [e.id]: ev.target.checked } })} />
              <span>
                <strong>{e.name}</strong>
                <span className="muted"> {e.hint}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </Section>
  );
}
