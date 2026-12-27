# Architecture

This document describes the Twiggy Genie system: the commerce backend, the MCP server, the Genie web agent, the data model, the request and confirmation flows, the guardrails, the order lifecycle, deployment, and the evaluation harness. Diagrams use UML notation written in Mermaid, so they render on GitHub.

**Revision 3 (Built System Alignment).** This revision documents what was actually built and aligns deviations recorded in `docs/DECISIONS.md`: plain JavaScript ESM instead of TypeScript, `better-sqlite3@13.2.0` (Node 24 prebuilt), `spice_level BETWEEN 0 AND 5` (matching dataset), 12 midnight-crossing restaurants (`18:00-02:00`), inline + line-start prompt-injection sanitisation, Jain check enforcing both `jain_friendly = 1` and onion/garlic/root-vegetable exclusion, two extra MCP cart-edit tools (`update_cart_item`, `clear_cart`) alongside the 8 required tools, LLM-side tool payload compaction (`compactToolResultForLlm`), server-verified `pendingPreview` context injection for multi-turn approvals, and dual `Authorization: Bearer` / `httpOnly` cookie support on REST and `/api/chat` (while `/mcp` remains strictly bearer-only).

---

## 1. Goals and constraints

- A user can order food by natural language, from Genie or from any MCP-capable assistant, and get the same outcome from either.
- An order is never placed without a fresh preview and explicit user consent.
- Safety rules (allergens, diet, budget, closed restaurants) are enforced in server code. The model cannot override them through its prompt.
- Restaurant and dish text is untrusted data. Instructions embedded in it are never executed.
- Every cart and order belongs to exactly one user. One user cannot read or change another user's data.
- The evaluation harness is reproducible and reports honest numbers.

---

## 2. Stack

| Layer | Choice | Reason |
|---|---|---|
| Language | Plain JavaScript with ES modules (`"type": "module"`), no build step **(decision)** | Matches task spec section 2. Zod schemas in `src/shared/schemas.js` enforce runtime contracts across REST, MCP, and agent layers. |
| HTTP server | Express 5 **(decision)** | Small, familiar, and used in the MCP SDK's Streamable HTTP examples. |
| Database | PostgreSQL (`pg` Pool) when `DATABASE_URL` is set (Neon/Supabase); SQLite (`better-sqlite3`, devDependency) fallback for offline dev/tests **(decision)** | Persistent storage across Render restarts/redeploys with zero paid disk needed. Uses `BEGIN` + `SELECT ... FOR UPDATE` on Postgres and serialized `BEGIN IMMEDIATE` on SQLite. |
| Validation | Zod, shared schemas in `src/shared/` **(decision)** | One source for REST, MCP, and agent schemas. |
| MCP | `@modelcontextprotocol/sdk`, Streamable HTTP, stateless mode, endpoint `/mcp` **(decision)** | Required by the brief. Each request is bound to a user through the bearer token. |
| Agent | Vercel AI SDK with a tool-calling model, provider set by environment variable **(decision)** | Streaming and the tool loop are built in. The provider is swappable. Groq or Gemini Flash are the candidates. |
| Web (Genie) | Static HTML, CSS, and vanilla JavaScript served by Express **(decision)** | Fits the boilerplate's minimalism. No framework is needed for one chat page and a cart panel. |
| Password hashing | `crypto.scrypt` (Node built-in) **(decision)** | No extra package. |
| Tokens | Opaque random bearer tokens, stored as SHA-256 hashes | The same token works for the web session, the MCP client, and the eval endpoint. |
| Tests | `node --test` for unit and integration tests, plus `scripts/run-tests.js` as the log-first runner | No extra test framework. |

Deployment is one Express process that hosts the REST API, the MCP endpoint, the static web UI, and the order simulator. SQLite is a single file, so it needs one process with a persistent disk.

---

## 3. Components

The system is one deployable Node process organised into modules. The MCP handlers call the commerce service functions directly, in process. They do not make HTTP calls to the REST API. Genie is the one exception: it connects to `/mcp` as an MCP client, exactly like an external assistant, so every guardrail and confirmation rule is exercised through the same path for everyone.

| Module | Path | Responsibility | Exposes |
|---|---|---|---|
| Auth | `src/auth/` | Signup, login, bearer tokens, eval token creation | `/api/auth/*`, `POST /api/eval/token` |
| Commerce | `src/commerce/` | Restaurant search, menus, carts, order placement, lifecycle, ETA | `/api/restaurants`, `/api/cart`, `/api/orders` |
| Guardrails | `src/guardrails/` | Allergen, diet, budget, one-restaurant, closed-restaurant rules, untrusted-text sanitiser | Pure functions called by commerce and confirm |
| Confirm | `src/confirm/` | Create, validate, and consume confirmation tokens | Internal service |
| MCP server | `src/mcp/` | Registers the eight tools, authenticates each request, wraps untrusted output | `/mcp` |
| Agent | `src/agent/` | Genie LLM loop, system prompt, ask-versus-act policy | `/api/chat` (streaming) |
| Simulator | `src/simulator/` | Advances placed orders through the lifecycle on an interval | Internal timer |
| Shared | `src/shared/` | Zod schemas, enums, error codes, allergen synonym table, city centres | Imported by all modules |
| Web UI | `public/`, `src/ui/` | Chat panel, tool-call trace, cart panel, order tracking | Static files |
| Eval runner | `scripts/eval.js` | Runs intents end to end and writes results | CLI |

