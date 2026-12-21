// Design tokens: one source (packages/web/src/styles/tokens/tokens.json), three
// outputs. Web gets CSS custom properties, the phone gets a palette module and the
// desktop's first-run page gets the handful of colours it paints before the app
// exists.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SOURCE = 'packages/web/src/styles/tokens/tokens.json';
export const OUTPUTS = {
  web: 'packages/web/src/styles/tokens/tokens.generated.css',
  mobile: 'apps/mobile/src/lib/palette.generated.ts',
  setup: 'packages/desktop/src/setup/palette.generated.css',
};

const HEADER = `Generated from ${SOURCE} by scripts/gen-tokens.mjs. Do not edit.`;

const RADIUS_VAR = (name) => (name === 'radius' ? '--radius' : `--radius-${name}`);

function cssBlock(tokens, theme, indent) {
  return tokens
    .map((t) => {
      const note = theme === 'light' && t.note ? `${indent}/* ${t.note} */\n` : '';
      return `${note}${indent}--${t.id}: ${t[theme]};`;
    })
    .join('\n');
}

function webCss({ colors, radii, space }) {
  const px = (v) => (v === 999 ? '999px' : `${v}px`);
  return `/* ${HEADER}
   THEME: \`:root\` is the light palette; the dark one is applied by the OS
   preference alone, so the theme follows the OS and paints correctly on first load
   before any JS. The app never sets \`data-theme\`. */
:root {
  color-scheme: light;
${cssBlock(colors, 'light', '  ')}
}

@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
${cssBlock(colors, 'dark', '    ')}
  }
}

:root {
${Object.entries(radii)
  .map(([k, v]) => `  ${RADIUS_VAR(k)}: ${px(v)};`)
  .join('\n')}
${Object.entries(space)
  .map(([k, v]) => `  --space-${k}: ${px(v)};`)
  .join('\n')}
}
`;
}

function setupCss({ colors }) {
  const own = colors.filter((t) => t.setup);
  return `/* ${HEADER} */
:root {
  color-scheme: light dark;
${cssBlock(own, 'light', '  ').replace(/^ {2}\/\*.*\*\/\n/gm, '')}
}
@media (prefers-color-scheme: dark) {
  :root {
${cssBlock(own, 'dark', '    ')}
  }
}
`;
}

function mobileTs({ colors, mobileColors, radii, space }) {
  const shared = colors.filter((t) => t.mobile);
  for (const t of shared) {
    if (t.light.includes('var(') || t.dark.includes('var(')) {
      throw new Error(`${t.id} is shared with mobile but aliases another token`);
    }
  }
  const entries = [
    ...shared.map((t) => ({ key: t.mobile, light: t.light, dark: t.dark })),
    ...mobileColors,
  ];
  const keys = new Set(entries.map((e) => e.key));
  if (keys.size !== entries.length) throw new Error('duplicate mobile colour key');
  const palette = (theme) => entries.map((e) => `  ${e.key}: '${e[theme]}',`).join('\n');
  const obj = (o) =>
    Object.entries(o)
      .map(([k, v]) => `  ${k}: ${v},`)
      .join('\n');
  return `// ${HEADER}

export const lightColors = {
${palette('light')}
} as const;

export const darkColors: { [K in keyof typeof lightColors]: string } = {
${palette('dark')}
};

export const radii = {
${obj(radii)}
} as const;

export const space = {
${obj(space)}
} as const;
`;
}

export function readTokens(root) {
  return JSON.parse(readFileSync(join(root, SOURCE), 'utf8'));
}

export function generate(tokens) {
  return {
    [OUTPUTS.web]: webCss(tokens),
    [OUTPUTS.mobile]: mobileTs(tokens),
    [OUTPUTS.setup]: setupCss(tokens),
  };
}
