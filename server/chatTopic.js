// A short topic title for each chat ("Logo, swipe notices, chat list"), so "Earlier chats" can tell them apart.
// A small, fast Claude (Haiku, low effort) writes it from the conversation's own words, in the background (see
// Chats.nameChat): once the chat has its first exchange, and again when it is closed with "New chat". Until a
// title exists the list shows the first thing the person asked (see firstAsked).

import { askClaude } from './prText.js';

/** The model and reasoning level that write a chat's title: small, fast and cheap. */
export const TOPIC_MODEL = { model: 'haiku', effort: 'low' };
/** How long writing a title may take before it is given up (the chat goes on without one). */
export const TOPIC_TIMEOUT_MS = 90_000;
/** The longest title kept, in characters. */
export const MAX_TOPIC = 60;
// How much of the conversation Claude is shown: each message cut to MAX_SAID characters, all of it to MAX_INPUT.
const MAX_SAID = 500;
const MAX_INPUT = 4000;

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const said = (m) => (m?.role === 'user' || m?.role === 'claude') && oneLine(m.text) !== '';

/** The person's and Claude's messages, in order (not task cards, commands, files and the like). */
export function saidMessages(messages = []) {
  return (messages ?? []).filter(said);
}

/**
 * What "Earlier chats" shows until a chat has a title: the first thing the person asked, on one line ('' when the
 * person hasn't said anything yet).
 */
export function firstAsked(messages = []) {
  return oneLine((messages ?? []).find((m) => m?.role === 'user' && oneLine(m.text))?.text);
}

/** Whether the chat has had its first real exchange: the person said something and Claude replied after it. */
export function hasFirstExchange(messages = []) {
  const list = messages ?? [];
  const asked = list.findIndex((m) => m?.role === 'user' && oneLine(m.text));
  return asked >= 0 && list.slice(asked + 1).some((m) => m?.role === 'claude' && oneLine(m.text));
}

/**
 * The conversation as Claude is shown it to name it: each message on one line and cut short, and at most MAX_INPUT
 * characters in all. A long chat keeps its first messages (how it began) and as many of its latest as fit (what it
 * ended up being about), with a mark where the middle was left out.
 */
export function topicInput(messages = []) {
  const lines = saidMessages(messages).map((m) => `${m.role === 'user' ? 'Person' : 'Claude'}: ${clip(oneLine(m.text), MAX_SAID)}`);
  const size = (list) => list.reduce((n, l) => n + l.length + 1, 0);
  if (size(lines) <= MAX_INPUT) return lines.join('\n');
  const head = lines.slice(0, 2);
  const tail = [];
  let room = MAX_INPUT - size(head) - 20;
  for (let i = lines.length - 1; i >= head.length && room - lines[i].length - 1 >= 0; i--) {
    tail.unshift(lines[i]);
    room -= lines[i].length + 1;
  }
  return [...head, '[…]', ...tail].join('\n');
}

/** The request that asks Claude for a chat's title. */
export function topicPrompt(messages = []) {
  return [
    'Below is a conversation between a person and Claude about a software project.',
    'Write a short topic title for it: 2 to 6 words in plain language that say what it is about, so the person can',
    'tell it apart from their other chats. When it covers several subjects, name the main ones, separated by commas',
    '(for example "Logo, swipe notices, chat list"). No quotes, no full stop at the end, no "Chat about".',
    'Reply with only the title.',
    '',
    '<conversation>',
    topicInput(messages),
    '</conversation>',
  ].join('\n');
}

/** Turn Claude's reply into a title: one line, without quotes, a "Title:" label or a full stop. '' when there is none. */
export function cleanTopic(reply) {
  let text = String(reply ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  text = text.replace(/^(?:#+\s*|\*\*|title\s*:\s*|topic\s*:\s*)+/i, '').replace(/\*\*$/, '');
  text = oneLine(text).replace(/^["'“‘`]+|["'”’`]+$/g, '').replace(/\.$/, '').trim();
  return clip(text, MAX_TOPIC);
}

/**
 * Ask a small, fast Claude (TOPIC_MODEL, no tools, no connectors) for a chat's title: resolves with its reply (see
 * cleanTopic). `project`: the project's folder (its Claude account is used); `cwd`: where it runs, a folder of
 * Branch Space's own, so none of the project's instructions are read in; `bin`: the claude command (tests give a
 * stand-in).
 */
export function askTopic(prompt, { cwd, bin, project = null } = {}) {
  return askClaude(prompt, { cwd, bin, use: 'write', project, model: TOPIC_MODEL, timeoutMs: TOPIC_TIMEOUT_MS, tooLong: 'Claude took too long to name the chat' });
}
