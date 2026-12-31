import { Children, isValidElement, useEffect, useId, useRef, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import PickerPopup from './PickerPopup';

const SEARCH_FROM = 9; // lists this long get a search box

const textOf = (node) => Children.toArray(node).map(n => (isValidElement(n) ? textOf(n.props.children) : String(n))).join('');
const readOptions = (children) => Children.toArray(children).flatMap((child) => {
  if (!isValidElement(child)) return [];
  if (child.type !== 'option') return readOptions(child.props.children);
  const label = textOf(child.props.children);
  return [{ value: String(child.props.value ?? label), label, disabled: Boolean(child.props.disabled) }];
});

/** What the field is called on screen, for the title of the sheet. */
function fieldName(button, ariaLabel) {
  if (ariaLabel) return ariaLabel;
  const label = button?.labels?.[0];
  if (!label) return 'Choose one';
  const copy = label.cloneNode(true);
  copy.querySelectorAll('button').forEach(el => el.remove());
  return copy.textContent.replace('*', '').trim() || 'Choose one';
}

/**
 * The app's own dropdown. Written like a normal <select>, with <option> children, and onChange gets
 * the same `e.target.value` (always text), but the list is drawn by the app, not by the phone.
 *  placeholder: words shown while nothing is chosen
 *  onCreate(name): lets a new name be typed in the list and added
 */
export default function Select({ value, onChange, children, className = '', placeholder, onCreate, disabled, required, 'aria-label': ariaLabel, ...rest }) {
  const buttonRef = useRef(null);
  const listId = useId();
  const [title, setTitle] = useState(null); // the sheet's title while the list is open
  const isOpen = title !== null;
  const options = readOptions(children);
  const current = String(value ?? '');
  // A name just added is chosen before the list has loaded it again
  const shown = options.find(o => o.value === current)
    || (placeholder === undefined ? options[0] : current ? { value: current, label: current } : null);

  const open = () => setTitle(fieldName(buttonRef.current, ariaLabel));
  const close = () => setTitle(null);
  const pick = (option) => {
    close();
    if (option.value !== current) onChange?.({ target: { value: option.value } });
  };

  return (
    <>
      <button
        {...rest}
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-label={ariaLabel}
        aria-required={required || undefined}
        disabled={disabled}
        value={current}
        className={`app-select ${className}`}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          open();
        }}
      >
        {shown?.label || (placeholder ? <span className="text-[var(--text-tertiary)]">{placeholder}</span> : '\u00a0')}
      </button>
      {isOpen && <OptionList anchorRef={buttonRef} listId={listId} title={title} options={options} current={shown?.value} onPick={pick} onCreate={onCreate && ((name) => { close(); onCreate(name); })} onClose={close} />}
    </>
  );
}

function OptionList({ anchorRef, listId, title, options, current, onPick, onCreate, onClose }) {
  const canHover = useMediaQuery('(hover: hover) and (pointer: fine)');
  const listRef = useRef(null);
  const typed = useRef({ text: '', at: 0 });
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(() => Math.max(0, options.findIndex(o => o.value === current)));
  const hasSearch = options.length >= SEARCH_FROM || Boolean(onCreate);
  const words = search.trim().toLowerCase();
  const found = words ? options.filter(o => o.label.toLowerCase().includes(words)) : options;
  const canCreate = onCreate && words && !options.some(o => o.label.trim().toLowerCase() === words);
  const list = canCreate ? [...found, { value: '\0new', label: `Create "${search.trim()}"`, isNew: true }] : found;
  const choose = (o) => (o.isNew ? onCreate(search.trim()) : onPick(o));
  const activeId = list[active] ? `${listId}-${active}` : undefined;

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active, search]);

  const move = (from, step) => {
    let i = from;
    while (list[i]?.disabled) i += step;
    if (list[i]) setActive(i);
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(active + 1, 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(active - 1, -1); }
    else if (e.key === 'Tab') { e.preventDefault(); onClose(); }
    else if (e.key === 'Enter' || (e.key === ' ' && !hasSearch)) {
      if (e.target.closest?.('button')) return; // the sheet's close button
      e.preventDefault();
      if (list[active] && !list[active].disabled) choose(list[active]);
    } else if (!hasSearch && e.key === 'Home') { e.preventDefault(); move(0, 1); }
    else if (!hasSearch && e.key === 'End') { e.preventDefault(); move(list.length - 1, -1); }
    else if (!hasSearch && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typing the first letters jumps to that choice, as in any dropdown
      const text = (e.timeStamp - typed.current.at < 800 ? typed.current.text : '') + e.key.toLowerCase();
      typed.current = { text, at: e.timeStamp };
      const match = list.findIndex(o => !o.disabled && o.label.toLowerCase().startsWith(text));
      if (match >= 0) setActive(match);
    }
  };

  return (
    <PickerPopup anchorRef={anchorRef} onClose={onClose} title={title} onKeyDown={onKeyDown}>
      {hasSearch && (
        <div className="relative p-2 border-b border-[var(--border-light)] shrink-0">
          <Search className="absolute left-5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-tertiary)] pointer-events-none" aria-hidden="true" />
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setActive(0); }}
            placeholder={onCreate ? 'Search or type a new name…' : 'Search…'}
            aria-label={`Search: ${title}`}
            aria-controls={listId}
            aria-activedescendant={activeId}
            autoComplete="off"
            // On phones the keyboard would cover half the list, so it waits for a tap
            data-picker-focus={canHover ? '' : undefined}
            className="w-full h-9 pl-9 pr-3 text-sm"
          />
        </div>
      )}
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={title}
        aria-activedescendant={activeId}
        tabIndex={-1}
        data-picker-focus={hasSearch && canHover ? undefined : ''}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain py-1 outline-none! shadow-none!"
      >
        {list.map((o, i) => {
          const isCurrent = o.value === current;
          return (
            <div
              key={o.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={isCurrent}
              aria-disabled={o.disabled || undefined}
              data-active={i === active}
              onClick={() => { if (!o.disabled) choose(o); }}
              onMouseMove={() => { if (canHover && i !== active && !o.disabled) setActive(i); }}
              className={`flex items-center justify-between gap-3 px-5 sm:px-3 py-3 sm:py-2 text-base sm:text-sm select-none ${o.disabled ? 'opacity-50' : 'cursor-pointer active:bg-[var(--bg-hover)]'} ${i === active && canHover ? 'bg-[var(--bg-hover)]' : ''} ${isCurrent || o.isNew ? 'font-semibold text-[var(--color-accent)]' : ''}`}
            >
              <span className="min-w-0 break-words">{o.isNew ? '+ ' : ''}{o.label}</span>
              {isCurrent && <Check className="w-4 h-4 shrink-0" aria-hidden="true" />}
            </div>
          );
        })}
        {list.length === 0 && <p className="px-5 sm:px-3 py-3 text-sm text-[var(--text-secondary)]">{words ? `Nothing matches "${search.trim()}"` : 'Nothing here yet. Type a name above to add it.'}</p>}
      </div>
    </PickerPopup>
  );
}