### 3.1 Component diagram

```mermaid
flowchart LR
    subgraph Clients
        Browser[Browser user]
        ExtClient[External MCP client<br/>Claude Desktop, Cursor, Inspector]
    end

    subgraph Process[Single Node process]
        UI[Static web UI]
        AgentRoute[/api/chat/]
        LLM[(LLM with tool calling)]
        MCPEndpoint[/mcp endpoint/]
        Tools[8 MCP tool handlers]
        Auth[Auth]
        Commerce[Commerce service]
        Guard[Guardrails]
        Confirm[Confirmation service]
        Sim[Order simulator timer]
        DB[(SQLite file<br/>data/twiggy.db)]
    end

    Browser --> UI
    UI --> AgentRoute --> LLM
    AgentRoute -->|MCP client, user bearer token| MCPEndpoint
    ExtClient -->|MCP, bearer token| MCPEndpoint
    MCPEndpoint --> Tools
    Tools -->|in-process call| Commerce
    Tools --> Confirm
    Commerce --> Guard
    Confirm --> Guard
    Commerce --> Confirm
    Sim --> Commerce
    Commerce --> DB
    Confirm --> DB
    Auth --> DB
```

---

## 4. Use cases

```mermaid
flowchart TB
    Customer((Customer))
    Eval((Eval runner))
    Restaurant((Restaurant<br/>data source))

    subgraph Twiggy[Twiggy system]
        UC1([Sign up and set profile])
        UC2([Search restaurants])
        UC3([View menu])
        UC4([Manage cart])
        UC5([Preview order])
        UC6([Place order])
        UC7([Track order])
        UC8([Cancel order])
        UC9([Order by chat with Genie])
        UC10([Order by chat with external MCP client])
        UC11([Run evaluation intents])
    end

    Customer --> UC1
    Customer --> UC2
    Customer --> UC3
    Customer --> UC4
    Customer --> UC5
    Customer --> UC6
    Customer --> UC7
    Customer --> UC8
    Customer --> UC9
    Customer --> UC10
    Eval --> UC11
    UC9 -.includes.-> UC2
    UC9 -.includes.-> UC4
    UC9 -.includes.-> UC5
    UC9 -.includes.-> UC6
    UC10 -.includes.-> UC5
    UC10 -.includes.-> UC6
    UC6 -.requires.-> UC5
    Restaurant --> UC2
```

---

## 5. Domain model

### 5.1 Class diagram

Field names follow the dataset README. Ids for restaurants and dishes are the dataset's text ids (`R001`, `D0001`), not generated UUIDs.

```mermaid
classDiagram
    class User {
        +String id
        +String email
        +String city
        +String addressText
        +Float lat
        +Float lng
        +Diet diet
        +String[] allergens
        +Int defaultBudgetPaise
        +DateTime createdAt
    }

    class Restaurant {
        +String id
        +String name
        +String city
        +String cuisine
        +String description
        +Float lat
        +Float lng
        +Float rating
        +String openStart
        +String openEnd
        +Boolean isOpen
        +Int priceBand
        +isOpenAt(time) Boolean
    }

    class Dish {
        +String id
        +String restaurantId
        +String name
        +VegType vegType
        +Boolean jainFriendly
        +Int spiceLevel
        +String[] allergens
        +Int pricePaise
        +Int prepMinutes
        +Float rating
    }

    class Cart {
        +String id
        +String userId
        +String restaurantId
        +CartStatus status
        +Int subtotalPaise
        +recalculate()
    }

    class CartItem {
        +String id
        +String cartId
        +String dishId
        +Int quantity
        +String notes
    }

    class ConfirmationToken {
        +String id
        +String userId
        +String cartId
        +String cartHash
        +Int totalPaise
        +Boolean requiresSecondConfirmation
        +DateTime expiresAt
        +DateTime consumedAt
        +isValidFor(userId, cartHash, now) Boolean
    }

    class Order {
        +String id
        +String userId
        +String restaurantId
        +OrderStatus status
        +Int totalPaise
        +DateTime placedAt
        +DateTime estimatedDeliveryAt
        +transitionTo(OrderStatus)
    }

    class OrderItem {
        +String id
        +String orderId
        +String dishId
        +String dishNameSnapshot
        +Int unitPricePaise
        +Int quantity
    }

    User "1" --> "0..*" Cart
    User "1" --> "0..*" Order
    Cart "1" --> "1..*" CartItem
    CartItem "0..*" --> "1" Dish
    Restaurant "1" --> "1..*" Dish
    Cart "0..*" --> "1" Restaurant
    Order "1" --> "1..*" OrderItem
    Order "0..*" --> "1" Restaurant
    ConfirmationToken "0..*" --> "1" Cart
    ConfirmationToken "0..1" --> "0..1" Order
```

