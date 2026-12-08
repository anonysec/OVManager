// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

// A page-level overlay (dialog, command palette) makes the app root inert and
// locks body scroll. Reference-count the locks so nested overlays cannot
// un-inert the page while another one is still open.
let lockCount = 0;
let overlayRoot: HTMLElement | null = null;
let previousInert: string | null = null;
let previousOverflow = '';

export function lockOverlay(): () => void {
  const root = document.getElementById('root');
  if (lockCount === 0) {
    overlayRoot = root;
    previousInert = root ? root.getAttribute('inert') : null;
    if (root) root.setAttribute('inert', '');
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  lockCount += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount > 0) return;
    document.body.style.overflow = previousOverflow;
    if (overlayRoot) {
      if (previousInert !== null) overlayRoot.setAttribute('inert', previousInert);
      else overlayRoot.removeAttribute('inert');
    }
    overlayRoot = null;
    previousInert = null;
  };
}
