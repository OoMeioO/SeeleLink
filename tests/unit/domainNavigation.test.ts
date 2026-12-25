/**
 * Regression tests for "clicking SSH jumps/shows Android" (Owner 2026-12-25).
 *
 * Root causes covered:
 *  1. Selecting a different domain in the Omni rail only navigated the main
 *     area from Home; while an Android tool view/session was restored or open,
 *     clicking SSH switched the sidebar panel but kept Android on screen.
 *  2. The Android active-session focus effect unconditionally stole focus
 *     whenever androidActiveTabId changed, even after the user navigated to
 *     another domain.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  domainOfActiveView,
  shouldNavigateOnDomainSelect,
} from '../../src/ui/components/domainModel';
import type { WorkSession } from '../../src/ui/store/workspaceStore';

const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf-8');

function session(key: string, kind: WorkSession['kind']): WorkSession {
  return { key, kind, connId: key, title: key, conn: null };
}

describe('domainOfActiveView / shouldNavigateOnDomainSelect', () => {
  const sessions = [session('ssh-1', 'ssh'), session('android-1', 'android')];

  it('maps tool views, session views and Home to the current domain', () => {
    expect(domainOfActiveView('home', sessions)).toBeNull();
    expect(domainOfActiveView({ kind: 'tool', id: 'android' }, sessions)).toBe('android');
    expect(domainOfActiveView({ kind: 'tool', id: 'ssh' }, sessions)).toBe('ssh');
    expect(domainOfActiveView({ kind: 'tool', id: 'cmd' }, sessions)).toBe('terminal');
    expect(domainOfActiveView({ kind: 'session', key: 'ssh-1' }, sessions)).toBe('ssh');
    expect(domainOfActiveView({ kind: 'session', key: 'android-1' }, sessions)).toBe('android');
    expect(domainOfActiveView({ kind: 'session', key: 'gone' }, sessions)).toBeNull();
  });

  it('navigates when clicking SSH while an Android tool view or session is active', () => {
    expect(shouldNavigateOnDomainSelect({ kind: 'tool', id: 'android' }, sessions, 'ssh')).toBe(true);
    expect(shouldNavigateOnDomainSelect({ kind: 'session', key: 'android-1' }, sessions, 'ssh')).toBe(true);
    expect(shouldNavigateOnDomainSelect('home', sessions, 'ssh')).toBe(true);
  });

  it('keeps the current session when clicking the domain it already belongs to', () => {
    expect(shouldNavigateOnDomainSelect({ kind: 'session', key: 'ssh-1' }, sessions, 'ssh')).toBe(false);
    expect(shouldNavigateOnDomainSelect({ kind: 'tool', id: 'ssh' }, sessions, 'ssh')).toBe(false);
    expect(shouldNavigateOnDomainSelect({ kind: 'session', key: 'android-1' }, sessions, 'android')).toBe(false);
  });
});

describe('App wiring guards (source-level regression)', () => {
  const appSrc = read('src/ui/App.tsx');
  const sidebarSrc = read('src/ui/components/LibrarySidebar.tsx');

  it('handleSelectDomain navigates for any domain mismatch (not only from Home)', () => {
    expect(appSrc).toContain('shouldNavigateOnDomainSelect(activeView, sessions, id)');
    // Old buggy guard: navigation only when activeView === home.
    expect(appSrc).not.toContain('if (isOmni && activeView === \'home\') navigateToDomain(id);');
  });

  it('Android focus effect does not steal focus from another domain', () => {
    expect(appSrc).toContain('const viewDomain = domainOfActiveView(useUiStore.getState().activeView, ws.sessions);');
    expect(appSrc).toContain('if (viewDomain !== null && viewDomain !== \'android\') return;');
  });

  it('Omni IR domain wires automatic probe + hotplug refresh', () => {
    expect(sidebarSrc).toContain('useIrAutoRefresh(expanded && !homeOverview && selectedDomain === \'ir\'');
    expect(sidebarSrc).toContain('loadIrBoards({ probe: true, silent: true })');
  });
});