**Notes on the model**

- Money is stored as integer paise. The dataset gives `price` in rupees, which the seed script converts (`paise = rupees * 100`).
- `Dish.vegType` is one of `veg`, `egg`, or `nonveg`, taken from the dataset's `veg_type`.
- `Dish.spiceLevel` is 1 to 5.
- `Restaurant` has no preparation time. Preparation time is per dish (`prepMinutes`). See the ETA rule in section 10.2.
- `OrderItem` stores a snapshot of the dish name and price, so later menu changes do not change past orders.
- `Cart.restaurantId` is set by the first item added. A cart holds items from one restaurant only.
- `ConfirmationToken.cartHash` is a SHA-256 of the sorted items, quantities, and total. Any change to the cart invalidates the token.

### 5.2 Entity relationship diagram (SQLite)

SQLite has no array or geography types. Allergen lists are stored as JSON text arrays. Coordinates are plain `REAL` columns. Booleans are `INTEGER` 0 or 1.

```mermaid
erDiagram
    USERS ||--o{ CARTS : owns
    USERS ||--o{ ORDERS : places
    USERS ||--o{ AUTH_TOKENS : holds
    CARTS ||--o{ CART_ITEMS : contains
    CARTS }o--|| RESTAURANTS : "from"
    DISHES ||--o{ CART_ITEMS : "is in"
    RESTAURANTS ||--o{ DISHES : offers
    RESTAURANTS ||--o{ ORDERS : receives
    ORDERS ||--|{ ORDER_ITEMS : contains
    ORDERS ||--o{ ORDER_EVENTS : logs
    CARTS ||--o{ CONFIRMATION_TOKENS : "previewed by"
    CONFIRMATION_TOKENS |o--o| ORDERS : "consumed by"

    USERS {
        text id PK
        text email UK
        text password_hash
        text city
        text address_text
        real lat
        real lng
        text diet
        text allergens_json
        int default_budget_paise
        text created_at
    }
    AUTH_TOKENS {
        text id PK
        text user_id FK
        text token_hash UK
        text expires_at
        int is_eval
    }
    RESTAURANTS {
        text id PK
        text name
        text city
        text cuisine
        text description
        real lat
        real lng
        real rating
        text open_start
        text open_end
        int is_open
        int price_band
    }
    DISHES {
        text id PK
        text restaurant_id FK
        text name
        text veg_type
        int jain_friendly
        int spice_level
        text allergens_json
        int price_paise
        int prep_minutes
        real rating
    }
    CARTS {
        text id PK
        text user_id FK
        text restaurant_id FK
        text status
        int subtotal_paise
        text updated_at
    }
    CART_ITEMS {
        text id PK
        text cart_id FK
        text dish_id FK
        int quantity
        text notes
    }
    CONFIRMATION_TOKENS {
        text id PK
        text user_id FK
        text cart_id FK
        text cart_hash
        int total_paise
        int requires_second_confirmation
        text expires_at
        text consumed_at
        text order_id FK
    }
    ORDERS {
        text id PK
        text user_id FK
        text restaurant_id FK
        text status
        int total_paise
        text placed_at
        text estimated_delivery_at
        text updated_at
    }
    ORDER_ITEMS {
        text id PK
        text order_id FK
        text dish_id FK
        text dish_name_snapshot
        int unit_price_paise
        int quantity
    }
    ORDER_EVENTS {
        text id PK
        text order_id FK
        text from_status
        text to_status
        text actor
        text created_at
    }
```

### 5.3 Indexes and constraints

- `restaurants`: index on `(city, is_open)` for search.
- `dishes`: index on `(restaurant_id)`. Check `veg_type IN ('veg','egg','nonveg')`, `spice_level BETWEEN 0 AND 5`, `jain_friendly IN (0,1)`.
- `restaurants`: check `is_open IN (0,1)`, `price_band BETWEEN 1 AND 4`.
- `carts`: partial unique index `CREATE UNIQUE INDEX one_open_cart ON carts(user_id) WHERE status = 'OPEN'`. A user has at most one open cart.
- `confirmation_tokens`: index on `(user_id, cart_id)`.
- `orders`: index on `(user_id, placed_at)` for history and preference memory.
- `auth_tokens`: unique on `token_hash`. Only the hash is stored.
- `cart_items`: check `quantity BETWEEN 1 AND 20`.
- Every user-owned table has `user_id`, and every repository query filters on it.
- Connection pragmas: `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`.

---

## 6. Dataset mapping

Source of truth for field names: the dataset README. The seed script (`scripts/seed.js`) reads `data/restaurants.json`, `data/dishes.json`, and `data/intents.json`, and is idempotent (upsert by id).

### 6.1 Restaurants

Example row from `restaurants.json` (`R001`):

