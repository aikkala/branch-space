import { useCallback, useEffect, useRef, useState } from 'react';

export async function api(url, body) {
  const res = await fetch(url, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

/** Repository state, kept live over a WebSocket. */
export function useLiveState() {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const timer = useRef(null);

  const refresh = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      api('/api/state')
        .then((s) => {
          setState(s);
          setError(null);
        })
        .catch((e) => setError(e.message));
    }, 60);
  }, []);

  useEffect(() => {
    refresh();
    let ws;
    let closed = false;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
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
      };
      ws.onopen = () => refresh();
      ws.onclose = () => {
        if (!closed) setTimeout(connect, 1500);
      };
    };
    connect();
    return () => {
      closed = true;
      ws?.close();
    };
  }, [refresh]);

  return { state, error, refresh };
}
