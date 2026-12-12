import {
  Bot,
  CalendarClock,
  Eye,
  Globe,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react-native';
import type { LiveKind } from '@patch/wire';

/** The icon that says which kind of live thing a chip counts; the same five as the web's chips. */
export const LIVE_ICON: Record<LiveKind, LucideIcon> = {
  agent: Bot,
  watch: Eye,
  process: SquareTerminal,
  browser: Globe,
  tick: CalendarClock,
};