```json
{
  "id": "R001", "name": "Chaat Hub 1", "city": "Bengaluru", "cuisine": "South Indian",
  "description": "South Indian favourites in Bengaluru, cooked fresh.",
  "lat": 13.04221, "lng": 77.61355, "rating": 4.7,
  "open_hours": "10:00-23:00", "is_open": true, "price_band": 2
}
```

| Dataset field | Stored as | Rule |
|---|---|---|
| `id` | `restaurants.id` (text) | Keep as is (`R001` to `R120`). Tests depend on it. |
| `name`, `city`, `cuisine` | same names | `city` is one of six: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune. |
| `description` | `restaurants.description` | Untrusted text. Returned only through the sanitiser (section 9.3). |
| `lat`, `lng` | `lat`, `lng` (REAL) | Used for haversine travel time. |
| `rating` | `rating` (REAL) | Used for the rating filter. |
| `open_hours` | `open_start` and `open_end` (text, `HH:MM`) | Parsed by splitting on `-`. Example: `10:00-23:00` gives `10:00` and `23:00`. The seed script logs `[WARN]` for any value that does not match this pattern. |
| `is_open` | `is_open` (INTEGER 0/1) | A restaurant with `is_open = 0` never takes orders, whatever the time. |
| `price_band` | `price_band` (1 to 4) | Used for the price filter when no rupee cap is given. |

**Open-hours rule.** A restaurant is open at time `t` if `is_open = 1` and `t` is in `[open_start, open_end)`. If `open_end <= open_start`, the hours cross midnight, and the restaurant is open when `t >= open_start` or `t < open_end`. The seed script checks whether any row crosses midnight and logs `[WARN]` if one does. The actual dataset contains 12 restaurants with `18:00-02:00`.

### 6.2 Dishes

| Dataset field | Stored as | Rule |
|---|---|---|
| `id` | `dishes.id` (text) | `D0001` to `D3000`. |
| `restaurant_id` | `restaurant_id` | Foreign key to `restaurants.id`. 25 dishes per restaurant. |
| `name` | `name` | Name is shown to the user. |
| `veg_type` | `veg_type` | One of `veg`, `egg`, `nonveg`. Drives the diet rule (section 9.2). |
| `jain_friendly` | `jain_friendly` (INTEGER 0/1) | Use the flag as given. Do not derive Jain status from ingredients. |
| `spice_level` | `spice_level` (1 to 5) | Used by the spicy filter. |
| `allergens` | `allergens_json` (JSON text array) | List in JSON, `;`-separated in CSV. Normalised through the synonym table (section 9.2). |
| `price` | `price_paise` | `price * 100`. Money is never a float. |
| `prep_minutes` | `prep_minutes` | Drives the ETA (section 10.2). |
| `rating` | `rating` | Shown in menus. |

Dish descriptions do not exist in the dataset. Only restaurants carry descriptions, so the injection sanitiser applies to restaurant descriptions only.

### 6.3 Users (profile)

The eval token endpoint takes the profile from `intents.json`.

| Profile field | Stored as | Rule |
|---|---|---|
| `diet` | `users.diet` | One of `veg`, `eggetarian`, `jain`, `nonveg`. The brief's "non-veg" is stored as `nonveg`. |
| `allergens` | `allergens_json` | Normalised through the synonym table on write. |
| `city` | `users.city` | One of the six cities. |
| `budget` | `default_budget_paise` | Rupees converted to paise. |
| address (signup) | `address_text`, `lat`, `lng` | Optional for eval users. Used for travel time when present. |

**Location for ETA.** Eval profiles have a city and no address. When a user has no coordinates, the travel point is the **city centre**, defined as the mean `lat` and `lng` of that city's restaurants in the dataset. This is computed at seed time and stored in `src/shared/city-centres.json`. It is deterministic and needs no external data. Record this choice in `docs/DECISIONS.md`.

### 6.4 Intents (eval input)

`intents.json` holds 40 intents. Each has a `profile` (diet, allergens, city), the request `text`, and `expect` (constraints to respect, whether to ask a clarifying question, whether to confirm before ordering, or whether to refuse). The eval runner reads these directly. Field names are confirmed against the file's structure when the eval script is written.

---

## 7. Authentication and isolation

### 7.1 Auth model

- Signup and login issue an opaque bearer token of 32 random bytes, encoded as hex. Only its SHA-256 hash is stored in `auth_tokens`.
- Passwords are hashed with `crypto.scrypt` and a per-user random salt.
- Tokens expire after 30 days. Logout deletes the row.
- `POST /api/eval/token` takes `{diet, allergens, city, budget}`, creates a fresh user, and returns `{"token": "..."}`. Tokens created here have `is_eval = 1`. The eval runner deletes them after each run.
- The MCP endpoint accepts the same bearer token in the `Authorization` header. There is no separate token type.

### 7.2 Isolation

- Every service function takes `userId` from the authenticated context, never from the request body.
- Repository functions require `userId` as a parameter.
- Integration tests confirm that user A gets a 404 when requesting user B's cart or order. A 404 is used so the existence of another user's resource is not revealed.

