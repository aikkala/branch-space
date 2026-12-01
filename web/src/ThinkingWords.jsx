import { useEffect, useState } from 'react';
import { nextThinkingWord, thinkingWordDelay } from './thinkingWords.js';

/** While Claude thinks in the chat: a "thinking" word that changes every 3 to 4 seconds, fading in. */
export default function ThinkingWords() {
  const [word, setWord] = useState(() => nextThinkingWord());
  useEffect(() => {
    const timer = setTimeout(() => setWord((w) => nextThinkingWord(w)), thinkingWordDelay());
    return () => clearTimeout(timer);
  }, [word]);
  return <span key={word} className="thinking-word">{word}</span>;
}
