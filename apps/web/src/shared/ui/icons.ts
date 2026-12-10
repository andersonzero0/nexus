/**
 * The ONLY place that imports `lucide-react` (ESLint `no-restricted-imports` + dependency-cruiser `web-icons-single-site`).
 * Product code imports the named icons below, so the icon set can be swapped here without touching a screen (Principle IV).
 *
 * Every icon is decorative by default (`aria-hidden`); stroke and size come from tokens (`--nx-icon-stroke`, `--nx-icon-{sm,md,lg}`).
 * The accessible meaning always comes from adjacent text or an explicit `aria-label` on the control.
 */
import { createElement, type ComponentType, type CSSProperties, type SVGAttributes } from "react";
import {
  Activity as LActivity,
  Menu as LMenu,
  ScrollText as LScrollText,
  ArrowLeft as LArrowLeft,
  ArrowRight as LArrowRight,
  Ban as LBan,
  BadgeCheck as LBadgeCheck,
  Bot as LBot,
  ListTree as LListTree,
  Check as LCheck,
  ChevronDown as LChevronDown,
  ChevronLeft as LChevronLeft,
  ChevronRight as LChevronRight,
  CircleAlert as LCircleAlert,
  CircleCheck as LCircleCheck,
  CircleDashed as LCircleDashed,
  CirclePause as LCirclePause,
  CirclePlay as LCirclePlay,
  CircleQuestionMark as LCircleQuestionMark,
  CircleSlash as LCircleSlash,
  CircleStop as LCircleStop,
  CircleX as LCircleX,
  Clock as LClock,
  Cpu as LCpu,
  ExternalLink as LExternalLink,
  Eye as LEye,
  Folder as LFolder,
  Globe as LGlobe,
  Group as LGroup,
  Hammer as LHammer,
  LayoutDashboard as LLayoutDashboard,
  HardDrive as LHardDrive,
  Hourglass as LHourglass,
  Keyboard as LKeyboard,
  LayoutGrid as LLayoutGrid,
  Link as LLink,
  Loader as LLoader,
  Lock as LLock,
  LogOut as LLogOut,
  Maximize2 as LMaximize2,
  MemoryStick as LMemoryStick,
  Monitor as LMonitor,
  Moon as LMoon,
  MoreHorizontal as LMoreHorizontal,
  Pencil as LPencil,
  Play as LPlay,
  Plug as LPlug,
  Plus as LPlus,
  Power as LPower,
  RectangleHorizontal as LRectangle,
  RotateCw as LRotateCw,
  Search as LSearch,
  Settings as LSettings,
  ShieldAlert as LShieldAlert,
  ShieldCheck as LShieldCheck,
  Sparkles as LSparkles,
  Square as LSquare,
  SquarePen as LSquarePen,
  StickyNote as LStickyNote,
  Sun as LSun,
  SunMoon as LSunMoon,
  Terminal as LTerminal,
  Trash2 as LTrash2,
  TriangleAlert as LTriangleAlert,
  Type as LType,
  Unlink as LUnlink,
  Unplug as LUnplug,
  X as LX,
  ZapOff as LZapOff,
  type LucideIcon,
} from "lucide-react";

export type IconSize = "sm" | "md" | "lg";
export interface IconProps extends Omit<SVGAttributes<SVGSVGElement>, "ref"> {
  /** Token size: sm 14 px, md 16 px (default), lg 20 px. */
  size?: IconSize;
}
export type NexusIcon = ComponentType<IconProps>;

const wrap = (Base: LucideIcon, displayName: string): NexusIcon => {
  const Icon: NexusIcon = ({ size = "md", style, ...rest }) => {
    const sized: CSSProperties = { width: `var(--nx-icon-${size})`, height: `var(--nx-icon-${size})`, strokeWidth: "var(--nx-icon-stroke)", flexShrink: 0, ...style };
    return createElement(Base, { "aria-hidden": rest["aria-label"] === undefined ? true : undefined, ...rest, style: sized });
  };
  Icon.displayName = displayName;
  return Icon;
};