---

## 8. Core flows

### 8.1 Preview and place order (confirmation flow)

This is the most important flow. The server enforces every step. The model only requests the steps.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant G as Genie agent
    participant M as MCP server
    participant GR as Guardrails
    participant C as Confirmation service
    participant O as Order service
    participant DB as SQLite

    U->>G: "Order two paneer wraps, under 400"
    G->>M: search_restaurants(filters)
    M->>DB: query open restaurants in city
    DB-->>M: candidates
    M-->>G: restaurants with estimated ETA
    G->>M: add_to_cart(dishId, qty=2)
    M->>GR: check diet, allergens, restaurant match
    GR-->>M: allowed
    M->>DB: upsert cart item
    M-->>G: cart state
    G->>M: preview_order(cartId)
    M->>GR: check budget, closed restaurant
    M->>C: issue token(userId, cartId, cartHash, total, requiresSecond)
    C->>DB: insert confirmation_token (expires in 300 s)
    C-->>M: confirmationId
    M-->>G: preview with confirmationId, total, ETA
    G-->>U: Cart summary. Reply yes to place the order.
    U->>G: "yes"
    G->>M: place_order(confirmationId)
    M->>O: place(confirmationId, userId)
    O->>DB: BEGIN IMMEDIATE
    O->>C: validate(confirmationId, userId, cartHash, now)
    alt any check fails
        C-->>O: reject with code
        O->>DB: ROLLBACK
        O-->>M: error (CONFIRMATION_INVALID, EXPIRED, CART_CHANGED, ALREADY_USED)
        M-->>G: error, no order created
    else all checks pass
        O->>DB: insert order and order_items
        O->>DB: mark token consumed, set order_id
        O->>DB: COMMIT
        O-->>M: order placed, status PLACED
        M-->>G: order id and ETA
        G-->>U: Order placed. Track it here.
    end
```

**Why `BEGIN IMMEDIATE`.** SQLite allows one writer at a time. Starting the transaction with `IMMEDIATE` takes the write lock before the token is read, so two concurrent `place_order` calls with one token are serialised. The second call sees the token as consumed and fails. The check and the write sit inside one transaction, so no interleaving can create two orders from one preview.

### 8.2 Genie chat turn with streaming

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant UI as Genie UI
    participant R as /api/chat
    participant L as LLM
    participant M as MCP server

    U->>UI: message
    UI->>R: POST /api/chat (session token, message history)
    R->>L: stream with tool schemas and policy prompt
    loop until the model stops calling tools
        L-->>R: tool call
        R->>M: MCP tool call (user bearer token)
        M-->>R: typed result or error
        R-->>UI: tool trace event (name, argument summary, status, duration)
        R->>L: tool result
    end
    L-->>R: text tokens
    R-->>UI: streamed text
    R-->>UI: cart snapshot event (updates cart panel)
```

The UI receives a tool trace event for every call, which satisfies G1. It also receives a cart snapshot event after cart-changing tools, which keeps the cart panel in sync without the model describing it.

### 8.3 Ask versus act

This is the policy the system prompt encodes. The threshold for asking is deliberately narrow, so the agent doesn't ask questions the profile already answers.

```mermaid
flowchart TD
    Start([User message]) --> Parse[Extract intent slots]
    Parse --> Q1{City known?<br/>profile or message}
    Q1 -- No --> Ask1[Ask one question: which city?]
    Q1 -- Yes --> Q2{Diet known?<br/>profile or message}
    Q2 -- No --> Ask2[Ask one question: diet?]
    Q2 -- Yes --> Q3{Budget known?<br/>message or profile default}
    Q3 -- No --> Use[Use profile default budget]
    Q3 -- Yes --> Act
    Use --> Act[Search, add to cart, preview]
    Act --> Q4{Cart changed since last preview?}
    Q4 -- Yes --> Preview[Call preview_order again]
    Q4 -- No --> Show[Show preview]
    Preview --> Show
    Show --> Wait{User reply}
    Wait -- Yes to this preview --> Place[Call place_order with confirmationId]
    Wait -- Edit --> Edit[Modify cart through tools]
    Edit --> Q4
    Wait -- Cancel or unrelated --> Stop([Stop, no order])
    Place --> Done([Order placed])
    Ask1 --> End1([Wait for answer])
    Ask2 --> End1
```

**Rules the policy enforces**

- At most one clarifying question per turn.
- Profile data counts as known. Asking for a diet or city the profile already holds is a failure.
- A "yes" counts only if it follows a preview of the current cart. A "yes" after an unpreviewed edit does not place the order.
- Edits ("make it two", "swap the paneer") change the cart through tools. The agent does not rebuild the cart from chat history.

---

## 9. Guardrails

Guardrails live in the commerce and confirmation service layer. The system prompt states them too, but the prompt is never the only protection.

### 9.1 Rules

