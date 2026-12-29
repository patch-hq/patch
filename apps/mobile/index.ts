// App entry. The handover push task must be defined before anything else runs:
// when a silent push starts the app with no UI, this module is all that loads
// before the task is called (spec/05 § Handover).
import './src/clientPlatform';
import { defineHandoverTask } from './src/lib/handover';
import { defineCallAwakeTask } from './src/lib/callAwake';
import { defineRingWakeTask } from './src/lib/ringWake';
import { defineHomeActionTask } from './src/lib/homeActions';
import { installRelayTransport } from './src/lib/relayTransport';

defineHandoverTask();
defineCallAwakeTask();
defineRingWakeTask();
defineHomeActionTask();

// Before anything makes a request, with a screen or without one: a device paired through a
// relay reaches its server by a placeholder address this teaches `fetch` and `WebSocket` to carry.
installRelayTransport();

// eslint-disable-next-line import/first
import 'expo-router/entry';
