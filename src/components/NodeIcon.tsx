import {
  AlignLeft,
  Bell,
  Bot,
  CalendarClock,
  Code2,
  Database,
  FilePenLine,
  Filter,
  Flag,
  GitFork,
  GitMerge,
  Globe,
  Hourglass,
  Instagram,
  Mail,
  MessageSquareCode,
  Play,
  Repeat,
  Search,
  SearchCheck,
  Send,
  Signpost,
  SlidersHorizontal,
  Split,
  Table2,
  Timer,
  Webhook,
  Youtube,
  Box,
} from 'lucide-react';
import React from 'react';

const ICON_MAP: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  Play,
  CalendarClock,
  Webhook,
  Timer,
  Bot,
  MessageSquareCode,
  SearchCheck,
  FilePenLine,
  GitFork,
  AlignLeft,
  Split,
  Signpost,
  GitMerge,
  Filter,
  Repeat,
  Hourglass,
  SlidersHorizontal,
  Code2,
  Globe,
  Search,
  Send,
  Mail,
  Table2,
  Instagram,
  Youtube,
  Database,
  Bell,
  Flag,
};

export function NodeIcon({
  name,
  className = 'w-4 h-4',
  style,
}: {
  name: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const Icon = ICON_MAP[name] ?? Box;
  return <Icon className={className} style={style} aria-hidden="true" />;
}