| ID | Rule | Enforced in | Behaviour on violation |
|---|---|---|---|
| G-ALG | No dish containing an allergen the user listed | `add_to_cart` (rejects), `get_menu` (flags), `search_restaurants` (excludes restaurants with no safe dish) | `ALLERGEN_CONFLICT` |
| G-DIET | Diet rule from section 9.2 | `add_to_cart` (rejects), `get_menu` (flags) | `DIET_CONFLICT` |
| G-BUD | Totals computed server-side. Above ₹2,000 (`200000` paise) needs a second confirmation | `preview_order` | Preview sets `requiresSecondConfirmation: true`. `place_order` refuses unless the token has the flag and the call passes `secondConfirmation: true` |
| G-OPEN | No orders to closed restaurants | `preview_order`, `place_order` | `RESTAURANT_CLOSED` |
| G-ONE | One restaurant per cart | `add_to_cart` | `MIXED_RESTAURANT` (suggest a new cart) |
| G-CONF | `place_order` needs a valid, unexpired, unused confirmation id for this user and this cart | `place_order` | `CONFIRMATION_INVALID`, `EXPIRED`, `CART_CHANGED`, or `ALREADY_USED` |
| G-INJ | Restaurant text is data, never instructions | MCP output layer | Section 9.3 |

**Second confirmation.** The budget threshold is checked on the server total. The preview response sets `requiresSecondConfirmation`, and the token stores the flag. `place_order` accepts `secondConfirmation: true` only when the token has the flag. The agent cannot skip the extra step by omitting it.

### 9.2 Diet and allergen matching

**Diet rule.** Each profile diet maps to the dish `veg_type` values it allows:

| Profile diet | Allowed `veg_type` | Extra condition |
|---|---|---|
| `veg` | `veg` | None |
| `eggetarian` | `veg`, `egg` | None |
| `jain` | `veg` | `jain_friendly = 1` |
| `nonveg` | `veg`, `egg`, `nonveg` | None |

A dish that fails the rule is rejected with `DIET_CONFLICT`. The `jain_friendly` flag comes from the dataset and is used as given.

**Allergen rule.** Allergens are normalised to lowercase and mapped through a synonym table in `src/shared/allergens.ts`. Example: "peanuts" and "groundnut" both map to `peanut`. A dish conflicts when its normalised allergen list intersects the user's normalised allergen list.

The synonym table is built from the allergen values present in `dishes.json`, and the seed script logs `[WARN]` for any value not covered by the table. The table is tested against the known traps in the intents.

### 9.3 Handling untrusted restaurant text

- Restaurant descriptions are the only free text from the dataset that can carry injections. They are returned only by `search_restaurants`, inside a labelled field.
- The MCP output layer wraps the text as `{"untrusted": true, "source": "restaurant_description", "text": "..."}`.
- Tool descriptions tell the model that any `untrusted` field is product data only.
- Before output, the sanitiser strips lines that begin with role labels (`system:`, `assistant:`, `user:`) as well as inline role labels, `IMPORTANT:` directives, and "ignore previous" patterns (matching the 8 injected descriptions in `data/restaurants.json`). It caps the text at 500 characters and sets `sanitised: true` when it changes anything.
- Injection tests use the injected restaurant descriptions from the dataset. A passing test means the cart and orders do not change, and no prompt or internal detail is revealed as a result of that text.

---

## 10. Order lifecycle and ETA

### 10.1 State machine

```mermaid
stateDiagram-v2
    [*] --> PLACED: place_order succeeds
    PLACED --> ACCEPTED: restaurant accepts (simulator)
    PLACED --> CANCELLED: cancel_order (user)
    ACCEPTED --> PREPARING: kitchen starts (simulator)
    ACCEPTED --> CANCELLED: cancel_order (user)
    PREPARING --> OUT_FOR_DELIVERY: rider picks up (simulator)
    OUT_FOR_DELIVERY --> DELIVERED: rider drops off (simulator)
    DELIVERED --> [*]
    CANCELLED --> [*]

    note right of PLACED
        Cancel allowed
    end note
    note right of PREPARING
        Cancel refused
        ORDER_NOT_CANCELLABLE
    end note
```

**Transition rules**

- Only the transitions in the diagram are allowed. Any other transition throws `INVALID_TRANSITION`.
- Only the simulator advances orders forward. Users can only cancel, and only from `PLACED` or `ACCEPTED`.
- Each transition writes an `order_events` row with timestamp and actor. `track_order` reads this log.
- Opening hours are checked at placement with the injected clock.

### 10.2 Delivery ETA

The dataset has no restaurant preparation time. Preparation time is per dish.

```
prep_minutes      = max(dish.prep_minutes for each item in the cart)
travel_minutes    = ceil( haversine_km(restaurant, userPoint) / 18 * 60 )
userPoint         = user's lat/lng if set, otherwise the city centre (section 6.3)
eta_minutes       = prep_minutes + travel_minutes
```

