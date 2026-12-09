import { useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { REAL_PROJECTS_NOTE, TEST_COPY_NOTE, barCopies, barText, firstParagraph, testCopyOf, testCopyUrl } from './testCopy.js';

// "Try in a test copy": a branch of the customised copy of Branch Space runs as a separate Branch Space, in a new
// tab, while the person's own one keeps running (see server/testCopy.js). The branch's panel starts it; the top bar
// shows every test copy that runs (on every project's page), with a way to open and stop it.

/** Open `url` in the tab `tab` (opened before, while the click still counted), or in a new one. */
function openIn(tab, url) {
  if (tab && !tab.closed) {
    tab.opener = null;
    tab.location.href = url;
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

/**
 * Starting, opening and stopping test copies from anywhere on the page: { start(branch), open(copy), askStop(copy),
 * starting, dialog }. Render `dialog` somewhere.
 */
export function useTestCopies({ toast }) {
  const [starting, setStarting] = useState(null); // the branch whose test copy is being asked for
  const [stopping, setStopping] = useState(null); // the test copy the "Stop it?" question is about

  const start = async (branch) => {
    // The tab is opened now: once the test copy is ready (which can take a minute), the browser would block it.
    const tab = window.open('', '_blank');
    try {
      tab?.document.write('<title>Test copy of Branch Space</title><p style="font-family: sans-serif">Getting the test copy of Branch Space ready…</p>');
    } catch {
      /* fine: it only says what is going on */
    }
    setStarting(branch);
    try {
      const res = await api('/api/test-copy', { branch });
      openIn(tab, testCopyUrl(res.testCopy.port));
    } catch (err) {
      tab?.close();
      toast(`Couldn't start a test copy of ${branch}: ${firstParagraph(err.message)}`, 'error');
    } finally {
      setStarting(null);
    }
  };

  const open = (copy) => window.open(testCopyUrl(copy.port), '_blank', 'noopener');

  const dialog = stopping && (
    <StopTestCopy
      copy={stopping}
      onCancel={() => setStopping(null)}
      onStop={async (removeData) => {
        try {
          const res = await api('/api/test-copy/stop', { branch: stopping.branch, removeData });
          setStopping(null);
          if (res.stopped || res.removed) {
            toast(res.removed ? `The test copy of ${stopping.branch} is stopped and what it saved is deleted.` : `The test copy of ${stopping.branch} is stopped.`);
          }
        } catch (err) {
          toast(`Couldn't stop the test copy: ${err.message}`, 'error');
        }
      }}
    />
  );
  return { start, open, askStop: setStopping, starting, dialog };
}

/** Stopping a test copy (or removing one that stopped or didn't start), and whether to delete what it saved. */
function StopTestCopy({ copy, onCancel, onStop }) {
  const [busy, setBusy] = useState(false);
  const act = (removeData) => async () => {
    setBusy(true);
    await onStop(removeData);
    setBusy(false);
  };
  const running = copy.status === 'running' || copy.status === 'preparing';
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>{running ? `Stop the test copy of ${copy.branch}?` : copy.status === 'failed' ? `The test copy of ${copy.branch} didn't start` : `The test copy of ${copy.branch} has stopped`}</h2>
      {copy.status === 'failed' && copy.error && <pre className="test-copy-error">{copy.error}</pre>}
      {running && <p>Its tab stops working. Your own Branch Space isn't affected.</p>}
      <p>
        What it saved (its settings, task lists and Claude's working copies) is in its own folder. Keep the folder to start
        the test copy again with them, or delete it:
      </p>
      <p><code>{copy.folder}</code></p>
      <p className="muted small">Deleting it doesn't touch your projects: branches it made there stay.</p>
      <div className="actions">
        <button onClick={onCancel} disabled={busy}>Cancel</button>
        <button onClick={act(false)} disabled={busy}>{running ? 'Stop it' : 'Keep it'}</button>
        <button className="warning" onClick={act(true)} disabled={busy}>{running ? 'Stop it and delete its folder' : 'Delete its folder'}</button>
      </div>
    </Modal>
  );
}

/**
 * In a branch's panel of the customised copy: "Try in a test copy", or how the test copy of that branch is doing.
 * `actions` comes from useTestCopies.
 */
export function TestCopyChoice({ branch, state, running, actions }) {
  const copy = testCopyOf(state.testCopies, branch);
  if (copy?.status === 'preparing' || actions.starting === branch) {
    return <p className="run-from-here"><span className="spinner" /> Getting a test copy of this branch ready{copy?.step ? `: ${copy.step.toLowerCase()}` : ''}…</p>;
  }
  if (copy?.status === 'running') {
    return (
      <>
        <p className="run-from-here">A test copy of this branch is running.</p>
        <div className="try-row">
          <button onClick={() => actions.open(copy)} title="Open the test copy in a new tab">Open it ↗</button>
          <button onClick={() => actions.askStop(copy)} title="Stop the test copy (and, if you like, delete what it saved)">Stop it</button>
        </div>
      </>
    );
  }
  return (
    <>
      <button
        className="wide"
        onClick={() => actions.start(branch)}
        disabled={running || !!actions.starting}
        title={running ? 'Wait for Claude to finish this branch first'
          : 'Run this branch as a separate Branch Space, from its own folder, and open it in a new tab. Your Branch Space keeps running as it is. ' + REAL_PROJECTS_NOTE}
      >
        Try in a test copy
      </button>
      <p className="muted small try-note">{TEST_COPY_NOTE}</p>
      {copy?.status === 'failed' && (
        <p className="small try-note">
          The last test copy didn't start. <button className="link" onClick={() => actions.askStop(copy)}>Why?</button>
        </p>
      )}
      {copy?.status === 'stopped' && (
        <p className="muted small try-note">
          An earlier test copy of this branch stopped; what it saved is kept.{' '}
          <button className="link" onClick={() => actions.askStop(copy)}>Delete it…</button>
        </p>
      )}
    </>
  );
}

/** The top bar: each test copy starting, running or that didn't start, with Open and Stop. Nothing when there are none. */
export function TestCopiesBar({ copies, actions }) {
  const shown = barCopies(copies);
  if (!shown.length) return null;
  return (
    <>
      {shown.map((copy) => {
        const { text, title } = barText(copy);
        if (copy.status === 'preparing') {
          return <button key={copy.branch} className="fit test-copy-bar" disabled title={title}><span className="spinner" />{text}</button>;
        }
        if (copy.status === 'failed') {
          return <button key={copy.branch} className="fit test-copy-bar failed" onClick={() => actions.askStop(copy)} title={title}>{text}</button>;
        }
        return (
          <span key={copy.branch} className="test-copy-pair">
            <button className="fit test-copy-bar" onClick={() => actions.open(copy)} title={title}>{text} ↗</button>
            <button className="fit" onClick={() => actions.askStop(copy)} title="Stop the test copy (and, if you like, delete what it saved)">Stop</button>
          </span>
        );
      })}
    </>
  );
}
