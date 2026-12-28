import { useEffect, useState } from 'react';
import { api } from './api.js';
import { SettingsSection, SettingRow, SettingSwitch } from './SettingsLayout.jsx';

// Settings' "Use leftover Claude allowance" part (see server/leftover.js): off until switched on; then autopilot
// starts by itself in the ticked projects when part of Claude's 5-hour or weekly allowance would otherwise go unused
// before it starts over. Kept for the whole app.

const hoursText = (h) => (h === 0.5 ? '30 minutes' : h === 1 ? '1 hour' : h === 1.5 ? '1½ hours' : `${h} hours`);

export function LeftoverSection() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    api('/api/leftover').then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);

  const save = async (changes) => {
    setSaving(true);
    setError(null);
    try {
      setData(await api('/api/leftover', changes));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const s = data?.settings;
  const apiKey = !!data?.apiKey;
  const off = !s?.on || apiKey;
  const ticked = new Set(s?.projects ?? []);

  return (
    <SettingsSection title="Use leftover Claude allowance" scope="Saved for all projects"
                     note="Your Claude plan gives a 5-hour and a weekly allowance; with this on, autopilot starts by itself in the projects you tick when one would otherwise go unused."
                     noteTitle={"What you don't use is lost when an allowance starts over. Branch Space watches them (as in the “Claude usage” button at "
                       + 'the top) and, shortly before one starts over with a good part of it still unused, starts autopilot on the waiting tasks of the projects you tick below.'}>
      <p className="small warning"
         title="Autopilot follows its usual choices in each project (how many tasks at once, putting finished work together on one new branch, planning the order first). It never merges into the main line or sends anything to GitHub by itself.">
        Claude will then work without anyone watching; you look at the work when you are back.
      </p>
      {apiKey && (
        <p className="error">
          Not available here: Claude uses an API key, so there is no 5-hour or weekly allowance for Branch Space to
          follow.
        </p>
      )}
      <SettingSwitch checked={!!s?.on && !apiKey} disabled={!data || saving || apiKey} onChange={(on) => save({ on })}
                     title="Use leftover Claude allowance"
                     hint="Off until you switch it on. You can stop autopilot any time with Stop autopilot in the task list." />
      {s && (
        <fieldset className="leftover-options" disabled={off || saving}>
          <SettingRow label name="Starts over within" hint="Start when an allowance starts over this soon…">
            <select className="plain-select" value={s.withinHours} aria-label="How soon it starts over"
                    onChange={(e) => save({ withinHours: Number(e.target.value) })}>
              {data.choices.withinHours.map((h) => <option key={h} value={h}>{hoursText(h)}</option>)}
            </select>
          </SettingRow>
          <SettingRow label name="Still unused" hint="…and at least this much of it is still unused.">
            <select className="plain-select" value={s.minUnused} aria-label="How much of it is unused"
                    onChange={(e) => save({ minUnused: Number(e.target.value) })}>
              {data.choices.minUnused.map((p) => <option key={p} value={p}>{p}%</option>)}
            </select>
          </SettingRow>
          <p className="muted setting-note">
            Branch Space only knows what Claude said the last time it worked here, so use from elsewhere since then (the
            Claude app, for example) isn't counted. It doesn't start when the other allowance is itself nearly used up,
            or when Claude's usage limit is reached. Once started for an allowance, it doesn't start again until that
            allowance has started over, even if you stop it.
          </p>
          <SettingRow name="Projects it may run in"
                      hint={s.on && !ticked.size ? 'Tick at least one project, or nothing happens.' : 'Autopilot starts only in the ticked projects.'}
                      hintClass={s.on && !ticked.size ? 'warning' : 'muted'}>
            {data.projects.length ? (
              <span className="leftover-projects">
                {data.projects.map((p) => (
                  <label key={p.path} className="check" title={p.path}>
                    <input type="checkbox" checked={ticked.has(p.path)}
                           onChange={(e) => save({ project: { path: p.path, on: e.target.checked } })} />
                    <span>{p.name}{!p.open && <span className="muted"> (not open now: Branch Space opens it when it is time)</span>}</span>
                  </label>
                ))}
              </span>
            ) : (
              <span className="muted">No projects yet.</span>
            )}
          </SettingRow>
          <SettingRow name="Only at certain hours" hint="For example only at night, between 22:00 and 07:00, when you aren't using Claude yourself.">
            <label className="check leftover-hours-on">
              <input type="checkbox" checked={s.hours.on} onChange={(e) => save({ hours: { on: e.target.checked } })} />
              {' '}Only between
            </label>
            <span className="leftover-hours">
              <input type="time" className="plain" value={s.hours.from} aria-label="From" disabled={!s.hours.on}
                     onChange={(e) => e.target.value && save({ hours: { from: e.target.value } })} />
              <span className="muted">and</span>
              <input type="time" className="plain" value={s.hours.to} aria-label="Until" disabled={!s.hours.on}
                     onChange={(e) => e.target.value && save({ hours: { to: e.target.value } })} />
            </span>
          </SettingRow>
        </fieldset>
      )}
      {data?.lastStarts?.length > 0 && (
        <div className="muted setting-note">
          <strong>Started lately</strong>
          {data.lastStarts.map((x) => (
            <p key={`${x.folder}-${x.at}`}>{new Date(x.at).toLocaleString()} · {x.name}: {x.text}</p>
          ))}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </SettingsSection>
  );
}
