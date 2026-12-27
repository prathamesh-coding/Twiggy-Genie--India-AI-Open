const state = {
  authMode: 'login',
  user: null,
  messages: [],
  traces: [],
  traceCollapsed: false,
  sending: false,
  orderStreams: new Map(),
};

const el = (id) => document.getElementById(id);

function setStatus(label, variant = 'muted') {
  const badge = el('status-badge');
  badge.textContent = label;
  badge.className = `badge badge-${variant}`;
}

function escapeText(value) {
  return String(value ?? '');
}

function showAuthError(msg) {
  const box = el('auth-error');
  if (!msg) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.textContent = msg;
  box.classList.remove('hidden');
}

function renderProfile() {
  const summary = el('user-summary');
  if (!state.user) {
    summary.classList.add('hidden');
    el('auth-view').classList.remove('hidden');
    el('workspace-view').classList.add('hidden');
    return;
  }
  const allergens = state.user.allergens?.length ? state.user.allergens.join(', ') : 'none';
  el('profile-text').textContent = `${state.user.city} | ${state.user.diet} | allergens: ${allergens} | budget: INR ${state.user.defaultBudgetRupees}`;
  summary.classList.remove('hidden');
  el('auth-view').classList.add('hidden');
  el('workspace-view').classList.remove('hidden');
}

function renderCart(cart) {
  const container = el('cart-content');
  container.innerHTML = '';
  if (!cart || !cart.items || cart.items.length === 0) {
    container.classList.add('muted');
    container.textContent = 'Cart is empty.';
    return;
  }
  container.classList.remove('muted');

  const restLine = document.createElement('div');
  restLine.className = 'muted';
  restLine.textContent = `Restaurant: ${escapeText(cart.restaurantName || cart.restaurantId)}`;
  container.appendChild(restLine);

  for (const item of cart.items) {
    const row = document.createElement('div');
    row.className = 'cart-item';
    const left = document.createElement('span');
    left.textContent = `${item.quantity}x ${item.name}`;
    const right = document.createElement('span');
    right.style.fontFamily = 'var(--font-mono)';
    right.textContent = `INR ${item.lineTotalRupees.toFixed(0)}`;
    row.append(left, right);
    container.appendChild(row);
  }

  const total = document.createElement('div');
  total.className = 'cart-total';
  const totalLabel = document.createElement('span');
  totalLabel.textContent = cart.estimatedEtaMinutes ? `Subtotal (ETA ${cart.estimatedEtaMinutes}m)` : 'Subtotal';
  const totalValue = document.createElement('span');
  totalValue.textContent = `INR ${cart.subtotalRupees.toFixed(0)}`;
  total.append(totalLabel, totalValue);
  container.appendChild(total);
}

function renderTraces() {
  const list = el('trace-list');
  el('trace-count').textContent = String(state.traces.length);
  el('trace-arrow').textContent = state.traceCollapsed ? '[+]' : '[-]';
  list.classList.toggle('hidden', state.traceCollapsed);
  list.innerHTML = '';

  if (state.traces.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No tool calls yet.';
    list.appendChild(empty);
    return;
  }

  for (const t of state.traces) {
    const item = document.createElement('div');
    item.className = 'trace-item';
    const top = document.createElement('div');
    top.className = 'trace-top';
    const name = document.createElement('strong');
    name.textContent = t.name;
    const status = document.createElement('span');
    if (t.status === 'running') {
      status.className = 'badge badge-run';
      status.textContent = '[RUN]';
    } else if (t.status === 'ok') {
      status.className = 'badge badge-ok';
      status.textContent = `[OK] ${t.durationMs}ms`;
    } else if (t.status === 'skipped') {
      status.className = 'badge badge-error';
      status.textContent = `[CAP] ${t.durationMs}ms`;
    } else {
      status.className = 'badge badge-error';
      status.textContent = `[ERROR] ${t.durationMs}ms`;
    }
    top.append(name, status);
    const args = document.createElement('div');
    args.className = 'trace-args';
    args.textContent = t.error ? `${t.argsSummary} | ${t.error}` : t.argsSummary;
    item.append(top, args);
    list.appendChild(item);
  }
}

