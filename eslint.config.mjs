// Flat ESLint config for the Patch monorepo.
import tseslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import patchRules from './scripts/lint/patch-rules.mjs';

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

// Every dropdown looks the same because one component draws it; a list box (`multiple`) is not a dropdown.
const webSelect = {
  selector: "JSXOpeningElement[name.name='select']:not(:has(> JSXAttribute[name.name='multiple']))",
  message: 'Use <Select> from components/Select.tsx.',
};

// Content an agent or a host wrote never runs in the app's origin, where the credential and the device key are stored.
const rawFrames = [
  'JSXOpeningElement[name.name=/^(iframe|webview)$/]',
  'CallExpression[arguments.0.value=/^(iframe|webview)$/]',
].map((selector) => ({
  selector,
  message:
    'Frame content with <SandboxedFrame> (or createContentFrame outside React): it is the one sandboxed path for agent- and host-authored content.',
}));

// expo-router's store hooks call syncStoreRootState() during render; under a nested navigator the root state is a new object on every call, so a component using one re-renders forever. Read the route through useCurrentRoute (src/lib/currentRoute.ts). The root layout sits above the navigator and may ask whether it has mounted.
const routerStoreHooks = [
  'usePathname',
  'useGlobalSearchParams',
  'useSegments',
  'useUnstableGlobalHref',
  'useRootNavigationState',
  'useRootNavigation',
];
const routerStoreHookRule = (allowed = []) => [
  'error',
  {
    paths: [
      {
        name: 'expo-router',
        importNames: routerStoreHooks.filter((h) => !allowed.includes(h)),
        message:
          'expo-router store hooks re-render forever under the navigator: read the route with useCurrentRoute (src/lib/currentRoute.ts).',
      },
    ],
  },
];

