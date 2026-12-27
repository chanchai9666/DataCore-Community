import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

export interface AppSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
  description?: string;
}

export interface AnchoredPopoverStyle {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

export function computeAnchoredPopoverStyle(
  rect: DOMRect,
  minWidth: number,
  estimatedHeight: number
): AnchoredPopoverStyle {
  const spaceBelow = window.innerHeight - rect.bottom;
  const openDownward = spaceBelow >= estimatedHeight || spaceBelow >= rect.top;
  const width = Math.max(rect.width, minWidth);
  const left = Math.min(rect.left, Math.max(8, window.innerWidth - width - 8));

  if (openDownward) {
    return {
      top: rect.bottom + 4,
      left,
      width,
      maxHeight: Math.max(120, spaceBelow - 12),
    };
  }
  return {
    bottom: Math.max(8, window.innerHeight - rect.top + 4),
    left,
    width,
    maxHeight: Math.max(120, rect.top - 12),
  };
}

export interface AppSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: AppSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  noMatchText?: string;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  popoverClassName?: string;
  optionClassName?: string;
  popoverMinWidth?: number;
  leftIcon?: React.ReactNode;
  style?: React.CSSProperties;
  id?: string;
  name?: string;
  title?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'data-testid'?: string;
  popoverTestId?: string;
  renderValue?: (selected: AppSelectOption | undefined) => React.ReactNode;
  renderOption?: (option: AppSelectOption, isSelected: boolean) => React.ReactNode;
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'h-[28px] px-2 text-[11px]',
  sm: 'h-[30px] px-2.5 text-xs',
  md: 'h-[34px] px-2.5 text-[13px]',
};

