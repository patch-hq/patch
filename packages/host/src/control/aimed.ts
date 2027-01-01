// Input to a screen or a page is aimed at the picture the agent looked at. Allowed late, it is not run: the
// picture is old by then, so the agent is told to ask again (`NOT_RUN.aimed`).

import type { RouteDef } from '@patch/wire/control';
import {
  browserClick,
  browserDialog,
  browserFillForm,
  browserInteract,
  browserKey,
  browserMouse,
  browserSelect,
  browserType,
  browserUpload,
  screenAct,
  screenKeys,
  screenMouse,
  screenType,
} from '@patch/wire/control';

export const AIMED: ReadonlySet<RouteDef> = new Set<RouteDef>([
  screenAct,
  screenMouse,
  screenKeys,
  screenType,
  browserClick,
  browserMouse,
  browserKey,
  browserType,
  browserFillForm,
  browserSelect,
  browserUpload,
  browserInteract,
  browserDialog,
]);
