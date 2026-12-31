import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { DateField, Modal, MonthCalendar, Select } from '../components/ui';
import { pickOption } from './helpers/pickOption';

const isOpen = () => screen.queryByRole('listbox') !== null;

function Sizes({ onChange = () => {}, count = 3, initial = '2' }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <label htmlFor="size">Size *</label>
      <Select id="size" value={value} onChange={(e) => { setValue(e.target.value); onChange(e.target.value); }}>
        {Array.from({ length: count }, (_, i) => <option key={i} value={i + 1}>Size {i + 1}</option>)}
      </Select>
    </>
  );
}

describe('the app dropdown', () => {
  it('shows the current choice, and gives back the picked value as text', () => {
    const onChange = vi.fn();
    render(<Sizes onChange={onChange} />);
    const field = screen.getByLabelText('Size *');
    expect(field.textContent).toBe('Size 2');
    fireEvent.click(field);
    expect(screen.getByRole('heading', { name: 'Size' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Size 2' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('option', { name: 'Size 3' }));
    expect(onChange).toHaveBeenCalledWith('3');
    expect(field.textContent).toBe('Size 3');
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(field);
  });

  it('does not report a change when the same choice is tapped again', () => {
    const onChange = vi.fn();
    render(<Sizes onChange={onChange} />);
    pickOption(screen.getByLabelText('Size *'), 'Size 2');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('works with the keyboard: arrows, first letters, Enter', () => {
    const onChange = vi.fn();
    render(<Sizes onChange={onChange} />);
    fireEvent.keyDown(screen.getByLabelText('Size *'), { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('3');
  });

  it('long lists can be searched', () => {
    const onChange = vi.fn();
    render(<Sizes count={12} onChange={onChange} />);
    fireEvent.click(screen.getByLabelText('Size *'));
    const search = screen.getByPlaceholderText('Search…');
    fireEvent.change(search, { target: { value: '11' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('11');
  });

  it('Esc and taps stay inside: the pop-up and the row behind are not touched', () => {
    const onClose = vi.fn();
    const onRowClick = vi.fn();
    const onShortcut = vi.fn();
    window.addEventListener('keydown', onShortcut);
    render(<Modal title="Add" onClose={onClose}><div onClick={onRowClick}><Sizes /></div></Modal>);
    fireEvent.click(screen.getByLabelText('Size *'));
    onRowClick.mockClear();
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(isOpen()).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(onShortcut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Size *'));
    onRowClick.mockClear();
    fireEvent.click(screen.getByRole('option', { name: 'Size 1' }));
    expect(onRowClick).not.toHaveBeenCalled();
    window.removeEventListener('keydown', onShortcut);
  });

  it('a disabled dropdown does not open', () => {
    render(<Select aria-label="Unit" disabled value="a"><option value="a">A</option></Select>);
    fireEvent.click(screen.getByLabelText('Unit'));
    expect(isOpen()).toBe(false);
  });
});

describe('the app calendar', () => {
  it('a date box opens it, and gives back YYYY-MM-DD', () => {
    const onChange = vi.fn();
    render(<DateField value="2026-11-10" max="2026-11-20" onChange={(e) => onChange(e.target.value)} aria-label="Date filter" />);
    fireEvent.click(screen.getByLabelText(/Date filter/));
    expect(screen.getByRole('button', { name: /10 November 2026/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /21 November 2026/ }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Next month' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: / 3 November 2026/ }));
    expect(onChange).toHaveBeenCalledWith('2026-11-03');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('starts weeks on Monday and shows a leap day', () => {
    render(<MonthCalendar start="2028-02-29" onPick={() => {}} />);
    const days = document.querySelectorAll('[data-day]');
    expect(days[0].getAttribute('data-day')).toBe('2028-01-31');
    expect(days.length % 7).toBe(0);
    expect(document.querySelector('[data-day="2028-02-29"]').getAttribute('aria-pressed')).toBe('true');
  });

  it('jumps to a month in another year from the month name', () => {
    const onPick = vi.fn();
    render(<MonthCalendar start="2026-11-10" max="2026-11-20" onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: /Nov 2026/ }));
    expect(screen.getByRole('button', { name: 'Dec' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous year' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mar' }));
    fireEvent.click(screen.getByRole('button', { name: /15 March 2025/ }));
    expect(onPick).toHaveBeenCalledWith('2025-03-15');
  });

  it('arrow keys move by day and Page Up by month, never past the last allowed day', () => {
    render(<MonthCalendar start="2026-03-31" max="2026-04-01" onPick={() => {}} />);
    const day = (iso) => document.querySelector(`[data-day="${iso}"]`);
    day('2026-03-31').focus();
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(day('2026-04-01'));
    fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' });
    fireEvent.keyDown(document.activeElement, { key: 'PageUp' });
    expect(document.activeElement).toBe(day('2026-02-28'));
  });
});

describe('a dropdown where new names can be added', () => {
  const list = (props) => render(
    <Select aria-label="Category" value="" onChange={() => {}} placeholder="Choose or add a category" {...props}>
      <option value="Pipes">Pipes</option>
      <option value="Paints">Paints</option>
    </Select>
  );
  const type = (text) => {
    fireEvent.click(screen.getByLabelText('Category'));
    fireEvent.change(screen.getByPlaceholderText('Search or type a new name…'), { target: { value: text } });
  };

  it('shows the placeholder, and offers to create a name that is not in the list', () => {
    const onCreate = vi.fn();
    list({ onCreate });
    expect(screen.getByLabelText('Category').textContent).toBe('Choose or add a category');
    type(' Tiles ');
    fireEvent.click(screen.getByRole('option', { name: /Create "Tiles"/ }));
    expect(onCreate).toHaveBeenCalledWith('Tiles');
    expect(isOpen()).toBe(false);
  });

  it('does not offer to create a name that already exists', () => {
    list({ onCreate: vi.fn() });
    type('pipes');
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Pipes']);
  });

  it('shows a name just added before the list has it', () => {
    list({ onCreate: vi.fn(), value: 'Tiles' });
    expect(screen.getByLabelText('Category').textContent).toBe('Tiles');
  });
});
