# Bundled UI fonts

Latin-subset variable woff2 files vendored for offline/Electron/WebBridge use.
CJK characters fall back to system fonts (PingFang SC / Noto Sans SC / Microsoft YaHei).

| File | Family | Source | Version | License |
|---|---|---|---|---|
| `geist-latin-wght-normal.woff2` | Geist | `@fontsource-variable/geist` (vercel/geist-font) | 5.3.1 | SIL OFL 1.1 (`Geist-LICENSE.txt`) |
| `geist-mono-latin-wght-normal.woff2` | Geist Mono | `@fontsource-variable/geist-mono` (vercel/geist-font) | 5.3.1 | SIL OFL 1.1 (`GeistMono-LICENSE.txt`) |
| `jetbrains-mono-latin-wght-normal.woff2` | JetBrains Mono | `@fontsource-variable/jetbrains-mono` (JetBrains/JetBrainsMono) | 5.3.1 | SIL OFL 1.1 (`JetBrainsMono-LICENSE.txt`) |

`@font-face` declarations live in `src/ui/index.css` (`font-display: swap`).
