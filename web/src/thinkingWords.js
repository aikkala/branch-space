// The changing words the chat shows while Claude thinks (no tool in use): one at a time, a different one every few
// seconds (see ThinkingWords.jsx). Friendly and easy to read; nothing that could be taken for an error.

export const THINKING_WORDS = [
  'Thinking…',
  'Pondering…',
  'Mulling it over…',
  'Puzzling…',
  'Weighing options…',
  'Connecting the dots…',
  'Triangulating…',
  'Cogitating…',
  'Turning it over…',
  'Piecing it together…',
  'Following the thread…',
  'Gathering thoughts…',
  'Sorting things out…',
  'Chewing on it…',
  'Reasoning it through…',
  'Lining things up…',
  'Figuring it out…',
  'Sketching a plan…',
  'Sifting through ideas…',
  'Drawing up a reply…',
  'Getting the picture…',
  'Wondering…',
];

/** A word from `words` picked at random (`random` returns 0 ≤ x < 1), never `previous` again. */
export function nextThinkingWord(previous = null, random = Math.random, words = THINKING_WORDS) {
  const choices = words.length > 1 ? words.filter((w) => w !== previous) : words;
  return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))];
}

/** How long one word stays: 3 to 4 seconds. */
export function thinkingWordDelay(random = Math.random) {
  return 3000 + Math.floor(random() * 1000);
}
