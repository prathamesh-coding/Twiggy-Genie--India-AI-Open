# UI Design Rules & Standards

This document establishes the UI design standards to keep interfaces clean, functional, compact, and professional.

---

## 1. Zero Emoji Directive

- **Strict Ban**: Do not use emojis in UI components, including:
  - Buttons (`[Submit]`, `[Run]`, `[Clear]`, not 🚀 or 🗑️)
  - Headings and Titles (clean typography only)
  - Status Indicators (use `[OK]`, `[ERROR]`, `[ONLINE]`, `Active`, `Idle`)
  - Alerts and Toast messages
- **Icon Alternative**: If visual cues are required, use crisp, minimal SVG stroke icons or monospace status tags.

---

## 2. High-Density & Compact Layout

- **Spacing & Padding**:
  - Container padding: `8px` to `16px` maximum.
  - Button and Input padding: `4px 8px` to `6px 12px`.
  - Grid / flex gaps: `8px` to `12px`.
  - Avoid large blank hero sections or oversized margins.
- **Borders & Radii**:
  - Border width: `1px solid #30363d` (dark) or `#e1e4e8` (light).
  - Corner radius: `4px` to `6px` (sharp, modern edges).
- **Typography**:
  - System font stack or monospace fonts (`ui-monospace`, `Consolas`, `Inter`, `system-ui`).
  - Base font size: `12px` to `14px` for tight information display.

---

## 3. Color Palette

- **Background**: `#0f1117` (primary), `#161b22` (surface card).
- **Border**: `#30363d`.
- **Text**: `#f0f6fc` (primary), `#8b949e` (muted/secondary).
- **Accents**: `#238636` (green/success), `#2f81f7` (blue/action), `#f85149` (red/error).