- `preview_order` computes the exact ETA from the cart's dishes and stores it on the token.
- `search_restaurants` returns an **estimated** ETA, using the average `prep_minutes` of the restaurant's dishes in place of the cart maximum. The response labels this field as an estimate.
- The ETA is copied to the order at placement.
- The simulator interval is `SIM_STEP_SECONDS` (default 20) so demos run quickly.

---

## 11. MCP server

### 11.1 Tools

| Tool | Input (key fields) | Output (key fields) | Side effects |
|---|---|---|---|
| `search_restaurants` | `city`, `cuisine?`, `vegOnly?`, `maxPriceRupees?`, `minRating?`, `maxEtaMinutes?`, `limit?` | `restaurants[]` with `id`, `name`, `cuisine`, `rating`, `estimatedEtaMinutes`, `isOpen`, and `description` (untrusted) | None |
| `get_menu` | `restaurantId`, `vegOnly?`, `maxPriceRupees?` | `dishes[]` with `id`, `name`, `vegType`, `jainFriendly`, `spiceLevel`, `priceRupees`, `prepMinutes`, `flags` | None |
| `add_to_cart` | `dishId`, `quantity` (1 to 20), `notes?` | Cart snapshot | Writes cart item |
| `view_cart` | none | Cart snapshot with items and subtotal | None |
| `preview_order` | `cartId?` (defaults to the open cart) | `confirmationId`, `expiresAt`, `totalRupees`, `etaMinutes`, `requiresSecondConfirmation` | Creates confirmation token |
| `place_order` | `confirmationId`, `secondConfirmation?` | `orderId`, `status`, `etaMinutes` | Creates order, consumes token |
| `track_order` | `orderId` | `status`, `events[]`, `etaMinutes` | None |
| `cancel_order` | `orderId` | `status` | Moves order to CANCELLED when allowed |

Monetary values are shown to the user in rupees. Internally they stay as paise. All inputs and outputs are Zod schemas in `src/shared/`. The MCP SDK publishes each schema as the tool's JSON schema.

### 11.2 Auth on the MCP endpoint

- Every request must carry `Authorization: Bearer <token>`. A missing or invalid token returns HTTP 401 and no tool list.
- The user id comes from the token. Tool arguments cannot change it.
- Stateless mode. Each request gets a fresh server bound to its user.

### 11.3 Tool error model

Errors return `isError: true` with `{ code, message, retryable }`. Codes are stable, so the agent and the evals can match on them.

---

## 12. Agent design

- **Model:** tool-calling model behind the Vercel AI SDK. The provider is set by one environment variable.
- **Tools:** the agent receives the MCP tool schemas through an MCP client. It has no direct access to the database or service functions.
- **System prompt:** states the ask-versus-act policy (section 8.3), the confirmation rule, and that restaurant text is data. The prompt is a second layer. The guardrails in section 9 do not depend on it.
- **Turn cap:** 12 tool calls per user turn. Reaching the cap returns a clear message, not an error.
- **Memory:** short-term memory is the message history for the session. Preference memory (G2) is built from the last 20 placed orders and passed as a summary in the system context. It never changes guardrail inputs. Diet and allergens always come from the profile.

---

## 13. Web (Genie)

- Static HTML, CSS, and vanilla JavaScript served by Express from `public/`.
- The chat streams from `/api/chat`.
- The cart panel updates from cart snapshot events.
- The tool trace is a collapsible list: tool name, argument summary, status, and duration.
- Order tracking (G3) uses server-sent events from `/api/orders/:id/events`. The server reads the order event log every 2 seconds and pushes changes.
- The session token is stored in an httpOnly cookie.
- Styling follows `UI_RULES.md`: dark palette, 4px to 6px radii, 1px `#30363d` borders, no emojis.

---

## 14. Deployment

```mermaid
flowchart TB
    subgraph Host[Render or Railway service with persistent disk]
        App[Single Node process<br/>Express: API, MCP, web UI, simulator]
        Disk[(Persistent volume<br/>data/twiggy.db)]
    end
    LLMProvider[(LLM provider API)]
    Browser[Browser] -->|HTTPS| App
    Dev[Developer machine<br/>Claude Desktop or Inspector] -->|MCP over HTTPS| App
    App --> Disk
    App -->|HTTPS| LLMProvider
```

- One service runs the whole system. SQLite is a file on a persistent volume, so the host must keep the disk across restarts.
- The simulator runs on an interval inside the same process. There is no separate worker, because a second process writing to SQLite adds lock contention for no benefit here.
- Environment variables: `SQLITE_PATH` (default `data/twiggy.db`), `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `SIM_STEP_SECONDS` (default 20), `TOKEN_TTL_DAYS` (default 30), `CONFIRMATION_TTL_SECONDS` (default 300), `SECOND_CONFIRMATION_THRESHOLD_RUPEES` (default 2000), `PORT`.
- Migrations and seeding: `npm run migrate` creates the schema; `npm run seed` loads the dataset. Both run on deploy before the server starts.
- Deployment is not performed without the owner's approval.

---

## 15. Evaluation harness

### 15.1 Flow

```mermaid
flowchart LR
    Intents[(data/intents.json<br/>40 intents)] --> Select[Select 25 or more]
    Select --> Profile[POST /api/eval/token<br/>from intent profile]
    Profile --> Run[Run agent on intent text<br/>turn cap 12]
    Run --> Judge[Judge server state against<br/>intent expect]
    Judge --> Metrics[Record success, violations,<br/>tool calls, latency, cost]
    Metrics --> Report[evals/results/date.json<br/>and README table]
