import { useCallback, useEffect, useRef, useState } from 'react';
import { failedRequestMessage } from './appLog.js';
import { withTab, withoutTab } from './consoleTabs.js';

/** The project this page shows (pages for a project are at /p/<id>/), or null on the start screen. */
export const projectIdFromPath = (pathname = window.location.pathname) => {
  const m = pathname.match(/^\/p\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : null;
};
const currentProject = typeof window === 'undefined' ? null : projectIdFromPath();

/** The page for a project (or the start screen, for null). */
export const projectPage = (id) => (id ? `/p/${encodeURIComponent(id)}/` : '/');

// Requests that are about the whole app, not one project.
const APP_WIDE = /^\/api\/(hello|launcher|projects|update|report|models|chat-settings|notifications|leftover|accounts|log|p\/)(\/|\?|$)/;

/** Requests for this page's project go to /api/p/<id>/…; the rest are app-wide. */
export function apiUrl(url, project = currentProject) {
  if (!project || !url.startsWith('/api/') || APP_WIDE.test(url)) return url;
  return `/api/p/${encodeURIComponent(project)}/${url.slice(5)}`;
}

export async function api(url, body) {
  let res;
  try {
    res = await fetch(apiUrl(url), body === undefined ? undefined : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    // No answer at all (the app isn't running, or is restarting).
    throw new Error(failedRequestMessage(0, 'no answer'));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(failedRequestMessage(res.status, res.statusText, data));
    err.notOpen = !!data.notOpen;
    throw err;
  }
  return data;
}

/**
 * Send a file the person attached (to a task or chat message) to the server, which keeps it. Resolves with its
 * record { id, name, size, type }, to send along with the task or message. `name`: the name to keep it under.
 */
export async function uploadAttachment(file, name = file.name) {
  const query = `name=${encodeURIComponent(name)}&type=${encodeURIComponent(file.type || '')}`;
  const res = await fetch(apiUrl(`/api/attachments?${query}`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || (res.status === 413 ? 'That file is too big' : `${res.status} ${res.statusText}`));
  return data.attachment;
}

/** The address to show or open an attached file at. */
export const attachmentUrl = (a) => apiUrl(`/api/attachments/${encodeURIComponent(a.id)}`);

/** The window event that carries Claude's steps while building a branch (and their live output) to the branch panel (BuildSteps.jsx). */
export const CONSOLE_EVENT = 'branch-space:console';
/** What a job (a command approved in a chat) printed next: { id, at, data } (see JobOutput in JobCard.jsx). */
export const JOB_OUTPUT_EVENT = 'branch-space:job-output';

/** The list of jobs `list` with `job` added or changed (newest first). */
export function withJob(list = [], job) {
  const rest = list.filter((j) => j.id !== job.id);
  return [job, ...rest].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
}

/** Repository state, kept live over a WebSocket. */
export function useLiveState() {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [closed, setClosed] = useState(false); // the project was closed (maybe in another tab)
  const timer = useRef(null);
  const reopened = useRef(false);

  // Reloads the state a moment from now. Returns a promise that settles once the new state is shown, so a button
  // can stay locked until the page really shows what its click did (not just until the server answered).
  const waiters = useRef([]);
  const refresh = useCallback(() => {
    clearTimeout(timer.current);
    const done = new Promise((resolve) => waiters.current.push(resolve));
    timer.current = setTimeout(() => {
      const release = () => {
        const list = waiters.current;
        waiters.current = [];
        list.forEach((r) => r());
      };
      api('/api/state')
        .then((s) => {
          setState(s);
          setError(null);
          setClosed(false);
          release();
        })
        .catch(async (e) => {
          // The project isn't open (for example the app restarted): open it again, once.
          if (e.notOpen && !reopened.current) {
            reopened.current = true;
            try {
              await api('/api/projects/reopen', { id: currentProject });
              refresh(); // the waiting callers are released by this newer reload
              return;
            } catch (err) {
              setError(err.message);
              setClosed(true);
              release();
              return;
            }
          }
          if (e.notOpen) setClosed(true);
          setError(e.message);
          release();
        });
    }, 60);
    return done;
  }, []);

  // Claude's ideas for one branch changed (from the WebSocket or an API reply).
  const setIdeas = useCallback((entry) => {
    setState((s) => (s ? { ...s, suggestions: { ...s.suggestions, [entry.branch]: entry } } : s));
  }, []);

  // The chat with Claude about one branch changed.
  const setChat = useCallback((branch, chat) => {
    setState((s) => (s ? { ...s, chats: { ...s.chats, [branch]: chat } } : s));
  }, []);

  // Several chats changed at once (e.g. the old ones were closed together).
  const setSomeChats = useCallback((views) => {
    setState((s) => (s ? { ...s, chats: { ...s.chats, ...views } } : s));
  }, []);

  // The list of closed chats changed.
  const setChatArchive = useCallback((archive) => {
    setState((s) => (s ? { ...s, chatArchive: archive } : s));
  }, []);

  // The task list changed.
  const setTasks = useCallback((tasks) => {
    setState((s) => (s ? { ...s, tasks } : s));
  }, []);

  useEffect(() => {
    refresh();
    let ws;
    let stopped = false;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/${encodeURIComponent(currentProject)}`);
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'graph') refresh();
        if (msg.type === 'job') {
          setState((s) => {
            if (!s) return s;
            const prev = s.jobs[msg.job.branch];
            if (prev && prev.status !== msg.job.status) refresh();
            return { ...s, jobs: { ...s.jobs, [msg.job.branch]: msg.job } };
          });
        }
        // The branch panel's steps of Claude's (see BuildSteps.jsx) listen for them themselves: they don't go into the state.
        if (msg.type === 'console') window.dispatchEvent(new CustomEvent(CONSOLE_EVENT, { detail: msg }));
        // A job started, asks for a password, is stopping or ended (its card or Console tab shows it), or printed more
        // (only its card or tab listens: it doesn't go into the state).
        if (msg.type === 'chatJob') setState((s) => (s ? { ...s, chatJobs: withJob(s.chatJobs, msg.job) } : s));
        if (msg.type === 'chatJobGone') setState((s) => (s ? { ...s, chatJobs: (s.chatJobs ?? []).filter((j) => j.id !== msg.id) } : s));
        if (msg.type === 'chatJobOutput') window.dispatchEvent(new CustomEvent(JOB_OUTPUT_EVENT, { detail: msg }));
        // A Console tab was opened, got a new run, was renamed, closed or opened again, or went for good.
        if (msg.type === 'consoleTab') setState((s) => (s ? { ...s, consoleTabs: withTab(s.consoleTabs, msg.tab) } : s));
        if (msg.type === 'consoleTabGone') setState((s) => (s ? { ...s, consoleTabs: withoutTab(s.consoleTabs, msg.id) } : s));
        if (msg.type === 'suggestions') setIdeas(msg.entry);
        if (msg.type === 'chat') setChat(msg.branch, msg.chat);
        if (msg.type === 'chats') setSomeChats(msg.chats);
        if (msg.type === 'chatArchive') setChatArchive(msg.archive);
        if (msg.type === 'chatSettings') setState((s) => (s ? { ...s, chatSettings: msg.settings } : s));
        if (msg.type === 'tasks') setTasks(msg.tasks);
        if (msg.type === 'review') setState((s) => (s ? { ...s, reviews: { ...s.reviews, [msg.entry.number]: msg.entry } } : s));
        if (msg.type === 'projects') setState((s) => (s ? { ...s, projects: msg.projects } : s));
        if (msg.type === 'limits') setState((s) => (s ? { ...s, limits: msg.limits } : s));
        if (msg.type === 'closed') {
          stopped = true;
          setClosed(true);
        }
      };
      ws.onopen = () => refresh();
      ws.onclose = () => {
        if (stopped) return;
        // The server may have restarted; re-read the state (which opens the project again if needed) and reconnect.
        setTimeout(() => {
          if (stopped) return;
          reopened.current = false;
          refresh();
          connect();
        }, 1500);
      };
    };
    connect();
    return () => {
      stopped = true;
      ws?.close();
    };
  }, [refresh, setIdeas, setChat, setSomeChats, setChatArchive, setTasks]);

  return { state, error, closed, refresh, setIdeas, setChat, setSomeChats, setChatArchive, setTasks };
}
