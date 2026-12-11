import {
  ArrowLeftRight,
  Bot,
  CircleCheck,
  CircleX,
  Clock,
  CornerDownLeft,
  Eye,
  Flag,
  Info,
  LayoutPanelTop,
  Link2,
  ListChecks,
  Minimize2,
  Phone,
  Shield,
  SquareTerminal,
  StickyNote,
  Target,
  Unplug,
  Zap,
  type LucideIcon,
} from 'lucide-react-native';
import type { LineFormat, LineIcon } from '@patch/wire/rows';
import { permissionModeShortLabel } from '../../../lib/permissionModes';
import { formatReset } from '../../../lib/usage';
import { clock } from '../status/useAwareItems';

/** The icon each kind of line draws. */
export const ICONS: Record<LineIcon, LucideIcon> = {
  compact: Minimize2,
  shield: Shield,
  swap: ArrowLeftRight,
  link: Link2,
  unplug: Unplug,
  target: Target,
  zap: Zap,
  clock: Clock,
  eye: Eye,
  list: ListChecks,
  check: CircleCheck,
  x: CircleX,
  pad: LayoutPanelTop,
  flag: Flag,
  bot: Bot,
  terminal: SquareTerminal,
  return: CornerDownLeft,
  phone: Phone,
  note: StickyNote,
  info: Info,
};

export const FORMAT: LineFormat = {
  clock,
  reset: (ms) => formatReset(ms),
  approval: permissionModeShortLabel,
};
