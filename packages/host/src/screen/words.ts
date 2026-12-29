// What one screen call would do, as a person reads it before allowing it. Text an app or an agent chose is in
// quotes, with its line breaks written out.

import { addressWords } from '@patch/wire';
import type { PointerRequest, ScreenAction, ScreenElement } from './driver.js';

const said = (text: string): string => JSON.stringify(text);

export const openWords = (target: { app?: string; path?: string; url?: string }): string =>
  target.app !== undefined
    ? `Open the app ${said(target.app)}`
    : `Open ${said(target.path ?? addressWords(target.url ?? ''))}`;

export const lookWords = ({ app }: { app?: string }): string =>
  `Read everything in ${app === undefined ? 'the app in front' : said(app)}`;

// `seen` is the control as the chat last read it: a ref from anywhere else has no name to show.
export function actWords(
  { ref, action, value }: { ref: string; action: ScreenAction; value?: string },
  seen: { app: string; element: ScreenElement } | undefined,
): string {
  const what =
    seen === undefined
      ? `the control ${said(ref)}, which it has not read`
      : `the ${seen.element.role} ${said(seen.element.name ?? '')} in ${said(seen.app)}`;
  return {
    press: `Press ${what}`,
    focus: `Move the keyboard to ${what}`,
    set_value: `Put ${said(value ?? '')} in ${what}`,
    show_menu: `Open the menu of ${what}`,
    raise: `Bring ${what} to the front`,
  }[action];
}

export function mouseWords(req: PointerRequest): string {
  const at = `${req.x}, ${req.y}`;
  const words = {
    click: `Click at ${at}`,
    double_click: `Double-click at ${at}`,
    right_click: `Right-click at ${at}`,
    move: `Move the mouse to ${at}`,
    drag: `Drag from ${at} to ${req.toX}, ${req.toY}`,
    scroll: `Scroll by ${req.scrollX ?? 0}, ${req.scrollY ?? 0} at ${at}`,
  }[req.action];
  return `${words} in its last picture of the screen`;
}

export const keysWords = ({ keys }: { keys: string[] }): string =>
  `Press ${keys.map(said).join(', then ')}`;

export const typeWords = ({ text }: { text: string }): string => `Type ${said(text)}`;