function createAssistantTurnView() {
  const box = el('chat-messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg msg-assistant';

  const label = document.createElement('div');
  label.className = 'msg-role';
  label.textContent = 'ASSISTANT';

  const statusWrap = document.createElement('div');
  statusWrap.className = 'msg-status';
  const statusRow = document.createElement('div');
  statusRow.className = 'msg-status-row';
  const statusTag = document.createElement('span');
  statusTag.className = 'msg-status-tag';
  statusTag.textContent = '[WORK]';
  const statusText = document.createElement('span');
  statusText.textContent = 'Thinking...';
  statusRow.append(statusTag, statusText);

  const track = document.createElement('div');
  track.className = 'progress-track';
  const fill = document.createElement('div');
  fill.className = 'progress-fill';
  track.appendChild(fill);
  statusWrap.append(statusRow, track);

  const body = document.createElement('div');
  body.className = 'hidden';

  wrap.append(label, statusWrap, body);
  box.appendChild(wrap);
  box.scrollTop = box.scrollHeight;

  let progressPct = 15;
  let countdownTimer = null;

  function clearCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  return {
    wrap,
    body,
    setStatus(phase, message, waitMs = 0) {
      clearCountdown();
      statusWrap.classList.remove('hidden');
      if (phase === 'rate_limit') {
        statusTag.textContent = '[WAIT]';
        statusTag.className = 'msg-status-tag wait';
        fill.className = 'progress-fill wait';
        let remainingSec = Math.max(1, Math.ceil(waitMs / 1000));
        statusText.textContent = message || `Pacing request (~${remainingSec}s)...`;
        countdownTimer = setInterval(() => {
          remainingSec -= 1;
          if (remainingSec <= 0) {
            clearCountdown();
            statusText.textContent = 'Resuming request...';
          } else {
            statusText.textContent = `Pacing request (~${remainingSec}s)...`;
          }
        }, 1000);
      } else if (phase === 'tool') {
        progressPct = Math.min(88, progressPct + 18);
        statusTag.textContent = '[TOOL]';
        statusTag.className = 'msg-status-tag';
        fill.className = 'progress-fill';
        fill.style.width = `${progressPct}%`;
        statusText.textContent = message || 'Calling tool...';
      } else if (phase === 'streaming') {
        this.hideStatus();
      } else {
        progressPct = Math.max(progressPct, 25);
        statusTag.textContent = '[WORK]';
        statusTag.className = 'msg-status-tag';
        fill.className = 'progress-fill';
        fill.style.width = `${progressPct}%`;
        statusText.textContent = message || 'Working on your order...';
      }
      box.scrollTop = box.scrollHeight;
    },
    hideStatus() {
      clearCountdown();
      statusWrap.classList.add('hidden');
      body.classList.remove('hidden');
    },
    setError(msg) {
      clearCountdown();
      statusWrap.classList.add('hidden');
      body.classList.remove('hidden');
      body.textContent = msg;
      wrap.classList.add('msg-error');
      box.scrollTop = box.scrollHeight;
    },
  };
}

function upsertTrace(trace) {
  if (trace.id) {
    const idx = state.traces.findIndex((t) => t.id === trace.id);
    if (idx !== -1) {
      state.traces[idx] = trace;
      renderTraces();
      return;
    }
  }
  state.traces.push(trace);
  renderTraces();
}

function closeOrderStreams() {
  for (const es of state.orderStreams.values()) {
    es.close();
  }
  state.orderStreams.clear();
}

function renderOrderCard(order) {
  let card = document.querySelector(`[data-order-id="${order.orderId}"]`);
  const list = el('orders-list');
  if (list.classList.contains('muted')) {
    list.classList.remove('muted');
    list.innerHTML = '';
  }
  if (!card) {
    card = document.createElement('div');
    card.className = 'order-card';
    card.setAttribute('data-order-id', order.orderId);
    list.prepend(card);
  }
  card.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'order-head';
  const rest = document.createElement('span');
  rest.textContent = order.restaurantName;
  const st = document.createElement('span');
  const isTerminalErr = order.status === 'CANCELLED';
  const isDone = order.status === 'DELIVERED';
  st.className = `badge ${isDone ? 'badge-ok' : isTerminalErr ? 'badge-error' : 'badge-active'}`;
  st.textContent = order.status;
  head.append(rest, st);

  const meta = document.createElement('div');
  meta.className = 'order-meta';
  meta.textContent = `INR ${order.totalRupees.toFixed(0)} | ETA ${order.etaMinutes}m | ${order.orderId.slice(0, 12)}`;

  card.append(head, meta);

  if (order.status === 'PLACED' || order.status === 'ACCEPTED') {
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn btn-sm btn-danger';
    cancelBtn.style.marginTop = '4px';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', async () => {
      const res = await fetch(`/api/orders/${encodeURIComponent(order.orderId)}/cancel`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (res.ok) {
        await syncOrders();
      }
    });
    card.appendChild(cancelBtn);
  }
}

