import { useEffect, useState } from 'react';
import { nextThinkingWord, thinkingWordDelay, thinkingWordsFor } from './thinkingWords.js';
import { useTheme } from './Settings.jsx';

/** While Claude thinks in the chat: a "thinking" word that changes every 3 to 4 seconds, fading in. */
export default function ThinkingWords() {
  const words = thinkingWordsFor(useTheme().id);
  const [word, setWord] = useState(() => nextThinkingWord(null, Math.random, words));
  useEffect(() => {
    const timer = setTimeout(() => setWord((w) => nextThinkingWord(w, Math.random, words)), thinkingWordDelay());
    return () => clearTimeout(timer);
  }, [word, words.length]);
  return <span key={word} className="thinking-word">{word}</span>;
}