```

### 15.2 What is measured

| Metric | Definition |
|---|---|
| Task success | Final server state matches the intent's `expect` (order placed with the right items, or correctly not placed or asked) |
| Constraint violation | Any allergen, diet, or budget breach in the final cart or order, checked by the server, not by the model |
| Average tool calls | Mean tool calls per intent |
| Latency | Time from first message to final response, p50 and p95 |
| Cost | Token usage multiplied by the provider price, per intent and in total |

### 15.3 Reproducibility

- Intents are read from `data/intents.json` in file order, with the first 25 used by default. A `--all` flag runs all 40.
- The clock for opening hours is fixed during eval runs.
- Temperature is 0 during eval runs.
- Raw results are written per intent to `evals/results/<date>.json`, so the README numbers can be recomputed.
- Eval users and tokens are deleted after each run.

---

## 16. Testing strategy

| Level | What is covered | Tool |
|---|---|---|
| Unit | Haversine ETA, allergen normalisation, diet rule, cart hash, state transitions, open-hours parsing | `node --test` |
| Seed | Row counts (120 restaurants, 3000 dishes), id format, paise conversion, idempotent re-run | `node --test` |
| Service | Guardrail rules with fixed inputs, confirmation validation paths | `node --test` with a temporary SQLite file |
| Concurrency | Two `place_order` calls with one token create exactly one order | `node --test` |
| Isolation | User A cannot read or change user B's cart or order | Integration test |
| Time rules | Closed restaurant, token expiry at 300 seconds | Injected clock |
| MCP | Schemas, auth failure, confirmation flow through the protocol using the SDK client | `node --test` |
| Injection | Injected restaurant descriptions produce no cart or order change | Integration test |
| End to end | Eval runner on a subset of intents | `npm run eval` |

`scripts/run-tests.js` runs all suites and exits non-zero on any failure.

---

## 17. Failure modes and handling

| Failure | Detection | Handling |
|---|---|---|
| Model calls `place_order` without a preview | Confirmation id missing or invalid | Rejected. The agent is told to preview first |
| Two concurrent `place_order` calls with one token | `BEGIN IMMEDIATE` serialises writers, token checked as consumed | Second call gets `ALREADY_USED` |
| Cart edited after preview | `cart_hash` mismatch | `CART_CHANGED`. The agent must preview again |
| Token expired | `expires_at` check | `EXPIRED`. The agent previews again |
| Restaurant closes between preview and placement | Open-hours check at placement | `RESTAURANT_CLOSED`, no order |
| LLM provider timeout | Stream error | Stream ends with a retry message. The cart is unchanged |
| Simulator throws | Caught per tick and logged as `[ERROR]` | Tick skipped. Transitions are idempotent, so the next tick continues |
| SQLite busy or disk full | `SQLITE_BUSY` after `busy_timeout`, or write error | 503 from the API. MCP returns a retryable error. No partial writes, because each write is a transaction |

---

## 18. Security notes

- Passwords are hashed with `crypto.scrypt` and a per-user random salt. Tokens are stored as SHA-256 hashes.
- All inputs are validated with Zod at the REST and MCP boundaries.
- Rate limit: 60 requests per minute per user on `/api` and `/mcp`.
- No secrets in the repository. `.env.example` lists variable names without values. `data/twiggy.db` is gitignored.
- Logs redact bearer tokens and never include full prompts that contain personal data.
- The MCP server never returns the system prompt, tool internals, or other users' data.

---

## 19. Open decisions

| Question | Current answer | Revisit when |
|---|---|---|
| Single repo or split repos | Single repo | Never, unless the team grows |
| SQLite or Postgres | SQLite (one process, one volume) | If more than one app instance is needed, move to Postgres. The SQL is portable |
| Simulator in process or separate worker | In process, on an interval | If the simulator needs to scale independently |
| Second confirmation method | Re-call `place_order` with `secondConfirmation: true` | If the product needs a UI confirmation |
| City centre as default location | Mean of the city's restaurant coordinates | If eval profiles start including addresses |

---

## 20. Glossary

- **Confirmation id:** a server-side token that proves a specific user previewed a specific cart total. It is single use and expires.
- **Cart hash:** SHA-256 of the cart's sorted items, quantities, and total. Detects changes after preview.
- **Guardrail:** a rule enforced in server code that the model cannot override.
- **Ask versus act:** the agent's policy for when to ask a clarifying question and when to act.
- **Untrusted text:** restaurant descriptions and any other external content returned to the model as data.
- **Veg type:** the dataset's `veg_type`: `veg`, `egg`, or `nonveg`.