function subscribeOrder(order) {
  renderOrderCard(order);
  if (order.status === 'DELIVERED' || order.status === 'CANCELLED') return;
  if (state.orderStreams.has(order.orderId)) return;

  const es = new EventSource(`/api/orders/${encodeURIComponent(order.orderId)}/events`);
  state.orderStreams.set(order.orderId, es);
  es.addEventListener('order', (evt) => {
    try {
      const updated = JSON.parse(evt.data);
      renderOrderCard(updated);
    } catch {
      // ignore parse error
    }
  });
  es.addEventListener('done', () => {
    es.close();
    state.orderStreams.delete(order.orderId);
  });
  es.onerror = () => {
    es.close();
    state.orderStreams.delete(order.orderId);
  };
}

async function syncCart() {
  const res = await fetch('/api/cart', { credentials: 'same-origin' });
  if (res.ok) {
    renderCart(await res.json());
  }
}

async function syncOrders() {
  const res = await fetch('/api/orders?limit=10', { credentials: 'same-origin' });
  if (!res.ok) return;
  const data = await res.json();
  const list = el('orders-list');
  if (!data.orders || data.orders.length === 0) {
    list.classList.add('muted');
    list.textContent = 'No orders yet.';
    return;
  }
  list.classList.remove('muted');
  list.innerHTML = '';
  for (const order of [...data.orders].reverse()) {
    subscribeOrder(order);
  }
}

async function bootstrap() {
  const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
  if (res.ok) {
    const data = await res.json();
    state.user = data.user;
    setStatus('[ONLINE]', 'ok');
    renderProfile();
    renderTraces();
    await Promise.all([syncCart(), syncOrders()]);
  } else {
    state.user = null;
    setStatus('[IDLE]', 'muted');
    renderProfile();
  }
}

el('tab-login').addEventListener('click', () => {
  state.authMode = 'login';
  el('tab-login').classList.add('active');
  el('tab-signup').classList.remove('active');
  el('signup-fields').classList.add('hidden');
  el('auth-submit').textContent = 'Log in';
  showAuthError('');
});

el('tab-signup').addEventListener('click', () => {
  state.authMode = 'signup';
  el('tab-signup').classList.add('active');
  el('tab-login').classList.remove('active');
  el('signup-fields').classList.remove('hidden');
  el('auth-submit').textContent = 'Create account';
  showAuthError('');
});

el('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showAuthError('');
  const email = el('auth-email').value.trim();
  const password = el('auth-password').value;

  const isSignup = state.authMode === 'signup';
  const body = isSignup
    ? {
        email,
        password,
        city: el('auth-city').value,
        diet: el('auth-diet').value,
        allergens: el('auth-allergens')
          .value.split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        budget: Number(el('auth-budget').value || 500),
        addressText: el('auth-address').value.trim(),
      }
    : { email, password };

  const res = await fetch(isSignup ? '/api/auth/signup' : '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showAuthError(data?.error?.message || 'Authentication failed.');
    return;
  }
  state.user = data.user;
  setStatus('[ONLINE]', 'ok');
  renderProfile();
  renderTraces();
  await Promise.all([syncCart(), syncOrders()]);
});

