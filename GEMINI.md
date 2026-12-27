# Gemini & Agent Operational Rules

Refer to [docs/AGENTS.md](file:///c:/Users/Joy/Desktop/joy/boiler/docs/AGENTS.md) for the complete ruleset.

## Key Directives Summary
1. **Zero Emojis**: Do not use emojis in UI text, headings, buttons, or status messages.
2. **Compact & Minimalist UI**: Clean, high-density layouts, subtle borders (`#30363d`), no bloated margins or unnecessary padding.
3. **Log-First Verification**: Use terminal logs and lightweight test scripts for logic/DSA/API checks instead of opening a browser.
4. **External API Ready**: Keep API calls routed through centralized API client architecture with configurable endpoints and environment variables.
5. **Clean Directory Hierarchy**: Standardized organization under `docs/` and modular source folders.
