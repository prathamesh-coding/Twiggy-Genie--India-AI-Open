# Agent Guidelines & Repository Rules

This document specifies the operational standards, behavioral rules, and architectural guidelines for AI agents and developers working across repositories cloned or derived from this boilerplate.

---

## 1. Core Principles

- **Minimalist & Zero Bloat**: Keep codebases, interfaces, and dependencies lean. Avoid unnecessary packages or complicated boilerplate.
- **Log-First / Terminal Verification**: Verify algorithms, Data Structures & Algorithms (DSA), business logic, and API calls via console output and CLI scripts. Avoid opening the browser unless visual DOM layout testing is strictly requested.
- **Direct & Modular**: Write clean, decoupled modules with clear interfaces that are ready for extension (especially external API integration).

---

## 2. UI & Design Rules

- **Zero Emojis**: Never use emojis in UI buttons, headings, alerts, cards, status badges, or labels. Use clean text labels (e.g. `[OK]`, `[ERROR]`, `[SYNC]`) or crisp minimal SVG icons.
- **Compact & High-Density Spacing**:
  - Keep padding and margins tight (`4px` to `12px`).
  - Avoid oversized hero banners, excessive whitespace, or bloated cards.
  - Prioritize clean information hierarchy and data density.
- **Minimalist Aesthetic**:
  - Dark mode or muted monochromatic slate palette.
  - Subtle 1px borders (`#30363d` or `#e5e5e5`), crisp corner radii (`4px` to `6px`).
  - Monospace or clean sans-serif typography (`Inter`, `system-ui`, `ui-monospace`, `Consolas`).
  - Instant or 100ms fast transitions only (no bouncy or gimmicky animations).

---

## 3. Workflow & Verification (DIY / DSA / Logic)

- **Verification Strategy**:
  - Always verify code execution via command-line scripts (e.g., `node scripts/run-tests.js`).
  - Inspect structured logs and exit codes rather than relying on browser rendering.
  - Write deterministic unit verification functions for every new feature or algorithmic module.
- **Logging Standards**:
  - Use structured log prefixes: `[INFO]`, `[SUCCESS]`, `[WARN]`, `[ERROR]`, `[DEBUG]`.
  - Provide meaningful context without dumping messy raw objects to stdout.

---

## 4. Folder Structure & External API Support

- **Recommended Project Layout**:
  - `docs/`: Centralized technical documentation, agent rules, and specifications.
  - `src/api/`: Universal HTTP client and external API endpoint definitions.
  - `src/ui/`: Minimalist UI components and styles.
  - `src/utils/`: Shared utilities, formatters, and loggers.
  - `scripts/`: Lightweight CLI runners and verification suites.
- **External API Integration**:
  - Centralize outbound network requests through an API client wrapper (`src/api/client.js`).
  - Endpoints must support base URL configuration, authorization headers, timeout handling (default 8000ms), and fallback error handling.
  - Never hardcode secret keys or tokens; read from environment variables via `.env`.

---

## 5. Documentation Reference

- [UI Rules & Design Tokens](file:///c:/Users/Joy/Desktop/joy/boiler/docs/UI_RULES.md)
- [DIY, DSA & Verification Workflow](file:///c:/Users/Joy/Desktop/joy/boiler/docs/DEV_DSA_WORKFLOW.md)
- [External API Integration Guide](file:///c:/Users/Joy/Desktop/joy/boiler/docs/API_GUIDE.md)
- [Architecture & Layout Guide](file:///c:/Users/Joy/Desktop/joy/boiler/docs/ARCHITECTURE.md)
