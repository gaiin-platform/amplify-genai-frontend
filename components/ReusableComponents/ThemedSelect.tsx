import { FC, KeyboardEvent, useEffect, useRef, useState } from 'react';

import { IconCheck, IconChevronDown } from '@tabler/icons-react';

export interface ThemedSelectOption {
  value: string;
  label: string;
}

interface Props {
  id: string;
  value: string;
  options: ThemedSelectOption[];
  onChange: (value: string) => void;
  /** id of the element that labels this control */
  ariaLabelledBy?: string;
  disabled?: boolean;
  className?: string;
}

/** Index of the highlighted option after a navigation key; unchanged for other keys. */
export const nextActiveIndex = (
  current: number,
  count: number,
  key: string,
): number => {
  if (count <= 0) return -1;
  switch (key) {
    case 'ArrowDown':
      return Math.min(current + 1, count - 1);
    case 'ArrowUp':
      return Math.max(current - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return current;
  }
};

/**
 * A single-select dropdown whose option list is real DOM, so it follows the app's light and dark
 * themes. A native <select> hands its open list to the browser/OS, which ignores the page's dark
 * mode styling.
 */
export const ThemedSelect: FC<Props> = ({
  id,
  value,
  options,
  onChange,
  ariaLabelledBy,
  disabled = false,
  className = '',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [flipUp, setFlipUp] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : options[0];
  const listId = `${id}List`;

  const open = () => {
    if (disabled) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) {
      const below = window.innerHeight - rect.bottom;
      const listHeight = Math.min(options.length * 40 + 8, window.innerHeight * 0.4);
      setFlipUp(below < listHeight && rect.top > below);
    }
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setIsOpen(true);
  };

  const close = () => setIsOpen(false);

  const choose = (index: number) => {
    const option = options[index];
    if (option) onChange(option.value);
    close();
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isOpen]);

  // keep the highlighted option scrolled into view when moving with the keyboard
  useEffect(() => {
    if (!isOpen || activeIndex < 0) return;
    const el = listRef.current?.children[activeIndex] as HTMLElement | undefined;
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [isOpen, activeIndex]);

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!isOpen) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        open();
      }
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Home':
      case 'End':
        e.preventDefault();
        setActiveIndex((i) => nextActiveIndex(i, options.length, e.key));
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        choose(activeIndex);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close();
        break;
      case 'Tab':
        close();
        break;
    }
  };

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      <button
        type="button"
        id={id}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listId}
        aria-labelledby={ariaLabelledBy}
        aria-activedescendant={
          isOpen && activeIndex >= 0 ? `${id}Option${activeIndex}` : undefined
        }
        disabled={disabled}
        onClick={() => (isOpen ? close() : open())}
        onKeyDown={handleKeyDown}
        className="custom-shadow flex w-full items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-transparent px-4 py-3 text-left text-neutral-900 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-100"
      >
        <span className="truncate">{selected?.label ?? ''}</span>
        <IconChevronDown
          size={18}
          className={`flex-shrink-0 text-neutral-500 transition-transform dark:text-neutral-300 ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>
      {isOpen && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-labelledby={ariaLabelledBy}
          className="absolute left-0 w-full overflow-auto rounded-lg border border-neutral-200 bg-white py-1 text-base shadow-lg ring-1 ring-black ring-opacity-5 focus:outline-none dark:border-neutral-600 dark:bg-[#343541] sm:text-sm"
          style={{
            maxHeight: '40vh',
            zIndex: 9999,
            ...(flipUp
              ? { bottom: 'calc(100% + 4px)' }
              : { top: 'calc(100% + 4px)' }),
          }}
        >
          {options.map((option, index) => {
            const isSelected = index === selectedIndex;
            return (
              <li
                key={option.value}
                id={`${id}Option${index}`}
                role="option"
                aria-selected={isSelected}
                title={option.label}
                onMouseEnter={() => setActiveIndex(index)}
                // mousedown + preventDefault keeps focus on the button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(index)}
                className={`flex cursor-pointer items-center justify-between gap-2 px-4 py-2 text-neutral-900 dark:text-white ${
                  index === activeIndex
                    ? 'bg-neutral-100 dark:bg-neutral-600'
                    : ''
                } ${isSelected ? 'font-medium' : ''}`}
              >
                <span className="truncate">{option.label}</span>
                {isSelected && (
                  <IconCheck size={16} className="flex-shrink-0 text-neutral-500 dark:text-neutral-300" />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
