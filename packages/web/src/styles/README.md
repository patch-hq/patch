# Web styles

The app's stylesheet. `src/index.css` is only the manifest: it imports the
fonts, the highlight.js themes and Tailwind's preflight, then every file here in
cascade order. Nothing else goes in it.

## Layers

Imported in this order, so a later layer overrides an earlier one at the same
specificity.

| Folder        | Holds                                                                                                                                                                                                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens/`     | `tokens.json` (the source of the themed colours, shadows, corners and spacing, for web, the phone and the desktop's first-run page), `tokens.generated.css` (its web output; `node scripts/gen-tokens.mjs` rewrites it), `color.css` (fixed palettes) and `scale.css` (type, fonts, layers, layout sizes) |
| `base/`       | the reset, scrollbars, body text, `.display` and `.mono`                                                                                                                                                                                                                                                  |
| `primitives/` | reusable pieces with no feature in their name: buttons, chips, menus, modals, tooltips, toasts, banners, status badges, page heads, setting rows, toggles, the date-time field, markdown                                                                                                                  |
| `shell/`      | the frame every route sits in: window chrome, panes and tabs, the sidebar, the menu bar                                                                                                                                                                                                                   |
| `features/`   | one folder or file per feature, named after it                                                                                                                                                                                                                                                            |

## Using the primitives

- Buttons: `btn`, plus `btn-primary`, `btn-danger` or `btn-ghost`
  (`btn-ghost btn-danger` for a quiet destructive action), and `btn-lg` for
  dialog and page buttons.
- Small pill controls: `chip`, with `selected` for the pressed choice.
- Dropdowns: `<Select>` (components/Select.tsx), never a bare `<select>`; lint
  refuses one. A class on it only places it.
- Small static labels: `tag`, with `tag-accent`, `tag-waiting`, `tag-permission`
  or `tag-danger` for the tone (`<Tag tone>` in `components/Tag.tsx`).
- Floating lists: `menu` on the surface and `menu-item` on each row,
  `menu-sep` between groups.

- Dialogs: `<Modal>` (components/Modal.tsx) owns the scrim, `role="dialog"`,
  Escape, Enter, the focus trap and focus restore; callers pass only the card's
  content. Pop-ups hanging off a button: `<MenuButton>`, which draws its panel
  as a `<Popover>` (portalled, placed on the side with room, dismissed on a
  press outside or Escape), so the panel's class sizes it and never positions it.

A feature class sits beside the primitive (`class="btn btn-primary pads-new"`)
and only places it or adds what is genuinely its own. If a feature needs a
button that looks different, the difference belongs in the primitive as a
modifier, not in a one-off.

## Rules

The conventions:

- Every file is imported exactly once, in layer order.
- No file over 1200 lines; split a big one by component.
- Colours come from `tokens/tokens.json` (themed) or `tokens/color.css` (fixed). A shade of a token is
  `color-mix(in srgb, var(--token) N%, transparent)`.
- UI text sizes come from the type scale (`--text-min` to `--text-lg`); only
  display headings above 18px set their own size.
- Corners on the scale use the radius tokens.
- A `z-index` above 10 uses a `--z-*` layer token, with a small offset where two
  things in one layer must stack.

`definedTokens.test.ts` adds that every `var()` names a token that exists and no
defined token hides behind a fallback. `minFontSize.test.ts` holds the 14px
floor.

Tests that need the whole stylesheet read it with `readAppCss()`, or
`readAppCssResolved()` to see scale tokens as their values (`styles/readAppCss.ts`).
