export const ENDPOINTS = {
  HEALTH: () => '/api/health',
  AUTH: {
    SIGNUP: () => '/api/auth/signup',
    LOGIN: () => '/api/auth/login',
    LOGOUT: () => '/api/auth/logout',
    ME: () => '/api/auth/me',
    EVAL_TOKEN: () => '/api/eval/token',
  },
  RESTAURANTS: {
    LIST: () => '/api/restaurants',
    MENU: (id) => `/api/restaurants/${encodeURIComponent(id)}/menu`,
  },
  CART: {
    GET: () => '/api/cart',
    ADD: () => '/api/cart/items',
    PREVIEW: () => '/api/cart/preview',
  },
  ORDERS: {
    PLACE: () => '/api/orders',
    LIST: () => '/api/orders',
    DETAILS: (id) => `/api/orders/${encodeURIComponent(id)}`,
    CANCEL: (id) => `/api/orders/${encodeURIComponent(id)}/cancel`,
    EVENTS: (id) => `/api/orders/${encodeURIComponent(id)}/events`,
  },
  MCP: () => '/mcp',
  CHAT: () => '/api/chat',
};
