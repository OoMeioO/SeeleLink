/**
 * DesignThemeGallery - UI for browsing and selecting design themes
 *
 * Features:
 * - Grid of built-in themes
 * - Upload custom DESIGN.md
 * - Import from URL
 * - Preview and apply themes
 *
 * V2: theme-token-driven (pulls active theme colors via useTheme), so the
 * gallery modal itself adapts to dark AND light themes; uses the shadow and
 * glow elegance tokens.
 */
import React, { useState, useRef } from 'react';
import {
  Upload, Link, Check, Palette, Moon, Sun,
  ChevronRight, Sparkles,
} from 'lucide-react';
import type { DesignTheme } from './types';
import { builtinDesignThemes } from './design-themes';
import { parseUploadedDesignMd, fetchDesignMd } from './DesignThemeParser';
import { useTheme } from './ThemeProvider';
import { Modal } from '../components/ui';

interface DesignThemeGalleryProps {
  currentTheme: DesignTheme | null;
  onSelect: (theme: DesignTheme | null) => void;
  onClose: () => void;
}

export function DesignThemeGallery({
  currentTheme,
  onSelect,
  onClose,
}: DesignThemeGalleryProps) {
  const { theme /* active theme for this modal's own chrome */ } = useTheme();
  const c = theme.colors;

  const [activeTab, setActiveTab] = useState<'builtin' | 'upload' | 'import'>('builtin');
  const [uploadedThemes, setUploadedThemes] = useState<DesignTheme[]>([]);
  const [importUrl, setImportUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Filter built-in themes by dark/light — explicit mode wins over id convention.
  const isLightThread = (t: DesignTheme) => t.mode === 'light' || (t.mode === undefined && t.id.includes('light'));
  const builtinDark = builtinDesignThemes.filter(t => !isLightThread(t) && t.source === 'builtin');
  const builtinLight = builtinDesignThemes.filter(t => isLightThread(t) && t.source === 'builtin');

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const theme = await parseUploadedDesignMd(file);
    if (theme) {
      setUploadedThemes(prev => [...prev, theme]);
      onSelect(theme);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleImportUrl = async () => {
    if (!importUrl.trim()) return;
    setImporting(true);
    setImportError(null);
    try {
      const theme = await fetchDesignMd(importUrl.trim());
      if (theme) {
        setUploadedThemes(prev => [...prev, theme]);
        onSelect(theme);
        setImportUrl('');
      } else {
        setImportError('Failed to parse DESIGN.md from URL');
      }
    } catch {
      setImportError('Failed to fetch or parse DESIGN.md');
    } finally {
      setImporting(false);
    }
  };

  const handleReset = () => onSelect(null);

  const isActive = (t: DesignTheme | null) => {
    if (!currentTheme && !t) return true;
    if (!currentTheme || !t) return false;
    return currentTheme.id === t.id;
  };

  const border = 'var(--border, #262A33)';

  return (
    <Modal
      open
      title={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Palette size={20} /> 主题画廊</span>}
      size="xl"
      closeOnBackdrop
      closeOnEscape
      dirty={importUrl.trim().length > 0}
      onClose={onClose}
      overlayStyle={{ backgroundColor: c.overlay || 'rgba(6, 7, 9, 0.6)' }}
      contentStyle={{
        padding: 0,
        width: '90vw',
        maxWidth: 900,
        height: '80vh',
        maxHeight: 600,
        backgroundColor: 'var(--bg-elevated, #1D2026)',
        borderColor: 'var(--border-strong, #333843)',
        borderRadius: 'var(--radius-lg, 12px)',
      }}
      headerStyle={{ backgroundColor: 'var(--bg-elevated, #1D2026)', borderBottomColor: border }}
      titleStyle={{ color: 'var(--text, #ECEDEF)' }}
    >
        {/* Tabs */}
        <div style={{
          display: 'flex', gap: 4, padding: '12px 20px', borderBottom: `1px solid ${border}`,
        }}>
          {(['builtin', 'upload', 'import'] as const).map(tab => {
            const on = activeTab === tab;
            return (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                data-theme-gallery-tab={tab}
                style={{
                  padding: '8px 16px', fontSize: 13, border: 'none',
                  borderRadius: 'var(--radius-md, 8px)', cursor: 'pointer',
                  backgroundColor: on ? 'var(--primary, #7FA8FF)' : 'transparent',
                  color: on ? 'var(--on-primary, #0B1020)' : 'var(--text-secondary, #A6AAB3)',
                  display: 'flex', alignItems: 'center', gap: 6,
                  boxShadow: 'none',
                }}
              >
                {tab === 'builtin' && <Sparkles size={14} />}
                {tab === 'upload' && <Upload size={14} />}
                {tab === 'import' && <Link size={14} />}
                {tab === 'builtin' ? '内置主题' : tab === 'upload' ? '上传 DESIGN.md' : '导入 URL'}
              </button>
            );
          })}
        </div>

        {/* Content */}
        <div style={{ flex: 1, overflow: 'auto', padding: 20 }}>
          {activeTab === 'builtin' && (
            <BuiltinThemesSection
              darkThemes={builtinDark}
              lightThemes={builtinLight}
              currentTheme={currentTheme}
              onSelect={onSelect}
            />
          )}

          {activeTab === 'upload' && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 16 }}>
              <input ref={fileInputRef} type="file" accept=".md,text/markdown" onChange={handleFileUpload} style={{ display: 'none' }} id="design-md-upload" />
              <label htmlFor="design-md-upload" data-testid="theme-upload-dropzone" style={{
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12,
                padding: 32, border: `2px dashed ${border}`, borderRadius: 'var(--radius-lg, 12px)', cursor: 'pointer',
                transition: 'border-color 0.2s',
              }}>
                <Upload size={32} style={{ color: 'var(--primary, #7FA8FF)' }} />
                <span style={{ color: 'var(--text, #ECEDEF)', fontSize: 14 }}>点击上传 DESIGN.md</span>
                <span style={{ color: 'var(--text-tertiary, #7C818C)', fontSize: 12 }}>支持 Markdown 文件（解析为主题 tokens）</span>
              </label>

              {uploadedThemes.length > 0 && (
                <div style={{ width: '100%', marginTop: 20 }}>
                  <h4 style={{ color: 'var(--text-secondary, #A6AAB3)', fontSize: 12, marginBottom: 12 }}>已上传主题</h4>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
                    {uploadedThemes.map(t => (
                      <ThemeCard key={t.id} theme={t} isActive={isActive(t)} onSelect={() => onSelect(t)} />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'import' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 500, margin: '0 auto' }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="url"
                  data-testid="theme-import-url"
                  value={importUrl}
                  onChange={e => setImportUrl(e.target.value)}
                  placeholder="https://raw.githubusercontent.com/.../DESIGN.md"
                  style={{
                    flex: 1, padding: '10px 12px', fontSize: 13,
                    backgroundColor: 'var(--input, #121418)', border: `1px solid var(--input-border, #2A2F39)`,
                    borderRadius: 'var(--radius-md, 8px)', color: 'var(--text, #ECEDEF)', outline: 'none',
                  }}
                />
                <button
                  data-testid="theme-import-submit"
                  onClick={handleImportUrl}
                  disabled={importing || !importUrl.trim()}
                  style={{
                    padding: '10px 16px', fontSize: 13,
                    backgroundColor: importing ? 'var(--border, #262A33)' : 'var(--primary, #7FA8FF)',
                    color: 'var(--on-primary, #0B1020)', border: 'none', borderRadius: 'var(--radius-md, 8px)',
                    cursor: importing ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: 6,
                  }}
                >
                  <Link size={14} />
                  {importing ? '导入中…' : '导入'}
                </button>
              </div>
              {importError && <div style={{ color: 'var(--error, #E5646A)', fontSize: 12 }}>{importError}</div>}
              <p style={{ color: 'var(--text-tertiary, #7C818C)', fontSize: 12, margin: 0 }}>
                粘贴 DESIGN.md 的原始 GitHub URL，例如：
                <br />
                <code style={{ color: 'var(--text-secondary, #A6AAB3)' }}>
                  https://raw.githubusercontent.com/VoltAgent/awesome-design-md/main/design-md/claude/README.md
                </code>
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        {currentTheme && (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '12px 20px', borderTop: `1px solid ${border}`,
            backgroundColor: 'var(--bg-secondary, #131418)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Check size={16} style={{ color: 'var(--success, #5BC98B)' }} />
              <span style={{ color: 'var(--text, #ECEDEF)', fontSize: 13 }}>
                当前：<strong>{currentTheme.name}</strong>
              </span>
            </div>
            <button
              data-testid="theme-gallery-reset"
              onClick={handleReset}
              style={{
                padding: '6px 12px', fontSize: 12, backgroundColor: 'transparent',
                color: 'var(--text-secondary, #A6AAB3)', border: `1px solid ${border}`,
                borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer',
              }}
            >
              恢复默认主题
            </button>
          </div>
        )}
    </Modal>
  );
}

// ── Sub Components ──────────────────────────────────────────────────────────────

interface BuiltinThemesSectionProps {
  darkThemes: DesignTheme[];
  lightThemes: DesignTheme[];
  currentTheme: DesignTheme | null;
  onSelect: (theme: DesignTheme | null) => void;
}

function BuiltinThemesSection({
  darkThemes, lightThemes, currentTheme, onSelect,
}: BuiltinThemesSectionProps) {
  const [darkExpanded, setDarkExpanded] = useState(true);
  const [lightExpanded, setLightExpanded] = useState(true);

  const isActive = (theme: DesignTheme) => currentTheme?.id === theme.id;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {/* Dark Themes */}
      <div>
        <button
          data-testid="theme-group-dark-toggle"
          onClick={() => setDarkExpanded(!darkExpanded)}
          style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'none', border: 'none', cursor: 'pointer', marginBottom: 12 }}
        >
          <Moon size={14} style={{ color: 'var(--text-secondary, #A6AAB3)' }} />
          <span style={{ color: 'var(--text-secondary, #A6AAB3)', fontSize: 12, fontWeight: 500 }}>深色主题 ({darkThemes.length})</span>
          <ChevronRight size={14} style={{ color: 'var(--text-tertiary, #7C818C)', transform: darkExpanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.2s' }} />
        </button>
        {darkExpanded && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
            {darkThemes.map(t => <ThemeCard key={t.id} theme={t} isActive={isActive(t)} onSelect={() => onSelect(t)} />)}
          </div>
        )}
      </div>

      {/* Light Themes */}
      <div>
        <button
          data-testid="theme-group-light-toggle"
          onClick={() => setLightExpanded(!lightExpanded)}
          style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'none', border: 'none', cursor: 'pointer', marginBottom: 12 }}
        >
          <Sun size={14} style={{ color: 'var(--text-secondary, #A6AAB3)' }} />
          <span style={{ color: 'var(--text-secondary, #A6AAB3)', fontSize: 12, fontWeight: 500 }}>浅色主题 ({lightThemes.length})</span>
          <ChevronRight size={14} style={{ color: 'var(--text-tertiary, #7C818C)', transform: lightExpanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.2s' }} />
        </button>
        {lightExpanded && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
            {lightThemes.map(t => <ThemeCard key={t.id} theme={t} isActive={isActive(t)} onSelect={() => onSelect(t)} />)}
          </div>
        )}
      </div>
      </div>
  );
}

// ── Theme Card ─────────────────────────────────────────────────────────────────

interface ThemeCardProps {
  theme: DesignTheme;
  isActive: boolean;
  onSelect: () => void;
}

function ThemeCard({ theme, isActive, onSelect }: ThemeCardProps) {
  const colors = theme.tokens.colors;

  return (
    <button
      onClick={onSelect}
      data-theme-card={theme.id}
      data-active={isActive ? 'true' : 'false'}
      style={{
        display: 'flex', flexDirection: 'column', gap: 8, padding: 12,
        backgroundColor: 'var(--bg, #0E0F12)',
        border: isActive ? '2px solid var(--primary, #7FA8FF)' : '1px solid var(--border, #262A33)',
        borderRadius: 'var(--radius-md, 8px)', cursor: 'pointer', textAlign: 'left', transition: 'border-color 0.15s',
        position: 'relative', boxShadow: isActive ? '0 0 0 2px var(--primary-subtle, #7FA8FF1F)' : 'none',
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', gap: 4 }}>
        {theme.swatches.map((color, i) => (
          <div key={i} style={{ width: 18, height: 18, borderRadius: 4, backgroundColor: color, border: '1px solid var(--border, #262A33)' }} />
        ))}
      </div>

      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--text, #ECEDEF)', marginBottom: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {theme.name}
        </div>
        <div style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {theme.description}
        </div>
      </div>

      {isActive && (
        <div style={{
          position: 'absolute', top: 8, right: 8, width: 16, height: 16, borderRadius: '50%',
          backgroundColor: 'var(--primary, #7FA8FF)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <Check size={10} color="var(--on-primary, #0B1020)" />
        </div>
      )}
    </button>
  );
}
