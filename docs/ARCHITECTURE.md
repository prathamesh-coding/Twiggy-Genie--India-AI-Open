# Architecture & Project Structure

This repository provides a standardized, minimalist boilerplate designed for speed, AI agent collaboration, and clean separation of concerns.

---

## 1. Directory Layout

```text
boiler/
├── docs/                        # Complete project documentation & rule specifications
│   ├── AGENTS.md                # AI Agent guidelines & general repository rules
│   ├── UI_RULES.md              # Minimalist UI rules (zero emojis, compact metrics)
│   ├── DEV_DSA_WORKFLOW.md      # DIY & DSA development (terminal/log-first verification)
│   ├── API_GUIDE.md             # Universal external API integration guide
│   └── ARCHITECTURE.md          # System design and component map
├── public/
│   └── index.html               # Minimalist interface entry point
├── scripts/
│   └── run-tests.js             # Fast CLI runner for DSA, logic, and API checks
├── src/
│   ├── api/
│   │   ├── client.js            # Universal fetch client with timeouts & headers
│   │   └── endpoints.js         # Centralized endpoint catalog
│   ├── ui/
│   │   ├── app.js               # Minimal frontend controller
│   │   └── style.css            # Compact, high-density stylesheet
│   ├── utils/
│   │   └── logger.js            # Structured console/terminal logger
│   └── index.js                 # Main Node/application entry point
├── .env.example                 # Environment variables blueprint
├── .gitignore                   # Standard ignore rules
├── package.json                 # Project configuration and script runners
└── README.md                    # Root overview and documentation index
```

---

## 2. Core Pillars

1. **Simple & Modular Directory Hierarchy**:
   - `src/api/`: Network requests, error handling, endpoints.
   - `src/ui/`: Presentation layer adhering strictly to the zero-emoji and high-density rule.
   - `src/utils/`: Shared utilities such as structured loggers.
   - `docs/`: Centralized rule repository and guides.

2. **Terminal-First Verification**:
   - Algorithms, DSA modules, and API calls are verified directly in the terminal via `node scripts/run-tests.js` or `npm test`.
   - Avoid opening a browser for logic-only verification.

3. **External API Ready**:
   - `src/api/client.js` is preconfigured for base URLs, custom headers, bearer tokens, timeouts, and fallback modes.