export const AppSelect: React.FC<AppSelectProps> = ({
  value,
  onChange,
  options,
  placeholder = '—',
  disabled = false,
  searchable = false,
  searchPlaceholder = 'Search...',
  noMatchText = 'No matches',
  size = 'md',
  className = '',
  popoverClassName = '',
  optionClassName = '',
  popoverMinWidth = 140,
  leftIcon,
  style,
  id,
  title,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'data-testid': dataTestId,
  popoverTestId,
  renderValue,
  renderOption,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [popoverPos, setPopoverPos] = useState<AnchoredPopoverStyle>({
    top: 0,
    left: 0,
    width: popoverMinWidth,
    maxHeight: 260,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    if (!searchable) return options;
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q) ||
        (opt.description && opt.description.toLowerCase().includes(q)) ||
        (opt.group && opt.group.toLowerCase().includes(q))
    );
  }, [options, query, searchable]);

  const findNextEnabledIndex = (start: number, step: 1 | -1): number => {
    if (filteredOptions.length === 0) return -1;
    let idx = start;
    while (idx >= 0 && idx < filteredOptions.length) {
      if (!filteredOptions[idx].disabled) return idx;
      idx += step;
    }
    return -1;
  };

  useEffect(() => {
    if (!isOpen) return;
    const selectedIdx = filteredOptions.findIndex(
      (opt) => opt.value === value && !opt.disabled
    );
    if (selectedIdx >= 0) {
      setActiveIndex(selectedIdx);
    } else {
      const firstEnabled = findNextEnabledIndex(0, 1);
      setActiveIndex(firstEnabled >= 0 ? firstEnabled : 0);
    }
  }, [isOpen, query, value, filteredOptions]);

  const portalContainer = isOpen
    ? ((triggerRef.current?.closest('[role="dialog"], [role="alertdialog"]') as HTMLElement | null) ??
        document.body)
    : document.body;

  useEffect(() => {
    if (!isOpen) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const estimatedHeight = Math.min(
        300,
        Math.max(80, options.length * 32 + (searchable ? 52 : 16))
      );
      let pos = computeAnchoredPopoverStyle(rect, popoverMinWidth, estimatedHeight);
      if (portalContainer !== document.body) {
        const cs = window.getComputedStyle(portalContainer);
        const isActiveProp = (val: string | undefined) => Boolean(val && val !== 'none');
        const hasContainingBlock =
          isActiveProp(cs.transform) ||
          isActiveProp(cs.perspective) ||
          isActiveProp(cs.filter) ||
          isActiveProp(cs.backdropFilter) ||
          cs.willChange === 'transform';
        if (hasContainingBlock) {
          const cRect = portalContainer.getBoundingClientRect();
          pos = {
            ...pos,
            left: pos.left - cRect.left,
            top: pos.top !== undefined ? pos.top - cRect.top : undefined,
            bottom:
              pos.bottom !== undefined
                ? pos.bottom - (window.innerHeight - cRect.bottom)
                : undefined,
          };
        }
      }
      setPopoverPos(pos);
    }
    if (searchable) {
      const timer = setTimeout(() => searchRef.current?.focus(), 0);
      return () => clearTimeout(timer);
    }
  }, [isOpen, options.length, popoverMinWidth, searchable, portalContainer]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setIsOpen(false);
      setQuery('');
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isOpen]);

  const handleSelect = (opt: AppSelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setIsOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (disabled) return;
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = findNextEnabledIndex(
        Math.min(activeIndex + 1, filteredOptions.length - 1),
        1
      );
      if (next >= 0) setActiveIndex(next);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = findNextEnabledIndex(Math.max(activeIndex - 1, 0), -1);
      if (prev >= 0) setActiveIndex(prev);
    } else if (e.key === 'Home') {
      e.preventDefault();
      const first = findNextEnabledIndex(0, 1);
      if (first >= 0) setActiveIndex(first);
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = findNextEnabledIndex(filteredOptions.length - 1, -1);
      if (last >= 0) setActiveIndex(last);
    } else if (e.key === 'Enter' || (e.key === ' ' && !searchable)) {
      e.preventDefault();
      const target = filteredOptions[activeIndex];
      if (target && !target.disabled) {
        handleSelect(target);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
      setQuery('');
      triggerRef.current?.focus();
    } else if (e.key === 'Tab') {
      setIsOpen(false);
      setQuery('');
    }
  };

  const groupedSections = useMemo(() => {
    const hasGroups = filteredOptions.some((o) => Boolean(o.group));
    if (!hasGroups) {
      return [{ group: undefined as string | undefined, items: filteredOptions.map((o, idx) => ({ opt: o, idx })) }];
    }
    const groups: Array<{ group: string | undefined; items: Array<{ opt: AppSelectOption; idx: number }> }> = [];
    const groupMap = new Map<string, Array<{ opt: AppSelectOption; idx: number }>>();
    filteredOptions.forEach((opt, idx) => {
      const key = opt.group || '';
      if (!groupMap.has(key)) {
        const arr: Array<{ opt: AppSelectOption; idx: number }> = [];
        groupMap.set(key, arr);
        groups.push({ group: opt.group, items: arr });
      }
      groupMap.get(key)!.push({ opt, idx });
    });
    return groups;
  }, [filteredOptions]);

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        title={title}
        disabled={disabled}
        data-testid={dataTestId}
        style={style}
        onClick={() => !disabled && setIsOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={`flex items-center justify-between gap-2 bg-grid text-text border border-line rounded hover:border-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus:border-[var(--accent)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${SIZE_CLASSES[size]} ${className}`}
      >
        {leftIcon && <span className="shrink-0 flex items-center">{leftIcon}</span>}
        <span className="truncate text-left flex-1 min-w-0">
          {renderValue
            ? renderValue(selectedOption)
            : selectedOption
            ? selectedOption.label
            : placeholder}
        </span>
        <ChevronDown className="w-3.5 h-3.5 text-muted shrink-0 opacity-80" />
      </button>

      {isOpen &&
        createPortal(
          <div
            ref={popoverRef}
            data-testid={popoverTestId}
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              top: popoverPos.top,
              bottom: popoverPos.bottom,
              left: popoverPos.left,
              width: popoverPos.width,
              maxHeight: searchable ? undefined : popoverPos.maxHeight,
            }}
            className={`fixed z-[200] pointer-events-auto rounded-lg border border-line bg-panel text-text shadow-[var(--shadow-popover)] overflow-hidden ${
              searchable ? '' : 'overflow-y-auto py-1'
            } ${popoverClassName}`}
          >
            {searchable && (
              <div className="p-2 border-b border-line bg-sidebar">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
                  <input
                    ref={searchRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder={searchPlaceholder}
                    className="w-full h-[30px] pl-8 pr-2.5 rounded border border-line bg-grid text-text placeholder:text-muted text-[13px] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus:border-[var(--accent)]"
                  />
                </div>
              </div>
            )}
            <div
              role="listbox"
              aria-label={ariaLabel}
              className={searchable ? 'max-h-60 overflow-y-auto py-1' : ''}
            >
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-3 text-center text-xs text-muted">
                  {noMatchText}
                </div>
              ) : (
                groupedSections.map((section, sIdx) => (
                  <React.Fragment key={section.group ?? `ungrouped-${sIdx}`}>
                    {section.group && (
                      <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted select-none">
                        {section.group}
                      </div>
                    )}
                    {section.items.map(({ opt, idx }) => {
                      const isSelected = opt.value === value;
                      const isHighlighted = idx === activeIndex;
                      return (
                        <button
                          key={`${opt.value}-${idx}`}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          disabled={opt.disabled}
                          onMouseEnter={() => !opt.disabled && setActiveIndex(idx)}
                          onClick={() => handleSelect(opt)}
                          className={`w-full text-left px-3 py-1.5 flex items-center justify-between gap-2 ${
                            size === 'md' ? 'text-[13px]' : 'text-xs'
                          } transition-colors ${
                            opt.disabled
                              ? 'opacity-45 cursor-not-allowed text-muted'
                              : isSelected
                              ? 'bg-[var(--sel)] text-text font-medium'
                              : isHighlighted
                              ? 'bg-[var(--row-alt)] text-text'
                              : 'text-text hover:bg-[var(--row-alt)]'
                          } ${optionClassName}`}
                        >
                          <span className="truncate flex-1 min-w-0">
                            {renderOption ? renderOption(opt, isSelected) : opt.label}
                          </span>
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-accent shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </React.Fragment>
                ))
              )}
            </div>
          </div>,
          portalContainer
        )}
    </>
  );
};
