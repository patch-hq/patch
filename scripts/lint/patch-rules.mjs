// Lint rules that keep one owner per fact across the surfaces. Each rule is a list of
// AST selectors and the reason a match is wrong, so a rule is its own rule name and never
// replaces another no-restricted-syntax block in eslint.config.mjs.

import { readFileSync } from 'node:fs';

const owners = JSON.parse(
  readFileSync(new URL('./shared-logic-owners.json', import.meta.url), 'utf8'),
);

// `owners` are the files, by path suffix, that a selector does not apply to.
const selectorRule = (entries) => ({
  meta: { type: 'problem', schema: [] },
  create(context) {
    return Object.fromEntries(
      entries
        .filter(({ owners = [] }) => !owners.some((file) => context.filename.endsWith(`/${file}`)))
        .map(({ selector, message }) => [selector, (node) => context.report({ node, message })]),
    );
  },
});

const named = (names) => `/^(${names.join('|')})$/`;

// Surfaces display the status the server sends and never derive it (spec/05 § Chat status, spec/12 § Chat status).
const surfaceStatus = selectorRule([
  {
    selector:
      "MemberExpression[property.name='activity']:not([object.name='patch']):not([object.property.name='patch'])",
    message: 'Reads the retired `activity`; read `chatStatus.state`.',
  },
  {
    selector: "Property[key.name='activity'][value.type='Literal']",
    message: 'Stores an `activity` on a row; store the server `chatStatus`.',
  },
  {
    selector: `Identifier[name=${named(['optimisticSend', 'openToolCalls', 'clearsLimitPause', 'IN_FLIGHT_CHAT_ACTIVITIES', 'ChatActivity'])}]`,
    message: 'A chat status is worked out on the server; a surface shows `chatStatus`.',
  },
  {
    selector:
      "LogicalExpression[operator='&&'][left.operator='==='][left.left.name='statusKind'][left.right.value='question'][right.property.name='statusDeclared']",
    message: 'Treats a declared question as a status; the server sends `waiting_for_user`.',
  },
  {
    selector:
      "BinaryExpression[operator='==='][right.value='errored']:matches([left.name='status'], [left.property.name='status'])",
    message: 'Treats the lifecycle `errored` flag as a status; the server sends `failed`.',
  },
]);

// Logic both surfaces need lives in @patch/client once.
const sharedLogicOwner = (() => {
  const message =
    'This name is owned by @patch/client; import it rather than defining or re-exporting a copy.';
  const names = named([...Object.keys(owners.owned), ...owners.retired]);
  return selectorRule([
    {
      selector: `:matches(FunctionDeclaration, ClassDeclaration, TSInterfaceDeclaration, TSTypeAliasDeclaration, TSEnumDeclaration)[id.name=${names}]`,
      message,
    },
    { selector: `VariableDeclarator[id.name=${names}]`, message },
    { selector: `ExportNamedDeclaration[source] > ExportSpecifier[local.name=${names}]`, message },
  ]);
})();

// An error title comes from the error-copy module and from nothing else.
const errorTitleFromCopy = (() => {
  const call =
    ":matches(CallExpression[callee.name='pushError'], CallExpression[callee.property.name='pushError'])";
  const message =
    'An error title comes from errorCopy, never a literal, a template or a raw error message.';
  return selectorRule([
    { selector: `${call}[arguments.0.type=/^(Literal|TemplateLiteral)$/]`, message },
    { selector: `${call}[arguments.0.property.name='message']`, message },
    { selector: `${call}[arguments.0.callee.name='String']`, message },
  ]);
})();

// A script's "am I the entrypoint?" guard goes through lib/is-main.mjs: the inline comparison skips the body silently when run through a symlink.
const entryGuard = selectorRule([
  {
    selector:
      "BinaryExpression[operator='==='] MemberExpression[computed=true][property.value=1][object.property.name='argv']",
    message:
      'Ask lib/is-main.mjs whether this is the entrypoint; comparing process.argv[1] by hand fails through a symlink.',
  },
]);

