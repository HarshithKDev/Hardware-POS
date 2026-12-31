import { fireEvent, screen, within } from '@testing-library/react';

/** Opens one of the app's dropdowns and taps a choice (by its words). */
export function pickOption(field, words) {
  fireEvent.click(field);
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: words }));
}
