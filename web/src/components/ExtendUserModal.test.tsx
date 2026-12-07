// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../i18n';
import ExtendUserModal from './ExtendUserModal';

describe('ExtendUserModal', () => {
  it('shows the current expiry/quota and a quick extension row', async () => {
    render(
      <ExtendUserModal
        user={{ name: 'amy', expiry_date: '2030-01-01', total: 10 * 1024 ** 3 }}
        isOpen
        onClose={() => {}}
        onExtend={vi.fn()}
      />,
    );
    expect(await screen.findByText(/Expiry Date/)).toBeTruthy();
    expect(screen.getByText(/10\.0 GB/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '+7d' }));
    expect((screen.getByLabelText('Add days') as HTMLInputElement).value).toBe('7');
  });
});
