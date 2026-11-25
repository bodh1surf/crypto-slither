import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/data/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message: 'Use the seeded PRNG in @arena/shared chance.ts.',
        },
      ],
    },
  },
  {
    files: ['**/test/**/*.ts', 'tools/**/*.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    // The client must never import server code.
    files: ['apps/client/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@arena/server', '**/apps/server/**', '../../server/**'],
              message: 'Client must not import server code.',
            },
          ],
        },
      ],
    },
  },
  {
    // Money modules: no floats. Ban number literals with decimals and parseFloat.
    files: [
      'packages/shared/src/money.ts',
      'apps/server/src/money/**/*.ts',
      'apps/server/src/ledger/**/*.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: 'Literal[raw=/[0-9][.][0-9]/]', message: 'No float literals in money code.' },
        {
          selector: "CallExpression[callee.name='parseFloat']",
          message: 'No floats in money code.',
        },
        { selector: 'TSNumberKeyword', message: 'Money code uses bigint, not number.' },
      ],
    },
  },
);
