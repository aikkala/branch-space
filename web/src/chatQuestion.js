// Claude's questions in a branch's chat (see server/chat.js, askQuestion): whether one still waits for the answer,
// what was answered, and where its pictures are.
import { apiUrl } from './api.js';

/** When the job on a branch asked the question it waits on (older records only have when it stopped). */
const askedAtOf = (job) => job?.askedAt ?? job?.endedAt ?? null;

/**
 * The state of a question message `m` in the chat, given the branch's job: `{ open, answered, answer, decided }`.
 * `open`: Claude still waits for this answer (it can be answered from the chat). Otherwise `answered` says whether an
 * answer is known: the one kept with the message, or the one the job kept for the same question.
 */
export function questionState(m, job) {
  if (m?.answeredAt) return { open: false, answered: true, answer: m.answer ?? null, decided: !!m.decided };
  const waiting = job?.status === 'question';
  const sameQuestion = m?.askedAt == null || askedAtOf(job) == null || m.askedAt === askedAtOf(job);
  if (waiting && sameQuestion) return { open: true, answered: false, answer: null, decided: false };
  const kept = (job?.questions ?? []).find((q) => q.askedAt != null && q.askedAt === m?.askedAt);
  if (kept) return { open: false, answered: true, answer: kept.decided ? null : kept.answer, decided: !!kept.decided };
  return { open: false, answered: false, answer: null, decided: false };
}

/** The question in `messages` Claude still waits on (its index), or -1. */
export function openQuestionIndex(messages = [], job) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'question') return questionState(messages[i], job).open ? i : -1;
  }
  return -1;
}

/** A question's pictures as files to show (stored with the branch's evidence): [{ id, name, url, caption }]. */
export function questionPictureFiles(branch, pictures = []) {
  return (pictures ?? []).filter((p) => p?.name).map((p) => ({
    id: p.name,
    name: p.caption || p.name,
    url: apiUrl(`/api/evidence/file?branch=${encodeURIComponent(branch)}&name=${encodeURIComponent(p.name)}`),
    image: true,
  }));
}
