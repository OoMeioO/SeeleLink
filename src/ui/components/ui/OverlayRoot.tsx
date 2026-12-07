/**
 * OverlayRoot — portal target for all modals.
 *
 * Important: it lives inside the App root container (not document.body)
 * because Web UI mode applies a CSS `zoom` to that container. Portaling to
 * body would escape the zoom and make dialogs the wrong size/position.
 */

import React from 'react';

export const OVERLAY_ROOT_ID = 'seelelink-overlay-root';

export const OverlayRoot: React.FC = () => (
  <div id={OVERLAY_ROOT_ID} data-overlay-root="1" />
);

export function getOverlayRoot(): HTMLElement {
  if (typeof document === 'undefined') return null as unknown as HTMLElement;
  return document.getElementById(OVERLAY_ROOT_ID) || document.body;
}

export default OverlayRoot;