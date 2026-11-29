import { useLayoutEffect, useRef, useState } from 'react';
import { Markdown } from './Markdown.jsx';
import { outputPreview } from './jobConsole.js';
import { commandOutcome, sinceThen, sinceThenLine } from './sinceThen.js';

/**
 * "Since then, in the chat": in the branch panel's task section, what happened in the branch's chat after Claude's
 * latest task finished. A summary line, the commands run from the chat (how each went, opening to its output) and
 * Claude's latest reply, cut short. Shows nothing when the chat has been quiet since. The full conversation stays in
 * the chat itself.
 */
export function SinceThen({ chat, job }) {
  const s = sinceThen(chat, job);
  if (!s) return null;
  return (
    <div className="since-then">
      <h4>Since then, in the chat</h4>
      <p className="muted small since-line">{sinceThenLine(s)}</p>
      {s.commands.length > 0 && (
        <ul className="since-commands">
          {s.commands.map((m, i) => <ChatCommand key={m.id ?? i} m={m} />)}
        </ul>
      )}
      {s.reply && <LatestReply key={s.reply.at} text={s.reply.text} />}
    </div>
  );
}

/** A command run from the chat: the command and how it went, opening to its output. */
function ChatCommand({ m }) {
  const [all, setAll] = useState(false);
  const out = commandOutcome(m);
  const preview = outputPreview(m.output);
  const shown = all ? String(m.output ?? '').replace(/\n$/, '') : preview.text;
  const hasOutput = !!preview.text || !!m.error;
  return (
    <li className={`since-command ${out.tone}`}>
      <details>
        <summary title={hasOutput ? 'Show what it printed' : undefined}>
          <span className={`since-outcome ${out.tone}`}>{out.word}</span>
          <code className="since-command-text">{m.command}</code>
        </summary>
        <div className="console">
          <div className={`console-step${out.tone === 'failed' ? ' failed' : ''}`}>
            <pre className="console-command">$ {m.command}</pre>
            {m.error && <div className="console-label">{m.error}</div>}
            {preview.text ? (
              <>
                {preview.hidden > 0 && (
                  <button type="button" className="link console-more" onClick={() => setAll((a) => !a)}>
                    {all ? 'Show only the end' : `Show all output (${preview.count} lines)`}
                  </button>
                )}
                <pre className="console-output">{shown}</pre>
              </>
            ) : (
              <div className="console-label">
                {m.status === 'running' ? 'Nothing printed yet…' : out.tone === 'asking' || out.tone === 'off' ? 'It has not run.' : 'No output'}
              </div>
            )}
          </div>
        </div>
      </details>
    </li>
  );
}

/** Claude's latest reply in the chat, as formatted text cut to a few lines, with "Show more". */
function LatestReply({ text }) {
  const [more, setMore] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && !more) setLong(el.scrollHeight > el.clientHeight + 2);
  }, [text, more]);
  return (
    <div className="since-reply">
      <div className="muted small">Claude's latest reply:</div>
      <div ref={box} className={`summary since-reply-text${more ? '' : ' cut'}${long && !more ? ' faded' : ''}`}>
        <Markdown text={text} />
      </div>
      {(long || more) && (
        <button type="button" className="link small" onClick={() => setMore((v) => !v)}>
          {more ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
