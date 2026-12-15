// Checks the page's code (web/src) for React's rules of hooks (a hook after an early return blanks the page) and
// for names that don't exist (a typo or copy-paste slip such as `clash` where `fix` was meant blanks the page too).
import reactHooks from 'eslint-plugin-react-hooks';

// Names the browser gives every page (kept short on purpose: add one here when the lint reports a real browser name).
const browser = Object.fromEntries([
  'window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage', 'console', 'fetch',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame',
  'URL', 'URLSearchParams', 'Blob', 'File', 'FileReader', 'FormData', 'Headers', 'Request', 'Response',
  'AbortController', 'WebSocket', 'EventSource', 'ResizeObserver', 'MutationObserver', 'IntersectionObserver',
  'Image', 'Audio', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'TouchEvent',
  'Element', 'HTMLElement', 'Node', 'DOMParser', 'getComputedStyle', 'matchMedia', 'alert', 'confirm', 'prompt',
  'queueMicrotask', 'structuredClone', 'performance', 'crypto', 'atob', 'btoa', 'TextEncoder', 'TextDecoder',
  'devicePixelRatio', 'innerWidth', 'innerHeight', 'screen', 'BroadcastChannel', 'MessageChannel', 'Notification',
  'ClipboardItem', 'DOMRect', 'DOMException', 'Path2D', 'SVGElement', 'self', 'requestIdleCallback', 'cancelIdleCallback',
].map((n) => [n, 'readonly']));

export default [
  {
    files: ['web/src/**/*.{js,jsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 'latest',
      globals: browser,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: { reportUnusedDisableDirectives: false },
    rules: {
      'no-undef': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'off',
    },
  },
];
