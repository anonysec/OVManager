// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import '../i18n';
import UserSessionsModal from './UserSessionsModal';

afterEach(() => {
  cleanup();
  document.getElementById('modal-root')?.remove();
});

const renderModal = (data: any) => render(
  <UserSessionsModal
    isOpen
    user={{ name: 'alice' }}
    data={data}
    loading={false}
    error={null}
    onClose={() => {}}
    onRefresh={() => {}}
    onDisconnect={() => {}}
  />,
);

describe('UserSessionsModal diagnostics states', () => {
  it('labels an unavailable registry instead of presenting it as empty', () => {
    renderModal({
      nodes: [],
      global_registry: [],
      global_registry_error: 'The panel does not currently collect global registry data.',
    });

    expect(screen.getAllByText('Registry').length).toBeGreaterThan(0);
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(screen.getByText('The panel does not currently collect global registry data.')).toBeTruthy();
    expect(screen.queryByText('No registry entries.')).toBeNull();
  });

  it('shows zero entries when registry data is available and empty', () => {
    renderModal({ nodes: [], global_registry: [] });

    const registryFact = screen.getAllByText('Registry')[0].closest('.us-fact') as HTMLElement;
    expect(within(registryFact).getByText('0')).toBeTruthy();
    expect(screen.getByText('No registry entries.')).toBeTruthy();
    expect(screen.queryByText('The panel does not currently collect global registry data.')).toBeNull();
  });

  it('marks partial node results and avoids showing unknown counts as zero', () => {
    renderModal({
      active_connections: 2,
      max_logins: 3,
      partial: true,
      unavailable_nodes: 1,
      total_nodes: 2,
      global_registry: [],
      global_registry_error: 'not collected',
      nodes: [
        { node: 'nodeA', reachable: true, live_count: 2, auth_events: 1, live_sessions: [{ common_name: 'alice' }] },
        { node: 'nodeB', reachable: false },
      ],
    });

    expect(screen.getByText('1 of 2 nodes could not provide diagnostics; counts include reachable nodes only.')).toBeTruthy();
    const unavailableRow = screen.getByText('nodeB').closest('.us-node') as HTMLElement;
    expect(unavailableRow).toBeTruthy();
    expect(within(unavailableRow).getByText('Unavailable')).toBeTruthy();
    expect(within(unavailableRow).getAllByText('—')).toHaveLength(2);
  });

  it('disables the disconnect button when active connections are zero', () => {
    renderModal({ active_connections: 0, max_logins: 2, nodes: [] });
    const disconnectBtn = screen.getByRole('button', { name: /^disconnect/i }) as HTMLButtonElement;
    expect(disconnectBtn.disabled).toBe(true);
  });

  it('disables action buttons when disconnecting is in progress', () => {
    render(
      <UserSessionsModal
        isOpen
        user={{ name: 'alice' }}
        data={{ active_connections: 1, max_logins: 2, nodes: [] }}
        loading={false}
        disconnecting={true}
        error={null}
        onClose={() => {}}
        onRefresh={() => {}}
        onDisconnect={() => {}}
      />,
    );
    const refreshBtn = screen.getByRole('button', { name: /^refresh/i }) as HTMLButtonElement;
    const disconnectBtn = screen.getByRole('button', { name: /^disconnect/i }) as HTMLButtonElement;
    expect(refreshBtn.disabled).toBe(true);
    expect(disconnectBtn.disabled).toBe(true);
  });
});
