# External API Integration Guide

This boilerplate comes preconfigured to connect to any external REST, GraphQL, or HTTP API cleanly and reliably.

---

## 1. Quick Integration

All outbound HTTP calls use `src/api/client.js`.

```javascript
import { ApiClient } from './src/api/client.js';

const client = new ApiClient({
  baseUrl: process.env.EXTERNAL_API_BASE_URL || 'https://api.example.com',
  apiKey: process.env.EXTERNAL_API_KEY,
  timeoutMs: 8000,
});

// GET Request
const { data } = await client.get('/v1/users');

// POST Request
const response = await client.post('/v1/users', { name: 'Joy', role: 'admin' });
```

---

## 2. Centralized Endpoints

Define and organize your endpoints in `src/api/endpoints.js`:

```javascript
export const ENDPOINTS = {
  HEALTH: () => '/health',
  USERS: {
    LIST: (page = 1) => `/users?page=${page}`,
    DETAILS: (id) => `/users/${id}`,
  },
};
```

---

## 3. Environment Variables

Store credentials in `.env` (refer to `.env.example`):

```bash
EXTERNAL_API_BASE_URL=https://api.example.com
EXTERNAL_API_KEY=your_key_here
API_TIMEOUT_MS=8000
```
