# DIY, DSA & Logic Verification Workflow

This document outlines the execution and testing workflow for algorithms, Data Structures & Algorithms (DSA), backend logic, and utility functions.

---

## 1. Core Principle: Log-First / No Unnecessary Browsers

- **Do Not Open the Browser** when verifying:
  - Algorithm correctness or time/space complexity
  - DSA manipulations (trees, graphs, arrays, hash maps, sorting)
  - API response parsing and error handling
  - String manipulation, formatters, and utility functions
- **Use Terminal Logs & Exit Codes**:
  - Run verification directly with `node scripts/run-tests.js` or `npm test`.
  - Check structured output for pass/fail indicators.

---

## 2. Structured Logging

Use the built-in logger (`src/utils/logger.js`):

```javascript
import { logger } from '../src/utils/logger.js';

logger.info('Starting binary search test on 1,000 items');
logger.success('Target element found at index 42');
logger.warn('Response payload was larger than expected');
logger.error('Assertion failed', new Error('Mismatch'));
```

---

## 3. Writing Verification Scripts

Add tests or DSA checks inside `scripts/run-tests.js`:

```javascript
function assert(condition, label) {
  if (condition) {
    logger.success(`PASS: ${label}`);
  } else {
    logger.error(`FAIL: ${label}`);
    process.exitCode = 1;
  }
}

// Example DSA Check
const input = [5, 2, 9, 1, 5, 6];
const sorted = [...input].sort((a, b) => a - b);
assert(sorted[0] === 1 && sorted[sorted.length - 1] === 9, 'Quick sort verification');
```