// ---- Product icons ----------------------------------------------------------------------------------------------
export const AgentIcon = wrap(LBot, "AgentIcon");
export const MachineIcon = wrap(LHardDrive, "MachineIcon");
export const DesktopIcon = wrap(LMonitor, "DesktopIcon");
export const BrowserIcon = wrap(LGlobe, "BrowserIcon");
export const TerminalIcon = wrap(LTerminal, "TerminalIcon");
export const FolderIcon = wrap(LFolder, "FolderIcon");
export const PlugIcon = wrap(LPlug, "PlugIcon");
export const ShieldIcon = wrap(LShieldCheck, "ShieldIcon");
export const PlayIcon = wrap(LPlay, "PlayIcon");
export const NewChatIcon = wrap(LSquarePen, "NewChatIcon");
export const StopIcon = wrap(LSquare, "StopIcon");
export const RestartIcon = wrap(LRotateCw, "RestartIcon");
export const EditIcon = wrap(LPencil, "EditIcon");
export const DeleteIcon = wrap(LTrash2, "DeleteIcon");
export const ApprovalIcon = wrap(LShieldAlert, "ApprovalIcon");
export const LinkIcon = wrap(LLink, "LinkIcon");
export const UnlinkIcon = wrap(LUnlink, "UnlinkIcon");
export const SearchIcon = wrap(LSearch, "SearchIcon");
export const PlusIcon = wrap(LPlus, "PlusIcon");
export const FitIcon = wrap(LMaximize2, "FitIcon");
export const TidyIcon = wrap(LLayoutGrid, "TidyIcon");
export const NoteIcon = wrap(LStickyNote, "NoteIcon");
export const TextIcon = wrap(LType, "TextIcon");
export const ArrowIcon = wrap(LArrowRight, "ArrowIcon");
export const BackIcon = wrap(LArrowLeft, "BackIcon");
export const RectIcon = wrap(LRectangle, "RectIcon");
export const GroupIcon = wrap(LGroup, "GroupIcon");
export const ThemeIcon = wrap(LSunMoon, "ThemeIcon");
export const SunIcon = wrap(LSun, "SunIcon");
export const MoonIcon = wrap(LMoon, "MoonIcon");
export const SignOutIcon = wrap(LLogOut, "SignOutIcon");
export const SettingsIcon = wrap(LSettings, "SettingsIcon");
export const CpuIcon = wrap(LCpu, "CpuIcon");
export const MemoryIcon = wrap(LMemoryStick, "MemoryIcon");
export const ListIcon = wrap(LListTree, "ListIcon");
export const KeyboardIcon = wrap(LKeyboard, "KeyboardIcon");
export const EyeIcon = wrap(LEye, "EyeIcon");
export const MoreIcon = wrap(LMoreHorizontal, "MoreIcon");
export const CloseIcon = wrap(LX, "CloseIcon");
export const MenuIcon = wrap(LMenu, "MenuIcon");
export const CheckIcon = wrap(LCheck, "CheckIcon");
export const ChevronDownIcon = wrap(LChevronDown, "ChevronDownIcon");
export const ChevronLeftIcon = wrap(LChevronLeft, "ChevronLeftIcon");
export const ChevronRightIcon = wrap(LChevronRight, "ChevronRightIcon");
// navigation
export const HomeIcon = wrap(LLayoutDashboard, "HomeIcon");
export const DashboardIcon = wrap(LLayoutDashboard, "DashboardIcon");
export const ExecutionsIcon = wrap(LActivity, "ExecutionsIcon");
export const AuditIcon = wrap(LScrollText, "AuditIcon");
export const ProvidersIcon = wrap(LSparkles, "ProvidersIcon");
export const ExternalLinkIcon = wrap(LExternalLink, "ExternalLinkIcon");

// ---- Status icons: one distinct shape per value inside a domain (FR-006) ------------------------------------------
export const StatusIcons = {
  clock: wrap(LClock, "StatusClock"),
  loader: wrap(LLoader, "StatusLoader"),
  play: wrap(LCirclePlay, "StatusPlay"),
  attention: wrap(LShieldAlert, "StatusAttention"),
  pause: wrap(LCirclePause, "StatusPause"),
  check: wrap(LCircleCheck, "StatusCheck"),
  failed: wrap(LCircleX, "StatusFailed"),
  cancelled: wrap(LBan, "StatusCancelled"),
  warning: wrap(LTriangleAlert, "StatusWarning"),
  unknown: wrap(LCircleQuestionMark, "StatusUnknown"),
  building: wrap(LHammer, "StatusBuilding"),
  power: wrap(LPower, "StatusPower"),
  stopped: wrap(LCircleStop, "StatusStopped"),
  stopping: wrap(LHourglass, "StatusStopping"),
  restarting: wrap(LRotateCw, "StatusRestarting"),
  deleting: wrap(LTrash2, "StatusDeleting"),
  unavailable: wrap(LCircleSlash, "StatusUnavailable"),
  disconnected: wrap(LUnplug, "StatusDisconnected"),
  locked: wrap(LLock, "StatusLocked"),
  linked: wrap(LLink, "StatusLinked"),
  unlinked: wrap(LUnlink, "StatusUnlinked"),
  busy: wrap(LActivity, "StatusBusy"),
  verified: wrap(LBadgeCheck, "StatusVerified"),
  dashed: wrap(LCircleDashed, "StatusDashed"),
  alert: wrap(LCircleAlert, "StatusAlert"),
  interrupted: wrap(LZapOff, "StatusInterrupted"),
  sparkle: wrap(LSparkles, "StatusSparkle"),
  chevronRight: wrap(LChevronRight, "StatusChevron"),
} as const;
export type StatusIconKey = keyof typeof StatusIcons;
