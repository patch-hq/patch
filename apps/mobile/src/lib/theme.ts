// Visual system mirrors the desktop app (spec/14 § Visual system, spec/15 §
// Visual language). Warm paper ground, white cards and the leaf-green accent in
// LIGHT; a warm dark translation of the same brand in DARK. Both palettes are
// generated with web's from packages/web/src/styles/tokens/tokens.json.
// Components read the ACTIVE palette via useTheme() (which follows the OS
// colour scheme) rather than importing a static object — so the same screen
// renders correctly in either scheme. Fonts / type / radii / space are
// scheme-independent and stay plain exports.

import { Platform, useColorScheme, type ColorSchemeName } from 'react-native';

import { darkColors, lightColors, radii, space } from './palette.generated';

// Palette, radii and space are generated from the shared token source.
export { darkColors, lightColors, radii, space };

/** The shape every palette satisfies; light is the reference. */
export type ThemeColors = { [K in keyof typeof lightColors]: string };

// Scheme-INDEPENDENT colours: things that are the same in light and dark by
// design, so they are not palette tokens (the palette test requires every token
// to differ between schemes). Text on the `shade` scrim is light in both
// schemes because the scrim is near-black in both; a drop shadow and the
// backdrop behind a live camera preview are black in both.
export const fixed = {
  onShade: '#ffffff',
  onShade2: '#d8d2c4',
  shadow: '#000000',
  camera: '#000000',
  backdrop: 'rgba(0, 0, 0, 0.5)',
  // The full-screen image viewer's near-opaque ground.
  lightbox: 'rgba(0, 0, 0, 0.92)',
  // Round call controls on the scrim (voice-call overlay): rest / pressed / on.
  control: '#222222',
  controlPressed: '#444444',
  controlOn: '#888888',
  // The call strip is a dark band in both schemes.
  stripGround: '#1f1c17',
  stripButton: '#2c2820',
  stripButtonMuted: '#555049',
  stripText: '#cfc8b8',
  stripAccent: '#a9d391',
  stripOn: '#f4f0e4',
  // Sign-in map overlay: drawn over light map tiles in both schemes.
} as const;

// Pure scheme → palette resolver (unit-testable without a renderer). A null /
// undefined scheme (OS setting unknown) resolves to light — the app's default
// identity — which is a deliberate choice, not an error-hiding fallback.
export function resolveTheme(scheme: ColorSchemeName | null): ThemeColors {
  return scheme === 'dark' ? darkColors : lightColors;
}

// The active palette, following the OS light/dark setting. Components call this
// at the top of their render and read `colors.*` from the result.
export function useTheme(): ThemeColors {
  return resolveTheme(useColorScheme());
}

/**
 * A `/skill` chip's colours (spec/15 § Skill chips). One source for the composer's
 * literal pill and the sent message's named pill, so both follow the palette together.
 * `fill` is the composer's tinted pill; a sent message's pill sits on the message's own
 * tint, so it takes `raised` with an `border` edge instead.
 */
export function skillChipColors(c: ThemeColors): {
  fill: string;
  raised: string;
  border: string;
  text: string;
  providerText: string;
  radius: number;
} {
  return {
    fill: c.accentSoft,
    raised: c.paperRaised,
    border: c.accentSoft,
    text: c.leaf,
    providerText: c.waiting,
    radius: radii.pill,
  };
}

/** The lift of a floating card (menu, picker) over the screen. */
export const shadows = {
  popover: {
    elevation: 8,
    shadowColor: fixed.shadow,
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
} as const;

/** The smallest tap area any control gets, in dp (Android's minimum touch target), at every font scale. */
export const TAP_TARGET = 48;

/** Content style for a tab's list: room under the last row so the raised New chat button, which overlaps the list by 16, never covers it. */
export const listBottomInset = { paddingBottom: space.xxl } as const;

/**
 * Minimum text size, mirroring web's `--text-min` (spec/14 § Legibility). NO UI
 * string renders smaller than this on any surface, however secondary — the
 * counterpart to `space`/`radii`: a scale value, never a one-off literal.
 * Anything below it goes through here so the floor is raised in one place.
 */
export const textMin = 14;

/** The height of a one-line field in a form: a text box and a dropdown stand level. */
export const fieldHeight = 48;

/**
 * A face by the name each platform knows it as. The files are embedded in the
 * binary (app.config.ts APP_FONTS), so both names resolve from the first frame:
 * Android names a family after its file, iOS after the font's PostScript name.
 */
const face = (file: string, postScript: string): string =>
  Platform.OS === 'ios' ? postScript : file;

export const fonts = {
  // Italic Fraunces is the wordmark only — it is the logo, as on desktop.
  brand: face('Fraunces_500Medium_Italic', 'Fraunces-MediumItalic'),
  brandLight: face('Fraunces_400Regular_Italic', 'Fraunces-Italic'),
  // Upright Fraunces: screen titles, chat titles, empty-state titles —
  // desktop's page and chat titles.
  display: face('Fraunces_500Medium', 'Fraunces-Medium'),
  body: face('Inter_400Regular', 'Inter-Regular'),
  bodyMedium: face('Inter_500Medium', 'Inter-Medium'),
  bodyBold: face('Inter_600SemiBold', 'Inter-SemiBold'),
  // Code ONLY — code blocks, inline code, tool-call args/output, diffs, the
  // file editor, the terminal, script fields. Never labels, paths, ids,
  // timestamps or status text; the lint rule in eslint.config.mjs holds the line.
  mono: face('JetBrainsMono_400Regular', 'JetBrainsMono-Regular'),
} as const;

/**
 * The shared type styles (spec/15 § Visual language). Screens spread one of
 * these and add a colour — never a one-off family/size pairing — so every
 * surface reads in the same soft, desktop-like system: sentence-case section
 * headers in the body face, upright Fraunces titles, Inter for everything a
 * person reads, mono for code alone. Colour is not part of a type style
 * because it follows the scheme (`useTheme()`).
 */
export const typography = {
  /** The "patch" wordmark — the one italic. */
  wordmark: { fontFamily: fonts.brand, fontSize: 24 },
  /** A screen's own title (Settings, Jobs, New chat, a host tool). */
  screenTitle: { fontFamily: fonts.display, fontSize: 24, lineHeight: 30 },
  /** A chat's title in its header, a sheet or modal title, an empty state. */
  title: { fontFamily: fonts.display, fontSize: 20, lineHeight: 26 },
  /** A group label over a list or card: sentence case, body face. */
  sectionHeader: { fontFamily: fonts.bodyBold, fontSize: 14, lineHeight: 20 },
  /** The quiet header over a group of rows. */
  groupHeader: { fontFamily: fonts.bodyBold, fontSize: 15, lineHeight: 21 },
  /** Running text. */
  body: { fontFamily: fonts.body, fontSize: 16, lineHeight: 24 },
  /** A row's or card's name. */
  rowTitle: { fontFamily: fonts.bodyMedium, fontSize: 16, lineHeight: 22 },
  /** A button or control label. */
  label: { fontFamily: fonts.bodyMedium, fontSize: 15 },
  /** Second line under a row title: preview, subtitle. */
  secondary: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20 },
  /** Metadata: folder crumbs, times, status words, counts, ids, paths. */
  meta: { fontFamily: fonts.body, fontSize: textMin, lineHeight: 18 },
  /** Code — see `fonts.mono` for where that is. */
  code: { fontFamily: fonts.mono, fontSize: textMin, lineHeight: 19 },
} as const;