// One owner per UI responsibility on the phone, a minimum text size, and colours that follow the OS scheme.
const mobileGuard = (selector, message) => ({ selector, message });
const mobileModal = mobileGuard(
  "JSXOpeningElement[name.name='Modal']",
  'Float a layer with ui/Overlay, a full-screen view with ui/Viewer. Only the full-screen editors mount a <Modal> themselves.',
);
const mobileAlert = mobileGuard(
  "CallExpression[callee.object.name='Alert'][callee.property.name='alert']",
  'Raise a system dialog through lib/dialogs.',
);
const mobileShared = [
  mobileGuard(
    "JSXOpeningElement[name.name='ActivityIndicator']",
    'A spinner is ui/Spinner, not ActivityIndicator.',
  ),
  mobileGuard(
    "ImportSpecifier[imported.name='ActivityIndicator']",
    'A spinner is ui/Spinner, not ActivityIndicator.',
  ),
  mobileGuard(
    'ImportDeclaration[source.value=/expo-navigation-bar/]',
    'The system navigation bar is never hidden.',
  ),
  mobileGuard(
    'Identifier[name=/^(setVisibilityAsync|setBehaviorAsync)$/]',
    'The system navigation bar is never hidden.',
  ),
  mobileGuard(
    "Property[key.name='fontSize'][value.type='Literal'][value.value<14]",
    'Text is never below the floor: use textMin from lib/theme.',
  ),
];
const mobileColours = [
  mobileGuard(
    'ImportDeclaration[source.value=/lib\\/theme$/] > ImportSpecifier[imported.name=/^(colors|lightColors|darkColors)$/]',
    'Style from useTheme(): a static palette renders the same in both colour schemes.',
  ),
  mobileGuard(
    'Literal[value=/^(#[0-9a-fA-F]{3,8}|rgba?\\()/]',
    'Use a palette token or a `fixed` value, not a raw colour.',
  ),
  mobileGuard(
    'TemplateElement[value.raw=/^(#[0-9a-fA-F]{3,8}|rgba?\\()/]',
    'Use a palette token or a `fixed` value, not a raw colour.',
  ),
];
// Monospace is for code, and only code: these files render it.
const mono = [
  mobileGuard(
    "MemberExpression[object.name='fonts'][property.name='mono']",
    'Monospace is for code only: name it only in a component that renders code.',
  ),
  mobileGuard(
    "MemberExpression[object.name='typography'][property.name='code']",
    'Monospace is for code only: name it only in a component that renders code.',
  ),
  mobileGuard(
    'Literal[value=/^monospace$|JetBrainsMono/]',
    'Monospace is for code only: name it only in a component that renders code.',
  ),
];
const mobileExempt = {
  modal: [
    'src/components/ImageAnnotatorModal.tsx',
    'src/components/MessageTextViews.tsx',
    'src/components/jobEditor/ExpandedEditor.tsx',
    'src/components/ui/Overlay.tsx',
    'src/components/ui/Viewer.tsx',
  ],
  alert: ['src/lib/dialogs.ts'],
  mono: [
    'src/components/chat/timeline/ReadStrip.tsx',
    'src/lib/theme.ts',
    'src/components/ChatMarkdown.tsx',
    'src/components/UnifiedDiff.tsx',
    'src/components/chat/CardDetails.tsx',
    'src/components/chat/timeline/toolParts.tsx',
    'src/components/chat/timeline/ToolResultBody.tsx',
    'src/components/chat/timeline/LineRow.tsx',
    'src/components/chat/timeline/AskHumanCard.tsx',
    'src/components/chat/status/details/BackgroundTaskDetail.tsx',
    'src/components/chat/status/StatusRow.tsx',
    'src/components/settings/ReportProblemSection.tsx',
    'app/hosts/\\[hostId\\]/terminal.tsx',
    'src/components/files/FileSearchResults.tsx',
    'src/lib/terminalPage.ts',
    'src/components/jobEditor/CodeBox.tsx',
    'src/components/jobEditor/ExpandedEditor.tsx',
    'src/components/settings/ui.tsx',
    'src/components/settings/AddHost.tsx',
    'src/components/ToolsList.tsx',
    'src/components/settings/PromptsPage.tsx',
    'src/components/webhooks/RequestsTab.tsx',
    'src/components/chat/SubscribedRows.tsx',
    'src/components/chat/ContextSheet.tsx',
  ],
};
/** The no-restricted-syntax selectors for one phone source file, or for the general case of an area. */
const mobileSyntax = ({ src, colours, modal = true, alert = true, monoFace = true }) => [
  ...(src ? rosterReads : []),
  ...(modal ? [mobileModal] : []),
  ...(alert ? [mobileAlert] : []),
  ...mobileShared,
  ...(colours ? mobileColours : []),
  ...(monoFace ? mono : []),
];
const mobileArea = (file) => ({
  src: file.startsWith('src/'),
  colours: file.startsWith('app/') || file.startsWith('src/components/'),
});
const mobileExemptFiles = [...new Set(Object.values(mobileExempt).flat())];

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
    files: ['packages/web/src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...rosterReads, webSelect] },
  },
  {
    files: ['apps/mobile/app/**/*.{ts,tsx}', 'apps/mobile/src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-imports': routerStoreHookRule(),
      'no-restricted-syntax': ['error', ...mobileSyntax({ src: false, colours: false })],
    },
  },
  {
    files: ['apps/mobile/src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...mobileSyntax({ src: true, colours: false })] },
  },
  {
    files: ['apps/mobile/app/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...mobileSyntax({ src: false, colours: true })] },
  },
  {
    files: ['apps/mobile/src/components/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...mobileSyntax({ src: true, colours: true })] },
  },
  ...mobileExemptFiles.map((file) => ({
    files: [`apps/mobile/${file}`],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...mobileSyntax({
          ...mobileArea(file),
          modal: !mobileExempt.modal.includes(file),
          alert: !mobileExempt.alert.includes(file),
          monoFace: !mobileExempt.mono.includes(file),
        }),
      ],
    },
  })),
  {
    files: ['apps/mobile/app/_layout.tsx'],
    rules: { 'no-restricted-imports': routerStoreHookRule(['useRootNavigationState']) },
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
    rules: { 'no-restricted-syntax': ['error', ...rosterReads, ...rawFrames, webSelect] },
  },
  {
    // Surfaces display the server's chat status and never derive it.
    files: [
      'packages/web/src/**/*.{ts,tsx}',
      'apps/mobile/src/**/*.{ts,tsx}',
      'apps/mobile/app/**/*.{ts,tsx}',
      'packages/cli/src/**/*.{ts,tsx}',
      'packages/desktop/src/**/*.{ts,tsx}',
    ],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    plugins: { patch: patchRules },
    rules: { 'patch/surface-status': 'error' },
  },
  {
    files: ['packages/web/src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}', '**/*harness*'],
    plugins: { patch: patchRules },
    rules: { 'patch/web-ui-owner': 'error', 'patch/tooltip-copy': 'error' },
  },
  {
    // Logic both surfaces need has one owner in @patch/client.
    files: ['packages/web/src/**/*.{ts,tsx}', 'apps/mobile/src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    plugins: { patch: patchRules },
    rules: { 'patch/shared-logic-owner': 'error' },
  },
  {
    files: [
      'packages/web/src/**/*.{ts,tsx}',
      'apps/mobile/src/**/*.{ts,tsx}',
      'apps/mobile/app/**/*.{ts,tsx}',
    ],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    plugins: { patch: patchRules },
    rules: { 'patch/error-title-from-copy': 'error' },
  },
  {
    // The host's mcp child and the CLI import the control contract, so it stays a leaf.
    files: ['packages/wire/src/control/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!zod$|\\.\\.?/[\\w-]+\\.js$)',
              message: 'The control contract imports only zod and the wire files beside it.',
            },
          ],
        },
      ],
    },
  },
  {
    // sign-release runs beside the release keys, so it imports nothing but Node's own modules (release.yml),
    // and so do the scripts that sign or carry Patch Voice (sign-voice.yml, release.yml).
    files: ['scripts/*.mjs'],
    ignores: [
      'scripts/*.test.mjs',
      'scripts/sign-release.mjs',
      'scripts/sign-voice-release.mjs',
      'scripts/carry-voice.mjs',
    ],
    plugins: { patch: patchRules },
    rules: { 'patch/entry-guard': 'error' },
  },
];
