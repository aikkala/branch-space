// Run with: npm test — the chat's changing "thinking" words (web/src/thinkingWords.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THINKING_WORDS, nextThinkingWord, thinkingWordDelay } from '../web/src/thinkingWords.js';

test('there are 15 to 25 different, short, friendly thinking words', () => {
  assert.ok(THINKING_WORDS.length >= 15 && THINKING_WORDS.length <= 25, `${THINKING_WORDS.length} words`);
  assert.equal(new Set(THINKING_WORDS).size, THINKING_WORDS.length, 'no word twice');
  for (const w of THINKING_WORDS) {
    assert.ok(w.endsWith('…'), w);
    assert.ok(w.length <= 26, w);
    assert.doesNotMatch(w, /error|fail|wrong|stuck|retry|wait|problem/i, w);
  }
  // The old fixed lines are gone from the list.
  assert.ok(!THINKING_WORDS.includes('Starting Claude…'));
  assert.ok(!THINKING_WORDS.includes('Claude is reading your message…'));
});

test('the next word is never the same as the one before', () => {
  let word = null;
  for (let i = 0; i < 500; i++) {
    const next = nextThinkingWord(word);
    assert.ok(THINKING_WORDS.includes(next));
    assert.notEqual(next, word);
    word = next;
  }
  // Even when the random pick would land on it.
  const at = THINKING_WORDS.indexOf('Pondering…');
  assert.notEqual(nextThinkingWord('Pondering…', () => at / THINKING_WORDS.length), 'Pondering…');
  assert.notEqual(nextThinkingWord('Wondering…', () => 0.9999999), 'Wondering…');
  // Over many changes, every word turns up.
  const seen = new Set();
  word = null;
  for (let i = 0; i < 2000; i++) seen.add((word = nextThinkingWord(word)));
  assert.equal(seen.size, THINKING_WORDS.length);
});

test('each word stays for 3 to 4 seconds', () => {
  assert.equal(thinkingWordDelay(() => 0), 3000);
  assert.ok(thinkingWordDelay(() => 0.9999) <= 4000);
  for (let i = 0; i < 200; i++) {
    const ms = thinkingWordDelay();
    assert.ok(ms >= 3000 && ms <= 4000, String(ms));
  }
});

test('each theme adds its own friendly words to the general ones', async () => {
  const { THEME_THINKING_WORDS, thinkingWordsFor } = await import('../web/src/thinkingWords.js');
  const { THEMES } = await import('../web/src/themes.js');
  for (const t of THEMES) {
    const own = THEME_THINKING_WORDS[t.id];
    assert.ok(own && own.length >= 5, t.id);
    const all = thinkingWordsFor(t.id);
    assert.equal(new Set(all).size, all.length, 'no word twice');
    for (const w of own) {
      assert.ok(w.endsWith('…') && w.length <= 36, w);
      assert.doesNotMatch(w, /error|fail|wrong|stuck|retry|problem/i, w);
    }
  }
  assert.deepEqual(thinkingWordsFor('unknown'), THINKING_WORDS);
});
