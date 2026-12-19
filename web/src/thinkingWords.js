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

// Extra words for each look (by theme id), mixed in with the general ones while that theme is on.
export const THEME_THINKING_WORDS = {
  space: ['Charting a course…', 'Plotting an orbit…', 'Scanning the stars…', 'Aligning the telescope…', 'Drifting through ideas…', 'Calculating trajectory…', 'Tuning the signal…'],
  // (the light themes: each look by day)
  'space-light': ['Charting a course…', 'Watching the sunrise…', 'Spotting the last stars…', 'Aligning the telescope…', 'Drifting through ideas…', 'Calculating trajectory…', 'Waiting for first light…'],
  jungle: ['Following the vines…', 'Hacking through the leaves…', 'Listening to the canopy…', 'Tracking through the undergrowth…', 'Swinging between ideas…', 'Reading the tree rings…'],
  'jungle-light': ['Following the vines…', 'Hacking through the leaves…', 'Listening to the canopy…', 'Walking through the mist…', 'Swinging between ideas…', 'Reading the tree rings…'],
  circuit: ['Routing the traces…', 'Tracing the circuit…', 'Soldering ideas together…', 'Checking the connections…', 'Counting clock ticks…', 'Flipping some bits…'],
  'circuit-light': ['Routing the traces…', 'Tracing the circuit…', 'Soldering ideas together…', 'Checking the connections…', 'Counting clock ticks…', 'Flipping some bits…'],
  sewer: ['Following the pipes…', 'Wading through the tunnels…', 'Checking the valves…', 'Tracing the flow…', 'Navigating the tunnels…', 'Unclogging the thoughts…'],
  'sewer-light': ['Following the pipes…', 'Checking the valves…', 'Tracing the flow…', 'Counting the bricks…', 'Walking the lit tunnels…', 'Unclogging the thoughts…'],
};

/** The words to pick from for a theme: the general ones plus that theme's own. */
export function thinkingWordsFor(themeId) {
  return [...THINKING_WORDS, ...(THEME_THINKING_WORDS[themeId] ?? [])];
}

/** A word from `words` picked at random (`random` returns 0 ≤ x < 1), never `previous` again. */
export function nextThinkingWord(previous = null, random = Math.random, words = THINKING_WORDS) {
  const choices = words.length > 1 ? words.filter((w) => w !== previous) : words;
  return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))];
}

/** How long one word stays: 3 to 4 seconds. */
export function thinkingWordDelay(random = Math.random) {
  return 3000 + Math.floor(random() * 1000);
}
