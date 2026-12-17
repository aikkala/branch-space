import { useState } from 'react';
import { Markdown } from './Markdown.jsx';
import { AttachedFiles } from './Attachments.jsx';
import { questionPictureFiles, questionState } from './chatQuestion.js';
import { SendKeyHint, useSendKeys } from './SendKeyHint.jsx';

/**
 * The answer box under Claude's question in the chat: a box for the answer, "Answer and carry on" and "Let Claude
 * decide". `onAnswer(answer, { decide })` sends it; Claude then carries on on the same branch, from where it stopped.
 * `blocked`: why it can't be answered just now (Claude is replying in the chat), or null.
 */
export function AnswerQuestion({ onAnswer, blocked = null }) {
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
  // (Shift+Enter, or Ctrl+Enter, answers, as a message is sent everywhere else; see SendKeyHint.jsx.)
  const keys = useSendKeys(() => {
    if (answer.trim() && !busy && !blocked) send(false)();
  });
  return (
    <div className="question-answer-box">
      <textarea
        className="question-answer"
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        placeholder="Your answer…"
        aria-label="Your answer to Claude"
        onKeyDown={keys.onKeyDown}
      />
      <SendKeyHint does="answers" nudge={keys.nudge && !!answer} />
      {error && <div className="error small">{error}</div>}
      {blocked && <div className="muted small">{blocked}</div>}
      <div className="question-buttons">
        <button onClick={send(true)} disabled={!!busy || !!blocked} title="Claude picks what it thinks is best, says what it chose, and carries on">
          {busy === 'decide' ? 'Sending…' : 'Let Claude decide'}
        </button>
        <button className="primary" onClick={send(false)} disabled={!!busy || !!blocked || !answer.trim()} title="Send this answer: Claude carries on with the work from where it stopped">
          {busy === 'send' ? 'Sending…' : 'Answer and carry on'}
        </button>
      </div>
    </div>
  );
}

/**
 * A question Claude stopped its work to ask, as a message in the branch's chat: the question, its pictures (click
 * to see them bigger), and, while Claude waits, the answer box; once answered, the answer. `job` is the branch's
 * job (to know whether Claude still waits), `blocked` why it can't be answered just now.
 */
export function QuestionMessage({ m, job, branch, onAnswer, blocked = null, id }) {
  const state = questionState(m, job);
  return (
    <div className={`msg question${state.open ? ' open' : ''}`} id={id}>
      <span className="msg-question-label">{state.open ? 'Claude stopped to ask you' : 'Claude asked you'}</span>
      <Markdown text={m.text} />
      <AttachedFiles attachments={questionPictureFiles(branch, m.pictures)} className="msg-attached question-pictures" />
      {state.open ? (
        <>
          <p className="muted small question-help">
            The work so far is kept. You can ask Claude about this in the chat below first: that doesn't count as your
            answer. The work carries on only when you press <b>Answer and carry on</b> or <b>Let Claude decide</b>.
          </p>
          {onAnswer && <AnswerQuestion key={m.askedAt ?? m.at} onAnswer={onAnswer} blocked={blocked} />}
        </>
      ) : state.answered ? (
        <p className="question-given small">{state.decided ? <i>You let Claude decide.</i> : <>You answered: {state.answer}</>}</p>
      ) : (
        <p className="muted small">Claude isn't waiting for this answer any more.</p>
      )}
    </div>
  );
}

/** The questions Claude asked earlier on this task, with the answers it got. */
export function EarlierQuestions({ questions, branch }) {
  if (!questions?.length) return null;
  return (
    <details className="earlier-questions">
      <summary>{questions.length === 1 ? 'Claude asked one question earlier' : `Claude asked ${questions.length} questions earlier`}</summary>
      {questions.map((q, i) => (
        <div key={i} className="earlier-question">
          <p className="question-text">{q.question}</p>
          {branch && <AttachedFiles attachments={questionPictureFiles(branch, q.pictures)} className="question-pictures" />}
          <p className="small">{q.decided ? <i>You let Claude decide.</i> : <>You answered: {q.answer}</>}</p>
        </div>
      ))}
    </details>
  );
}
