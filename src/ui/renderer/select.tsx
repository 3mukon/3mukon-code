import { ChevronDown } from './icons';

export interface SelectOption {
  value: string;
  label: string;
  // What the choice shows of the option where it sits, when shorter than the label its list shows.
  short?: string;
}

interface SelectProps {
  // What the choice is about, in words, for VoiceOver and the tooltip.
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  // Called as the user reaches for the choice, by pointer or keyboard, as to retry a list that failed.
  onOpen?: () => void;
}

// A compact choice of one option: the chosen option's text in small type with a chevron after it,
// which keeps its left edge whatever the text's width, and whose list opens just below it, from that
// edge. A select in Chromium's customizable appearance lies over the text, invisible but for its focus
// ring and its list, a popover anchored to it; so the keyboard and VoiceOver handle it as any select,
// while the text truncates as the select's own would not. The select takes the text's size, never its
// longest option's, and clips its own invisible label to it, so that it covers nothing beside the text.
export function Select({ label, value, options, onChange, onOpen }: SelectProps) {
  const chosen = options.find((option) => option.value === value);
  return (
    <span className="relative flex min-w-0 items-center gap-0.5 rounded-md px-1 text-[11px] text-faint hover:text-ink">
      <span aria-hidden="true" className="min-w-0 truncate">
        {chosen?.short ?? chosen?.label}
      </span>
      <ChevronDown className="size-3 shrink-0" />
      <select
        aria-label={label}
        title={label}
        value={value}
        onPointerDown={onOpen}
        onFocus={onOpen}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        className="absolute inset-0 m-0 size-full min-h-0 min-w-0 overflow-hidden rounded-md border-0 bg-transparent p-0 text-transparent [appearance:base-select] [&_option]:block [&_option]:truncate [&_option]:rounded-[4px] [&_option]:px-2 [&_option]:text-[13px] [&_option]:leading-6 [&_option]:text-ink [&_option:focus-visible]:bg-selected [&_option:focus-visible]:outline-none [&_option:hover]:bg-hover [&_option::checkmark]:mr-1.5 [&::picker-icon]:hidden [&::picker(select)]:mt-1 [&::picker(select)]:max-w-60 [&::picker(select)]:rounded-md [&::picker(select)]:border [&::picker(select)]:border-dashed [&::picker(select)]:border-menu-line [&::picker(select)]:paper [&::picker(select)]:p-1 [&::picker(select)]:shadow-none [&::picker(select)]:[appearance:base-select]"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}
