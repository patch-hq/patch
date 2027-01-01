// The screen, the signed-in browser and the devices: each has its own setting.

import { z } from 'zod';
import { computerName, optStr, path, quote, request, str, strict, text, WHO } from '../define.js';

const on = { computer: str };
const onComputer = (s: { computer: string }, n: Parameters<typeof computerName>[0]) =>
  text('Computer', computerName(n, s.computer));

export const SCREEN_REQUESTS = {
  'screen.use': request({
    group: 'screen',
    allows: 'use this screen',
    title: 'Use the screen, mouse and keyboard',
    /** `patch`: what it operates is Patch itself, where cards are answered and settings changed. */
    subject: strict({ ...on, change: optStr, patch: z.literal(true).optional() }),
    reach: (s) => (s.patch ? 'none' : 'all'),
    every: (s) => s.patch === true,
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Does', s.patch && s.change ? `In the Patch app: ${s.change}` : s.change),
    ],
  }),
  'browser.use': request({
    group: 'browser',
    allows: 'use your signed-in browser',
    title: 'Use your signed-in browser',
    /** `turn`: the turn the site is opened for. */
    subject: strict({ ...on, site: str, turn: str }),
    reach: 'all',
    lasts: true,
    details: (s, n) => [...onComputer(s, n), ...quote('Site', s.site)],
  }),
  'device.phone': request({
    group: 'devices',
    ...WHO.devices,
    title: 'Use your phone',
    subject: strict({ does: str }),
    details: (s) => text('Does', s.does),
  }),
  'device.speak': request({
    group: 'devices',
    ...WHO.devices,
    title: 'Speak out loud',
    subject: strict({ device: str, says: str }),
    details: (s) => [...text('Device', s.device), ...quote('Says', s.says)],
  }),
  'device.show': request({
    group: 'devices',
    ...WHO.devices,
    title: 'Show something on a screen',
    subject: strict({ screen: str, shows: str }),
    details: (s) => [...text('Screen', s.screen), ...quote('Shows', s.shows)],
  }),
  'browser.signins': request({
    group: 'accounts',
    ...WHO.accounts,
    title: 'Copy sign-ins from your browser',
    subject: strict({
      ...on,
      op: z.enum(['get', 'save', 'set', 'load', 'clear']),
      sites: z.union([z.literal('all'), z.array(str)]),
      names: optStr,
      file: optStr,
    }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text(
        'Does',
        {
          get: 'Gives them to the agent',
          save: 'Saves them to a file',
          set: 'Changes them',
          load: 'Changes them to what a file holds',
          clear: 'Clears them',
        }[s.op],
      ),
      ...(s.sites === 'all'
        ? text('Sites', 'Every site in the browser')
        : quote('Sites', s.sites.join('\n') || 'None')),
      ...quote('Names', s.names),
      ...path('File', s.file),
      ...text('Goes to', s.op === 'get' ? 'This agent' : undefined),
    ],
  }),
};
