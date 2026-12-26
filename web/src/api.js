import { useCallback, useEffect, useRef, useState } from 'react';
import { failedRequestMessage } from './appLog.js';
import { withTab, withoutTab } from './consoleTabs.js';
import { reloadOrder, withUpdate } from './liveOrder.js';
import { notePageBuild, PAGE_HEADER } from './pageVersion.js';

/** The project this page shows (pages for a project are at /p/<id>/), or null on the start screen. */
export const projectIdFromPath = (pathname = window.location.pathname) => {
  const m = pathname.match(/^\/p\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : null;
};
const currentProject = typeof window === 'undefined' ? null : projectIdFromPath();

/** The page for a project (or the start screen, for null). */
export const projectPage = (id) => (id ? `/p/${encodeURIComponent(id)}/` : '/');

// Requests that are about the whole app, not one project.
const APP_WIDE = /^\/api\/(hello|launcher|projects|update|report|models|chat-settings|notifications|leftover|accounts|log|login|login-start|public-url|github-login|claude-login)(\/|\?|$)/;
// Already addressed to one project (/api/p/<id>/…): left as it is.
const PROJECT_SCOPED = /^\/api\/p\/[^/?]+(\/|\?|$)/;

/** Requests for this page's project go to /api/p/<id>/…; the rest are app-wide. */
export function apiUrl(url, project = currentProject) {
  if (!project || !url.startsWith('/api/') || APP_WIDE.test(url) || PROJECT_SCOPED.test(url)) return url;
  return `/api/p/${encodeURIComponent(project)}/${url.slice(5)}`;
}

/**
 * The server wants its login token (see server/loginToken.js), as when it was changed while the page was open, or the
 * page was opened in a browser that doesn't have it yet: go to the login page, which comes back here after.
 */
let toLogin = false;
function goToLogin() {
  if (toLogin || typeof window === 'undefined') return;
  toLogin = true;
  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.location.assign(`/api/login?back=${encodeURIComponent(here)}`);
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
  // The page build the server serves: after an update, this page reloads or offers to (see pageVersion.js).
  notePageBuild(res.headers.get(PAGE_HEADER));
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.login) goToLogin();
  if (!res.ok) {
    const err = new Error(failedRequestMessage(res.status, res.statusText, data));
    err.notOpen = !!data.notOpen;
    // (e.g. 'unsaved-changes', with `data.unsaved`: a move refused for the project folder's unsaved edits.)
    err.code = data.code ?? null;
    err.data = data;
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
  if (res.status === 401 && data.login) goToLogin();
  if (!res.ok) throw new Error(data.error || (res.status === 413 ? 'That file is too big' : `${res.status} ${res.statusText}`));
  return data.attachment;
}

/** The address to show or open an attached file at. */
export const attachmentUrl = (a) => apiUrl(`/api/attachments/${encodeURIComponent(a.id)}`);

/** The window event that carries Claude's log while building a branch (and its live output) to the branch panel (BuildSteps.jsx). */
export const CONSOLE_EVENT = 'branch-space:console';
/** What a job (a command approved in a chat) printed next: { id, at, data } (see JobOutput in JobCard.jsx). */
export const JOB_OUTPUT_EVENT = 'branch-space:job-output';
// How model picks hold up changed (see server/modelOutcomes.js): useModelOutcomes loads the numbers again.
export const MODEL_OUTCOMES_EVENT = 'branch-space:model-outcomes';

/** The list of jobs `list` with `job` added or changed (newest first). */
export function withJob(list = [], job) {
  const rest = list.filter((j) => j.id !== job.id);
  return [job, ...rest].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
}

/** The files Claude made for the person (see MadeCard.jsx) with `d` added or changed, in the order they were first asked for. */
export const withMade = (list = [], d) => [...(list ?? []).filter((x) => x.id !== d.id), d].sort((a, b) => a.n - b.n);

/** Repository state, kept live over a WebSocket. */
export function useLiveState() {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [closed, setClosed] = useState(false); // the project was closed (maybe in another tab)
  // The computer's memory, CPU and graphics card, sent every few seconds (kept apart so reloading the state keeps them).
  const [resources, setResources] = useState(null);
  const timer = useRef(null);
  const reopened = useRef(false);

  // Reloads the state a moment from now. Returns a promise that settles once a state newer than the call is shown,
  // so a button can stay locked until the page really shows what its click did (not just until the server answered).
  // Reloads can overlap: one already on its way doesn't let the caller go, and an older answer never replaces a
  // newer one (see reloadOrder in liveOrder.js).
  const order = useRef(null);
  if (!order.current) order.current = reloadOrder();
  const refresh = useCallback(() => {
    clearTimeout(timer.current);
    const done = order.current.wait();
    timer.current = setTimeout(() => {
      const n = order.current.start();
      api('/api/state')
        .then((s) => {
          if (!order.current.answered(n)) return; // a newer state is shown already
          setState(s);
          setError(null);
          setClosed(false);
        })
        .catch(async (e) => {
          // The project isn't open (for example the app restarted): open it again, once.
          if (e.notOpen && !reopened.current) {
            reopened.current = true;
            try {
              await api('/api/projects/reopen', { id: currentProject });
              refresh(); // the waiting callers are let go by this newer reload
              return;
            } catch (err) {
              setError(err.message);
              setClosed(true);
              order.current.failed(n);
              return;
            }
          }
          // No answer (for example the app is restarting): the state stays as it is, so "Restarting…" stays shown.
          if (e.notOpen) setClosed(true);
          setError(e.message);
          order.current.failed(n);
        });
    }, 60);
    return done;
  }, []);

  // The server answered a request about updating the app (or switching versions) with the update's state: show it at
  // once (the buttons say "Restarting…" or "Waiting for Claude…" straight away, even if the server goes away for the
  // restart), then reload the rest. Reloads already on their way can't bring the older state back.
  const showUpdate = useCallback((reply) => {
    if (reply?.update) {
      order.current.shownLocally();
      setState((s) => withUpdate(s, reply));
    }
    return refresh();
  }, [refresh]);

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
        // Files Claude makes for the person: a run started, what Claude does now, how it ended; or they were removed.
        if (msg.type === 'made') setState((s) => (s ? { ...s, made: withMade(s.made, msg.made) } : s));
        if (msg.type === 'madeGone') setState((s) => (s ? { ...s, made: (s.made ?? []).filter((d) => d.id !== msg.id) } : s));
        if (msg.type === 'chatJobOutput') window.dispatchEvent(new CustomEvent(JOB_OUTPUT_EVENT, { detail: msg }));
        if (msg.type === 'modelOutcomes') window.dispatchEvent(new CustomEvent(MODEL_OUTCOMES_EVENT));
        // A Console tab was opened, got a new run, was renamed, closed or opened again, or went for good.
        if (msg.type === 'consoleTab') setState((s) => (s ? { ...s, consoleTabs: withTab(s.consoleTabs, msg.tab), consoleOrder: msg.order ?? s.consoleOrder } : s));
        // (`consoleGone`: the ones that went since the state was loaded; the next load's `consoleLast` covers them, see tabState.)
        if (msg.type === 'consoleTabGone') setState((s) => (s ? { ...s, consoleTabs: withoutTab(s.consoleTabs, msg.id), consoleGone: [...(s.consoleGone ?? []), msg.id], consoleOrder: msg.order ?? s.consoleOrder } : s));
        // The person moved a Console tab, here or on another open page.
        if (msg.type === 'consoleOrder') setState((s) => (s ? { ...s, consoleOrder: msg.order } : s));
        if (msg.type === 'suggestions') setIdeas(msg.entry);
        if (msg.type === 'chat') setChat(msg.branch, msg.chat);
        if (msg.type === 'chats') setSomeChats(msg.chats);
        if (msg.type === 'chatArchive') setChatArchive(msg.archive);
        if (msg.type === 'chatSettings') setState((s) => (s ? { ...s, chatSettings: msg.settings } : s));
        // (Settings → Project → Job slots changed, here or on another page.)
        if (msg.type === 'jobSlots') setState((s) => (s ? { ...s, jobSlots: msg.slots } : s));
        // ("Pause the queue" / "Resume the queue", here or on another page.)
        if (msg.type === 'queuePaused') setState((s) => (s ? { ...s, queuePaused: msg.paused } : s));
        if (msg.type === 'tasks') setTasks(msg.tasks);
        if (msg.type === 'review') setState((s) => (s ? { ...s, reviews: { ...s.reviews, [msg.entry.number]: msg.entry } } : s));
        if (msg.type === 'projects') setState((s) => (s ? { ...s, projects: msg.projects } : s));
        if (msg.type === 'resources') setResources(msg.resources);
        // (Its Claude account was signed in or out, or its sign-in ends at another time.)
        if (msg.type === 'account') setState((s) => (s ? { ...s, account: msg.account } : s));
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

  return { state, error, closed, resources, refresh, showUpdate, setIdeas, setChat, setSomeChats, setChatArchive, setTasks };
}
