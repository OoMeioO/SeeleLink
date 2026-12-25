import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  ZOOM_PRESETS,
  ZOOM_MIN,
  ZOOM_MAX,
  ZOOM_STEP,
  buildZoomItems,
  stepZoom,
} from '../../src/ui/components/settingsModel';

describe('Zoom control model (Griseo zoom redesign §2.2)', () => {
  it('keeps the four presets in order and highlights the matching preset', () => {
    expect([...ZOOM_PRESETS]).toEqual([90, 100, 125, 150]);
    for (const zoom of ZOOM_PRESETS) {
      const items = buildZoomItems(zoom);
      expect(items.map((i) => i.value)).toEqual([90, 100, 125, 150]);
      expect(items.every((i) => i.preset)).toBe(true);
      expect(items.filter((i) => i.active).map((i) => i.value)).toEqual([zoom]);
    }
  });

  it('inserts a custom current value in ascending order exactly once', () => {
    expect(buildZoomItems(110)).toEqual([
      { value: 90, preset: true, active: false },
      { value: 100, preset: true, active: false },
      { value: 110, preset: false, active: true },
      { value: 125, preset: true, active: false },
      { value: 150, preset: true, active: false },
    ]);
    expect(buildZoomItems(50).map((i) => i.value)).toEqual([50, 90, 100, 125, 150]);
    expect(buildZoomItems(200).map((i) => i.value)).toEqual([90, 100, 125, 150, 200]);
    expect(buildZoomItems(135).map((i) => i.value)).toEqual([90, 100, 125, 135, 150]);
    expect(buildZoomItems(135).filter((i) => i.active).map((i) => i.value)).toEqual([135]);
    expect(buildZoomItems(135).filter((i) => !i.preset).map((i) => i.value)).toEqual([135]);
  });

  it('steps by ±10 and clamps to 50–200', () => {
    expect(ZOOM_MIN).toBe(50);
    expect(ZOOM_MAX).toBe(200);
    expect(ZOOM_STEP).toBe(10);
    expect(stepZoom(100, 10)).toBe(110);
    expect(stepZoom(125, 10)).toBe(135);
    expect(stepZoom(125, -10)).toBe(115);
    expect(stepZoom(50, -10)).toBe(50);
    expect(stepZoom(200, 10)).toBe(200);
    expect(stepZoom(90, -10)).toBe(80);
    expect(stepZoom(190, 10)).toBe(200);
  });
});

describe('Zoom control source / CSS contract (static)', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf-8');
  const app = read('src/ui/App.tsx');
  const css = read('src/ui/index.css');
  const model = read('src/ui/components/settingsModel.ts');

  it('renders a single zoom bar in the first row of 界面与布局 before 设计主题', () => {
    const zoomRow = app.indexOf('label="界面缩放"');
    const themeGroup = app.indexOf('>设计主题<');
    expect(zoomRow).toBeGreaterThan(-1);
    expect(themeGroup).toBeGreaterThan(zoomRow);
    expect(app.indexOf('>界面与布局<')).toBeLessThan(zoomRow);
    expect(app).toContain('选择预设或 −/+ 微调（50–200%）');
    expect(app).not.toContain('当前 {zoom}%');
    expect(app).not.toContain('settings-segmented');
    expect(app).toContain('className="zoom-control"');
    expect(app).toContain('role="group" aria-label="界面缩放"');
  });

  it('wires minus/plus, presets, custom current item, aria and disabled bounds', () => {
    for (const token of [
      'data-testid="zoom-minus"', 'aria-label="缩小 10%"', 'disabled={zoom <= ZOOM_MIN}',
      'data-testid="zoom-plus"', 'aria-label="放大 10%"', 'disabled={zoom >= ZOOM_MAX}',
      'data-testid={`zoom-preset-${v}`}', 'data-testid="zoom-current"',
      'data-active={active ? \'true\' : \'false\'}', 'aria-pressed={active ? \'true\' : \'false\'}',
      'aria-current="true"', 'aria-label={`当前缩放 ${v}%`}', 'title="当前缩放"',
      'className="zoom-step"', 'className="zoom-preset"',
      '<Minus size={14} strokeWidth={2} />', '<Plus size={14} strokeWidth={2} />',
      'buildZoomItems(zoom)', 'stepZoom(zoom, -ZOOM_STEP)', 'stepZoom(zoom, ZOOM_STEP)',
      "localStorage.setItem('seelelink-zoom', String(v))",
    ]) {
      expect(app, token).toContain(token);
    }
    expect(app).toContain('已是最小 ${ZOOM_MIN}%');
    expect(app).toContain('已是最大 ${ZOOM_MAX}%');
    expect(model).toContain('export function buildZoomItems');
    expect(model).toContain('export function stepZoom');
  });

  it('styles .zoom-control with 34px frame / 28px items, flex centering, tokens and focus ring', () => {
    for (const token of [
      '.zoom-control {', 'height: 34px;', 'padding: 2px;', 'border: 1px solid var(--border',
      'border-radius: var(--radius-md, 8px);', 'background: var(--bg', 'flex-wrap: nowrap;',
      '.zoom-control button {', 'height: 28px;', 'display: inline-flex;', 'align-items: center;',
      'justify-content: center;', 'font-size: 11.5px;', 'font-weight: 500;',
      'font-variant-numeric: tabular-nums;', '.zoom-control button svg {', 'display: block;',
      '.zoom-control .zoom-step {', 'width: 28px;', '.zoom-control .zoom-step:disabled {',
      'opacity: .4;', 'cursor: not-allowed;', '.zoom-control .zoom-preset { min-width: 44px; }',
      'background: var(--primary-subtle', 'color: var(--primary', 'font-weight: 600;',
      'box-shadow: inset 0 0 0 1px var(--primary-border',
      '.zoom-control button:focus-visible {', 'outline: 2px solid var(--primary', 'outline-offset: 1px;',
    ]) {
      expect(css, token).toContain(token);
    }
  });

  it('left-aligns the settings content column at the content-area top-left (no auto centering)', () => {
    const inner = css.match(/\.settings-content-inner\s*\{[^}]*\}/)?.[0] || '';
    expect(inner).toContain('max-width: 760px;');
    expect(inner).toContain('margin: 0;');
    expect(inner).not.toContain('margin: 0 auto;');
  });
});
