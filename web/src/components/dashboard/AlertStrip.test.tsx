// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n';
import AlertStrip from './AlertStrip';

const items = Array.from({ length: 6 }, (_, i) => ({
  id: `quota-u${i}`,
  level: 'warning',
  title: `User u${i} at 90% of quota`,
  link: `/users?user=u${i}`,
}));

const renderStrip = () => render(
  <MemoryRouter>
    <AlertStrip items={items} />
  </MemoryRouter>,
);

beforeEach(() => sessionStorage.clear());

describe('AlertStrip dismissal', () => {
  it('renders nothing when there are no alerts', () => {
    const { container } = render(
      <MemoryRouter>
        <AlertStrip items={[]} />
      </MemoryRouter>,
    );
    expect(container.firstChild).toBeNull();
  });

  it('always offers Dismiss all, even without an onClear callback', async () => {
    renderStrip();
    await screen.findByText('User u0 at 90% of quota');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss all' }));
    expect(screen.getByText('Alerts hidden for this session: 6')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByText('User u0 at 90% of quota')).toBeTruthy();
  });

  it('keeps the expanded list capped', async () => {
    renderStrip();
    await screen.findByText('User u0 at 90% of quota');
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    await waitFor(() => expect(document.querySelectorAll('.ds-alert-row--more')).toHaveLength(1));
    expect(document.querySelectorAll('.ds-alert-row')).toHaveLength(6); // 5 rows + more
    fireEvent.click(screen.getByRole('button', { name: '+1 more' }));
    await waitFor(() => expect(document.querySelectorAll('.ds-alert-row')).toHaveLength(6));
    expect(screen.queryByRole('button', { name: '+1 more' })).toBeNull();
  });

  it('dismisses a whole severity group with one tap', async () => {
    renderStrip();
    await screen.findByText('User u0 at 90% of quota');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Warnings alerts' }));
    expect(screen.getByText('Alerts hidden for this session: 6')).toBeTruthy();
  });

  it('remembers dismissals for the browser session', async () => {
    const first = renderStrip();
    await screen.findByText('User u0 at 90% of quota');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss all' }));
    first.unmount();

    renderStrip();
    expect(screen.getByText('Alerts hidden for this session: 6')).toBeTruthy();
  });
});
