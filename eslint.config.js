// Only checks React's rules of hooks on the page's code (web/src), so a hook
// placed after an early return is caught before it blanks the page.
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    files: ['web/src/**/*.{js,jsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: { reportUnusedDisableDirectives: false },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'off',
    },
  },
];