el('logout-btn').addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  closeOrderStreams();
  state.user = null;
  state.messages = [];
  state.traces = [];
  el('chat-messages').innerHTML = '';
  setStatus('[IDLE]', 'muted');
  renderProfile();
});

el('trace-toggle').addEventListener('click', () => {
  state.traceCollapsed = !state.traceCollapsed;
  renderTraces();
});

el('new-chat-btn').addEventListener('click', () => {
  state.messages = [];
  state.traces = [];
  el('chat-messages').innerHTML = '';
  renderTraces();
});

el('clear-cart-btn').addEventListener('click', async () => {
  const res = await fetch('/api/cart', { method: 'DELETE', credentials: 'same-origin' });
  if (res.ok) {
    renderCart(await res.json());
  }
});

el('refresh-orders-btn').addEventListener('click', syncOrders);

el('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (state.sending) return;
  const input = el('chat-input');
  const text = input.value.trim();
  if (!text) return;

  input.value = '';
  state.sending = true;
  el('chat-send').disabled = true;
  setStatus('[ACTIVE]', 'active');

  state.messages.push({ role: 'user', content: text });
  const box = el('chat-messages');
  const userWrap = document.createElement('div');
  userWrap.className = 'msg msg-user';
  const userLabel = document.createElement('div');
  userLabel.className = 'msg-role';
  userLabel.textContent = 'USER';
  const userBody = document.createElement('div');
  userBody.textContent = text;
  userWrap.append(userLabel, userBody);
  box.appendChild(userWrap);
  box.scrollTop = box.scrollHeight;

  const turnView = createAssistantTurnView();
  const assistantBody = turnView.body;

  let assistantText = '';
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ messages: state.messages.slice(-12) }),
    });

    if (!res.ok || !res.body) {
      const errData = await res.json().catch(() => ({}));
      const errMsg = errData?.error?.message || `Request failed (${res.status})`;
      turnView.setError(`[ERROR] ${errMsg}`);
      setStatus('[ERROR]', 'error');
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let evt;
        try {
          evt = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (evt.type === 'status') {
          if (evt.phase === 'rate_limit') {
            setStatus('[WAIT]', 'active');
          } else if (evt.phase === 'tool' || evt.phase === 'thinking') {
            setStatus('[ACTIVE]', 'active');
          }
          turnView.setStatus(evt.phase, evt.message, evt.waitMs || 0);
        } else if (evt.type === 'text') {
          turnView.hideStatus();
          assistantText += evt.delta;
          assistantBody.textContent = assistantText;
          el('chat-messages').scrollTop = el('chat-messages').scrollHeight;
        } else if (evt.type === 'tool' && evt.trace) {
          upsertTrace(evt.trace);
          if (evt.trace.name === 'place_order' && evt.trace.status === 'ok') {
            syncOrders();
          }
        } else if (evt.type === 'cart') {
          renderCart(evt.cart);
        } else if (evt.type === 'error') {
          const errMsg = evt.error?.message || 'Agent error';
          turnView.setError(
            assistantText ? `${assistantText}\n\n[ERROR] ${errMsg}` : `[ERROR] ${errMsg}`
          );
          setStatus('[ERROR]', 'error');
        } else if (evt.type === 'done') {
          turnView.hideStatus();
          setStatus('[ONLINE]', 'ok');
        }
      }
    }

    if (assistantText) {
      state.messages.push({ role: 'assistant', content: assistantText });
    }
  } catch (err) {
    turnView.setError(`[ERROR] ${err.message}`);
    setStatus('[ERROR]', 'error');
  } finally {
    state.sending = false;
    el('chat-send').disabled = false;
    input.focus();
  }
});

bootstrap();
