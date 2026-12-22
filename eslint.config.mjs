// Flat ESLint config for the Patch monorepo.
import tseslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';

// The roster container is committed in place; only a changed row is a new object. Read rows through useChatRows / useChatRow.
const rosterReads = [
  {
    selector:
      "CallExpression[callee.name='useChatStore'] > ArrowFunctionExpression > MemberExpression.body[property.name='chats']",
    message:
      'The roster container is stable; select a row with useChatRow(id) or all rows with useChatRows().',
  },
  {
    selector: "BinaryExpression[operator=/^[!=]==$/] > MemberExpression[property.name='chats']",
    message: 'The roster container is stable; compare rowsVersion or the rows that moved.',
  },
];

// Content an agent or a host wrote never runs in the app's origin, where the credential and the device key are stored.
const rawFrames = [
  'JSXOpeningElement[name.name=/^(iframe|webview)$/]',
  'CallExpression[arguments.0.value=/^(iframe|webview)$/]',
].map((selector) => ({
  selector,
  message:
    'Frame content with <SandboxedFrame> (or createContentFrame outside React): it is the one sandboxed path for agent- and host-authored content.',
}));

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/release/**',
      '**/.turbo/**',
      '**/.vite/**',
      'design/**',
      'apps/mobile/.expo/**',
      'apps/mobile/android/**',
      'apps/mobile/dist/**',
      'firmware/**',
      'packages/web/public/**',
      '**/*.config.js',
      '**/*.config.mjs',
    ],
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      // `ignoreRestSiblings` is for the omit-a-key idiom —
      // `const { outcome: _o, ...rest } = x` — where the named key exists only so
      // the rest object does not carry it. Without it the lint gate rejects code
      // that has no unused value in it at all.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    // Hermes (the phone) lacks some Intl functions Node and browsers have; a call that works in vitest throws on the phone.
    files: [
      'packages/wire/src/**/*.ts',
      'packages/client/src/**/*.{ts,tsx}',
      'apps/mobile/src/**/*.{ts,tsx}',
    ],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'Intl',
          property: 'supportedValuesOf',
          message:
            'Hermes has no Intl.supportedValuesOf: use a fixed list (see wire/src/time-zones.ts).',
        },
      ],
    },
  },
  {
    files: ['packages/web/src/**/*.{ts,tsx}', 'apps/mobile/src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...rosterReads] },
  },
  {
    files: ['packages/web/src/**/*.{ts,tsx}'],
    ignores: [
      '**/__tests__/**',
      '**/*.test.{ts,tsx}',
      // The sandboxed path itself.
      'packages/web/src/components/SandboxedFrame.tsx',
      'packages/web/src/lib/contentFrame.ts',
      // Patch's own pad editor page: trusted code that needs its origin for storage and its service worker. The agent's design is sandboxed inside it.
      'packages/web/src/components/PadPane.tsx',
      // The app's own route, loaded off-screen to photograph it: it must share the app's origin to be read.
      'packages/web/src/lib/padCapture.ts',
      // Electron's <webview> for web pages, never agent files: a separate session the desktop hardens before it attaches (will-attach-webview).
      'packages/web/src/components/WebPane.tsx',
    ],
    rules: { 'no-restricted-syntax': ['error', ...rosterReads, ...rawFrames] },
  },
];
