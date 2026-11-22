import { useState } from 'react';

/**
 * Claude stopped its work to ask something: the question, a box for the answer, and "Let Claude decide".
 * `onAnswer(answer, { decide })` sends it; Claude then carries on on the same branch, from where it stopped.
 */
export function AnswerQuestion({ question, onAnswer, autoFocus = false }) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const send = (decide) => async () => {
    setBusy(decide ? 'decide' : 'send');
    setError(null);
    try {
      await onAnswer(decide ? '' : answer.trim(), { decide });
    } catch (err) {
      setError(err.message);
      setBusy(null);
    }
  };
  return (
    <div className="question-box">
      <p className="question-text">{question || 'Claude stopped to ask you something (see its message below).'}</p>
      <p className="muted small">
        What Claude did so far is kept. Once you answer, it carries on from where it stopped. Meanwhile it can work on
        other tasks.
      </p>
      <textarea
        className="question-answer"
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        placeholder="Your answer…"
        aria-label="Your answer to Claude"
        autoFocus={autoFocus}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && answer.trim() && !busy) send(false)();
        }}
      />
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={send(true)} disabled={!!busy} title="Claude picks what it thinks is best, says what it chose, and carries on">
          {busy === 'decide' ? '…' : 'Let Claude decide'}
        </button>
        <span className="spacer" />
        <button className="primary" onClick={send(false)} disabled={!!busy || !answer.trim()}>
          {busy === 'send' ? 'Sending…' : 'Send answer'}
        </button>
      </div>
    </div>
  );
}

/** The questions Claude asked earlier on this task, with the answers it got. */
export function EarlierQuestions({ questions }) {
  if (!questions?.length) return null;
  return (
    <details className="earlier-questions">
      <summary>{questions.length === 1 ? 'Claude asked one question earlier' : `Claude asked ${questions.length} questions earlier`}</summary>
      {questions.map((q, i) => (
        <div key={i} className="earlier-question">
          <p className="question-text">{q.question}</p>
          <p className="small">{q.decided ? <i>You let Claude decide.</i> : <>You answered: {q.answer}</>}</p>
        </div>
      ))}
    </details>
  );
}