// Dialogs, pop-ups, strips and card buttons are each built once on the web.
const className = "JSXAttribute[name.name='className'] :matches(Literal, TemplateElement)";
const webUiOwner = selectorRule([
  {
    selector:
      ":matches(Identifier, JSXIdentifier)[name='ModalOverlay'], Literal[value=/modal-(backdrop|overlay)/], TemplateElement[value.raw=/modal-(backdrop|overlay)/]",
    owners: ['components/Modal.tsx'],
    message: 'Only Modal draws the scrim and overlay of a dialog.',
  },
  {
    selector:
      "CallExpression[callee.property.name='addEventListener'][arguments.0.value=/^(mousedown|pointerdown)$/], CallExpression[callee.name='addEventListener'][arguments.0.value=/^(mousedown|pointerdown)$/]",
    owners: [
      'lib/dismissOnClickOff.ts',
      'components/TooltipHost.tsx',
      'components/GroupView.tsx',
      'screen/main.ts',
      'screen/swipeAway.ts',
    ],
    message: 'A press outside a pop-up is heard by lib/dismissOnClickOff.',
  },
  {
    selector: `${className}[value=/\\b[a-z-]+-banner\\b/], ${className}[value.raw=/\\b[a-z-]+-banner\\b/]`,
    owners: ['components/Banner.tsx', 'components/Composer.tsx'],
    message: 'A strip is drawn by Banner, not by a class of its own.',
  },
  {
    selector: `${className}[value=/\\b(limit-btn|si-btn|ask-human-done|vp-approve|vp-deny)\\b/]`,
    message: 'A card button is btn, not a button style of the card.',
  },
  {
    selector: "Identifier[name='usePopupPlacement']",
    owners: ['components/Popover.tsx', 'lib/popupPlacement.ts'],
    message: 'Only Popover places a pop-up against its anchor.',
  },
  {
    selector: "JSXOpeningElement[name.name='Popover']",
    owners: [
      'components/MenuButton.tsx',
      'components/ModelPicker.tsx',
      'components/UsagePopover.tsx',
      'components/chips/ChipPopover.tsx',
      'components/goal/GoalRow.tsx',
      'routes/webhooks/GroupsMenu.tsx',
    ],
    message: 'A button that opens a panel is a MenuButton, not a hand-rolled Popover.',
  },
]);

// A tooltip names its control in a few words of sentence case (spec/14 § Copy), and a chord in one is drawn by shortcutLabel for the platform.
const tooltipFault = (name) => {
  if (name.replace(/\s*\([^)]*\)\s*$/, '').split(/\s+/).length > 5) return 'is a sentence';
  if (/[.;—]|,\s/.test(name)) return 'is punctuated as prose';
  if (/^[a-z]/.test(name)) return 'is not in sentence case';
  if (/[⌘⌥⌃]/.test(name)) return 'spells out a chord; use shortcutTitle';
  return null;
};
const tooltipCopy = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const checkName = (node, name) => {
      const fault = tooltipFault(name);
      if (fault)
        context.report({ node, message: `A tooltip names the control: this one ${fault}.` });
    };
    return {
      'JSXOpeningElement[name.name=/^[a-z]/] > JSXAttribute[value.type="Literal"]'(node) {
        if (node.name.name === 'title') checkName(node, node.value.value);
        if (node.name.name === 'aria-label' && node.value.value.includes('—'))
          context.report({ node, message: 'An accessible label is a name, not an explanation.' });
      },
      "CallExpression[callee.name='shortcutTitle']"(node) {
        const [name, chord] = node.arguments;
        if (name?.type === 'Literal') checkName(node, name.value);
        if (chord?.type === 'Literal' && /Ctrl|Alt|Shift|Cmd|Command/i.test(chord.value))
          context.report({
            node,
            message: 'Write a chord in macOS glyphs; shortcutLabel renders it.',
          });
      },
    };
  },
};

export default {
  rules: {
    'web-ui-owner': webUiOwner,
    'tooltip-copy': tooltipCopy,
    'surface-status': surfaceStatus,
    'shared-logic-owner': sharedLogicOwner,
    'error-title-from-copy': errorTitleFromCopy,
    'entry-guard': entryGuard,
  },
};
