// Short polling works through basic HTTPS tunnels that do not support SSE.
function createSignalFeed(id, key, onEvent, onStatus = () => {}) {
  const instance = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
  const params = new URLSearchParams({ id, key, instance });
  let closed = false, timer;
  async function poll() {
    if (closed) return;
    try {
      const response = await fetch('/api/poll?' + params, { cache: 'no-store' });
      if (!response.ok) throw new Error('Connection failed');
      const { events } = await response.json();
      if (closed) return;
      onStatus(true);
      for (const item of events) await onEvent(item.event, item.data);
    } catch { if (!closed) onStatus(false); }
    if (!closed) timer = setTimeout(poll, 750);
  }
  function close() {
    if (closed) return; closed = true; clearTimeout(timer);
    const data = new Blob([JSON.stringify({ id, key, instance })], { type: 'application/json' });
    navigator.sendBeacon('/api/leave', data);
  }
  poll(); return { close };
}
