// Wiederverwendbare UI-Bausteine der TodoList.
// Alles Styling bleibt in src/App.css; die Komponenten setzen ausschliesslich
// dort bereits vorhandene Klassennamen und reichen restliche DOM-Props durch.
//
// Import in App.tsx: import { IconButton, Modal, PencilIcon } from "./ui";
//
// Neue UI wird zuerst aus diesen Bausteinen gebaut. Eine neue Komponente
// entsteht erst, wenn ein Muster zum zweiten Mal auftaucht — siehe STYLEGUIDE.md.

export {
  BoardViewIcon,
  ChartIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockViewIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  LaneDoneIcon,
  LaneProgressIcon,
  LaneWaitingIcon,
  LaneTodoIcon,
  ListViewIcon,
  MinusIcon,
  NoteIcon,
  PencilIcon,
  PlusIcon,
  ReviewIcon,
  RepeatIcon,
  SlidersIcon,
  TagIcon,
  TrashIcon,
  UndoIcon,
  UpdateIcon,
} from "./icons";

export { IconButton } from "./IconButton";
export type { IconButtonProps, IconButtonVariant } from "./IconButton";

export { FilterChip } from "./FilterChip";
export type { FilterChipProps, FilterChipVariant } from "./FilterChip";

export { CategorySelect } from "./CategorySelect";
export type { CategorySelectProps } from "./CategorySelect";

export { TypeSelect } from "./TypeSelect";
export type { TypeSelectProps } from "./TypeSelect";

export { RecurrenceSelect } from "./RecurrenceSelect";
export type { RecurrenceSelectProps } from "./RecurrenceSelect";

export { RecurrenceMark } from "./RecurrenceMark";
export type { RecurrenceMarkProps } from "./RecurrenceMark";

export { TypeFilterBar } from "./TypeFilterBar";
export type { TypeFilterBarProps, TypeFilterValue } from "./TypeFilterBar";

export { TagFilterSelect } from "./TagFilterSelect";
export type { TagFilterSelectProps } from "./TagFilterSelect";

export { ChecklistBadge } from "./ChecklistBadge";
export type { ChecklistBadgeProps, ChecklistBadgeVariant } from "./ChecklistBadge";

export { DueDateBadge } from "./DueDateBadge";
export type { BadgeVariant, DueDateBadgeProps } from "./DueDateBadge";

export { CategoryBadge, CATEGORY_BADGE_FALLBACK } from "./CategoryBadge";
export type { CategoryBadgeProps, CategoryBadgeVariant } from "./CategoryBadge";

export { TypeBadge } from "./TypeBadge";
export type { TypeBadgeProps, TypeBadgeVariant } from "./TypeBadge";

export { TagChip } from "./TagChip";
export type { TagChipProps, TagChipVariant } from "./TagChip";

export { Modal } from "./Modal";
export type { ModalProps, ModalVariant } from "./Modal";

export { ColorPicker } from "./ColorPicker";
export type { ColorPickerProps } from "./ColorPicker";

export { TimeKindSelect } from "./TimeKindSelect";
export type { TimeKindSelectProps } from "./TimeKindSelect";

export { Markdown } from "./Markdown";
export type { MarkdownProps } from "./Markdown";

export { InlineEditInput } from "./InlineEditInput";
export type { InlineEditInputProps } from "./InlineEditInput";
