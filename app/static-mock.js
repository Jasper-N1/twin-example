/* Static mock for the twin.com.ai copy of the app. Loaded before the app bundle.
   It answers every call to the N1 backend (HTTP and the WebSocket) from the recorded
   fixtures in /app/mock, so the real app runs with no server, no login and no network. */
(() => {
  "use strict";
  // Where the app is served: /app on twin.com.ai, or under a folder (/digitaltwin-care/app) on another host.
  const BASE = new URL(document.currentScript.src, location.href).pathname.replace(/\/static-mock\.js$/, "");
  const SITE = BASE.replace(/\/app$/, "");
  // crypto.randomUUID exists only on https pages; this keeps a plain-http preview working.
  if (window.crypto && !crypto.randomUUID) crypto.randomUUID = () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
  const HOSTS = /^(api|auth|billing|oauth)\.n1\.care$|^api-staging\.n1\.care$/;
  // Whose twin: ?who=jy on the app link picks Jean-Yves (mock-jy); the choice holds while the visitor browses.
  const PEOPLE = {jasper: "mock", jy: "mock-jy"};
  let who = new URLSearchParams(location.search).get("who");
  try { if (who in PEOPLE) sessionStorage.setItem("twin.who", who); else who = sessionStorage.getItem("twin.who"); } catch { /* no storage */ }
  // A copy with one person's twin only (its page sets twin.only): that twin always, and no switcher.
  let only = null; try { only = sessionStorage.getItem("twin.only"); } catch { /* no storage */ }
  if (only in PEOPLE) who = only; else only = null;
  const MOCK = `${BASE}/${PEOPLE[who] || PEOPLE.jasper}`;
  // The example notifies nobody: the app's notification service worker is not wanted. In a locked copy it would also
  // take the app's pages from the service worker that decrypts their data (see tools/app/lock_site.py).
  try { if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.reject(new Error("The example sends no notifications.")); } catch { /* leave it */ }
  const INDEX = JSON.parse(syncGet("index"));
  const USER = JSON.parse(syncGet(INDEX.exact[Object.keys(INDEX.exact).find(k => /^http GET api\.n1\.care\/users\/[0-9a-f-]{36}\?$/.test(k))].f));
  const cache = new Map();
  // The app's own first-visit tour is not wanted here: the Examples page has its own.
  for (const id of new Set([USER.id, USER.n1_user_id].filter(Boolean))) try { localStorage.setItem(`n1.tourSeen.${id}`, "true"); } catch { /* no storage */ }
  // The example sends no notifications, so it does not ask to turn them on.
  try { localStorage.setItem("n1.notificationPromptDismissed", "true"); } catch { /* no storage */ }
  // The Examples tour plays a first upload. While sessionStorage "twin.demo" is set, the records list holds
  // only the records the tour has started, at the progress it set; window.__twinDemo sends the live updates.
  let demo = null;
  try { if (sessionStorage.getItem("twin.demo") === "1") demo = {}; } catch { /* no storage: no demo */ }
  const realFetch = window.fetch.bind(window);

  // A synchronous read. A locked copy's page puts these texts in sessionStorage ("twin.plain:<path>") after it unlocks,
  // because a service worker does not see synchronous requests.
  function syncGet(name) {
    const path = name === "index" ? `${MOCK}/index.json` : `${MOCK}/r/${name}.json`;
    try { const text = sessionStorage.getItem(`twin.plain:${path}`); if (text !== null) return text; } catch { /* no storage */ }
    const x = new XMLHttpRequest(); x.open("GET", path, false); x.send(); return x.responseText;
  }
  async function body(name) {
    if (!cache.has(name)) cache.set(name, realFetch(`${MOCK}/r/${name}.json`).then(r => r.text()));
    // File links are stored as /app/files/...; the app only opens full URLs on a trusted origin.
    return JSON.parse((await cache.get(name)).replaceAll('"/app/files/', `"${location.origin}${BASE}/files/`));
  }
  // Rows start..end of a merged list: one file, or chunks of `per` rows (tools/app/chunk_fixtures.py) of which only the needed ones load.
  async function listRows(entry, start = 0, end = Infinity) {
    if (!entry.chunks) { const b = await body(entry.f); return {meta: b.meta, data: b.data.slice(start, end), n: b.data.length}; }
    const first = Math.floor(start / entry.per), last = Math.min(entry.chunks.length - 1, Math.floor((Math.min(end, entry.n) - 1) / entry.per));
    const rows = last < first ? [] : (await Promise.all(entry.chunks.slice(first, last + 1).map(body))).flat();
    return {meta: entry.meta, data: rows.slice(start - first * entry.per, end - first * entry.per), n: entry.n};
  }
  const qs = query => new URLSearchParams(Object.entries(query || {}).map(([k, v]) => [k, String(v)]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)).toString();
  const PAGE_KEYS = new Set(["page", "page_size", "limit", "offset", "cursor"]);

  // Answer one request: the exact recording, else a slice of the merged list, else the closest recording of the path.
  async function answer(kind, method, path, query) {
    const exact = INDEX.exact[`${kind} ${method} ${path}?${qs(query)}`];
    if (exact) return {status: exact.s, data: await body(exact.f)};
    if (method !== "GET") return {status: 200, data: {}};
    // Readings typed in by hand: a recording without its own answer has none.
    if (query?.manual_only === "true") return {status: 200, data: {data: [], page: 1, page_size: Number(query.page_size || 1000), total_count: 0, total_pages: 0}};
    const picked = await byFilter(kind, method, path, query);
    if (picked) return picked;
    // A kind the capture never saw (a lifestyle kind with no events, say) has none: not the rows of another kind.
    if (query?.kind) {
      const prefix = `${kind} ${method} ${path}?`;
      const keys = [...Object.keys(INDEX.paged), ...Object.keys(INDEX.exact)].filter(k => k.startsWith(prefix));
      if (keys.length && !keys.some(k => new URLSearchParams(k.slice(prefix.length)).get("kind") === String(query.kind)))
        return {status: 200, data: {data: [], page: 1, page_size: Number(query.page_size || 50), total_count: 0, total_pages: 0}};
    }
    const filter = Object.fromEntries(Object.entries(query || {}).filter(([k]) => !PAGE_KEYS.has(k)));
    let paged = INDEX.paged[`${kind} ${method} ${path}?${qs(filter)}`];
    if (!paged) {
      const prefix = `${kind} ${method} ${path}?`;
      const keys = Object.keys(INDEX.paged).filter(k => k.startsWith(prefix));
      const score = k => { const p = new URLSearchParams(k.slice(prefix.length)); return [...p].filter(([a, b]) => String(filter[a]) === b).length - [...p].filter(([a]) => !(a in filter)).length; };
      keys.sort((a, b) => score(b) - score(a) || (INDEX.paged[b].complete - INDEX.paged[a].complete));
      if (keys.length) paged = INDEX.paged[keys[0]];
    }
    if (paged) {
      const size = Number(query?.page_size || query?.limit || paged.meta?.page_size || 50), page = Number(query?.page || 1);
      const {meta, data, n} = await listRows(paged, (page - 1) * size, page * size);
      return {status: 200, data: {...meta, data, page, page_size: size, total_count: n, total_pages: Math.max(1, Math.ceil(n / size))}};
    }
    const prefix = `${kind} ${method} ${path}?`;
    const near = Object.keys(INDEX.exact).find(k => k.startsWith(prefix));
    if (near) return {status: INDEX.exact[near].s, data: await body(INDEX.exact[near].f)};
    console.warn("[static-mock] no recording:", kind, method, path, query || "");
    return {status: 404, data: {detail: "Not available in this example"}};
  }

  // A filtered request with no recording of its own (a chart on a slide, say): every recorded row of the path,
  // kept when it matches the ids, entry ids, kind and dates asked for, as one page.
  const FILTERS = ["biomarker_ids", "ids", "entry_ids", "start_from", "start_to", "test_date_from", "test_date_to", "search", "canonical_name"];
  async function byFilter(kind, method, path, query) {
    if (!FILTERS.some(f => query?.[f])) return null;
    const prefix = `${kind} ${method} ${path}?`;
    // The merged lists hold every recorded page, so the pages themselves are read only when no list is merged.
    // All are read at once: on the web each one is a download.
    // A complete list filtered by nothing but its order holds every row: read only that one.
    const ORDER = new Set(["user_id", "sort_by", "sort_order", "is_descending"]);
    const pagedKeys = Object.keys(INDEX.paged).filter(k => k.startsWith(prefix));
    const whole = pagedKeys.filter(k => INDEX.paged[k].complete !== false && [...new URLSearchParams(k.slice(prefix.length)).keys()].every(a => ORDER.has(a)));
    let lists = await Promise.all((whole.length ? whole.slice(0, 1) : pagedKeys).map(k => listRows(INDEX.paged[k])));
    if (!lists.length) lists = await Promise.all(Object.keys(INDEX.exact).filter(k => k.startsWith(prefix)).map(k => body(INDEX.exact[k].f)));
    if (!lists.length) return null;
    const rows = new Map();
    let meta = {};
    for (const b of lists) {
      const list = Array.isArray(b?.data) ? b.data : null;
      if (!list) continue;
      meta = b.meta || meta;
      for (const row of list) if (row && row.id) rows.set(row.id, row);
    }
    const list = name => String(query[name] || "").split(",").filter(Boolean);
    const readings = path === "/biomarker-readings/paginated";
    const [bio, ids, entries] = [list("biomarker_ids"), list("ids"), list("entry_ids")];
    const inDays = (v, from, to) => !v || ((!from || v >= from) && (!to || v.slice(0, 10) <= to.slice(0, 10)));
    let data = [...rows.values()].filter(r =>
      (!bio.length || bio.includes(readings ? r.biomarker_id : r.id)) &&
      (!ids.length || ids.includes(r.id)) &&
      (!entries.length || (r.entry_ids || []).some(e => entries.includes(e))) &&
      (!query.kind || !r.kind || r.kind === query.kind) &&
      inDays(r.test_date, query.test_date_from, query.test_date_to) &&
      inDays(r.start_at, query.start_from, query.start_to) &&
      (!query.canonical_name || String(r.canonical_name || "").toLowerCase().includes(String(query.canonical_name).toLowerCase())) &&
      (!query.search || [r.canonical_name, r.name, r.title, r.file_name].some(v => String(v || "").toLowerCase().includes(String(query.search).toLowerCase()))));
    const by = readings ? "test_date" : "start_at";
    if (data.some(r => r[by])) data.sort((a, b) => (a[by] < b[by] ? -1 : 1) * (query.is_descending === "true" ? -1 : 1));
    return {status: 200, data: {...meta, data, page: 1, page_size: Math.max(1, data.length), total_count: data.length, total_pages: 1}};
  }

  function demoView(path, r) {
    if (!demo || r.status >= 400 || !r.data) return r;
    const view = rec => { const s = demo[rec.id]; if (!s) return rec; const done = s.progress >= 100;
      return {...rec, created_at: s.at, updated_at: done ? s.at : new Date().toISOString(), ...(done ? {} : {status: "PROCESSING", progress: s.progress, progress_stage: s.stage, meta: null, message: null})}; };
    if (path === "/records/paginated" && Array.isArray(r.data.data)) { const rows = r.data.data.filter(x => demo[x.id]).map(view); return {...r, data: {...r.data, data: rows, total_count: rows.length, total_pages: 1}}; }
    if (path === "/records/status" && demo[r.data.id]) return {...r, data: view(r.data)};
    return r;
  }

  // Sign-in: one long session for the recorded user.
  const P = USER.profile || {};
  const SESSION = {access_token: "static-example", token_type: "Bearer", expires_in: 31536000, scope: "openid",
    user: {id: USER.id, email: USER.email, role: USER.role || "patient", n1_user_id: USER.n1_user_id || USER.id, first_name: P.first_name ?? USER.first_name, last_name: P.last_name ?? USER.last_name,
      country: USER.country ?? null, onboarding_completed: true, email_verified: true, invited: false, user_type: null}};
  const WHOAMI = {id: "static", active: true, identity: {id: USER.id, traits: {email: USER.email, name: {first: P.first_name, last: P.last_name}}, verifiable_addresses: [{value: USER.email, verified: true}]}};
  async function http(method, url, payload) {
    const u = new URL(url, location.href);
    if (/\/oauth\/session-token$/.test(u.pathname)) return {status: 200, data: SESSION};
    if (/\/sessions\/whoami$/.test(u.pathname)) return {status: 200, data: WHOAMI};
    if (/\/kyc\/status$/.test(u.pathname)) return {status: 200, data: {status: "verified"}};
    if (/\/user-updates\/pending$/.test(u.pathname)) return {status: 200, data: ""};
    return answer("http", method, u.host + u.pathname, Object.fromEntries(u.searchParams));
  }
  const isBackend = url => { try { const u = new URL(url, location.href); return HOSTS.test(u.hostname) || (u.origin === location.origin && /^\/v1\/(traces|logs|metrics)/.test(u.pathname)); } catch { return false; } };
  // Public files the app asks for at the site root live under /app.
  const PUBLIC = /^\/(chat-orb|fonts|models|samples|pdfjs|data|reports|genui)\/|^\/(pdf-viewer\.html|notification-sw\.js)$/;
  const rebase = url => { try { const u = new URL(url, location.href); if (u.origin === location.origin && PUBLIC.test(u.pathname)) return BASE + u.pathname + u.search; } catch {} return url; };
  const json = data => typeof data === "string" ? data : JSON.stringify(data);

  // Chat: the example has no chat service. A new conversation gets an id, and a message gets a written answer,
  // streamed as the chat service streams it (assistant-stream chunks over server-sent events). The Examples tour
  // sets its answer in window.__twinChatAnswer; any other question gets a note that this example cannot answer it.
  const CHATS = new Map();
  let chats = 0;
  const NO_ANSWER = `This example is a recording of ${P.first_name ?? USER.first_name ?? "a real person"}'s twin, so it cannot answer new questions. [Build your own twin](https://app.twin.com.ai) to ask about your own records.`;
  function chat(method, u, body) {
    const path = u.pathname.replace(/\/+$/, "");
    if (method === "POST" && path.endsWith("/chat/conversations")) return {status: 200, data: {conversation_id: `example-chat-${++chats}`}};
    if (method === "POST" && /\/chat\/conversations\/[^/]+\/title$/.test(path)) return {status: 200, data: {title: window.__twinChatTitle || "Example question"}};
    if (method === "POST" && /\/chat\/conversations\/[^/]+\/next-question$/.test(path)) return {status: 200, data: {prompt: null}};
    const id = (path.match(/\/chat\/conversations\/([^/]+)$/) || [])[1];
    if (method === "GET" && id && CHATS.has(id)) return {status: 200, data: {messages: CHATS.get(id), answering: false, answering_message_id: null}};
    if (method === "POST" && path.endsWith("/chat/messages")) {
      let sent = {}; try { sent = JSON.parse(body || "{}"); } catch { /* no body */ }
      const question = String(sent.message ?? sent.content ?? "");
      const text = window.__twinChatAnswer && question === window.__twinChatQuestion ? window.__twinChatAnswer : NO_ANSWER;
      const conv = sent.conversation_id || `example-chat-${++chats}`;
      CHATS.set(conv, [{role: "user", content: question}, {role: "assistant", content: [{type: "text", text}]}]);
      const pieces = text.match(/\S+\s*/g) || [text], enc = new TextEncoder();
      const line = chunk => enc.encode(`data: ${JSON.stringify(chunk)}\n\n`);
      const stream = new ReadableStream({async start(c) {
        c.enqueue(line({type: "part-start", path: [], part: {type: "text"}}));
        for (let k = 0; k < pieces.length; k += 3) { await new Promise(r => setTimeout(r, 45)); c.enqueue(line({type: "text-delta", path: [0], textDelta: pieces.slice(k, k + 3).join("")})); }
        c.enqueue(line({type: "message-finish", finishReason: "stop", usage: {inputTokens: 0, outputTokens: 0}}));
        c.close();
      }});
      return {stream};
    }
    return null;
  }

  // An open deck takes the whole chat page in the example (tools/app/build.sh hides the chat beside it), which also
  // hides the button that closes it. "New chat" in the sidebar closes the deck, so it opens a chat.
  document.addEventListener("click", e => {
    if (!e.target.closest?.('[data-tour="new-chat"]')) return;
    setTimeout(() => document.querySelector('[data-testid=chat-page] button[aria-label="Hide side panel"]')?.click(), 150);
  }, true);

  // Opening a deck goes through the chat page: it shows the empty chat, then the deck's empty frames. A cover in
  // the page's colour hides that, and fades once the deck has drawn its first slide.
  document.addEventListener("click", e => {
    if (!e.target.closest?.('[data-testid^="card-library-recent-"], [data-testid^="library-deck-"]')) return;
    const main = document.querySelector("main"); if (!main) return;
    const r = main.getBoundingClientRect(), cover = document.createElement("div");
    Object.assign(cover.style, {position: "fixed", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px",
      background: [main, document.body].map(el => getComputedStyle(el).backgroundColor).find(c => c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) || "#fff", zIndex: 2147482999, transition: "opacity .25s ease", pointerEvents: "none"});
    document.body.append(cover);
    const drawn = () => [...document.querySelectorAll('[data-testid=chat-page] section[aria-label="Slides"] *')].some(el => el.shadowRoot?.querySelector("section h1, section h2, section p"));
    const start = Date.now(), done = () => { cover.style.opacity = "0"; setTimeout(() => cover.remove(), 300); };
    (function wait() { if (drawn() || Date.now() - start > 4000) setTimeout(done, 150); else requestAnimationFrame(wait); })();
  }, true);

  window.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (!isBackend(url)) return realFetch(typeof input === "string" || input instanceof URL ? rebase(String(input)) : input, init);
    const u = new URL(url, location.href);
    if (/\/chat\//.test(u.pathname)) {
      const c = chat(method, u, init.body);
      if (c?.stream) return new Response(c.stream, {status: 200, headers: {"content-type": "text/event-stream"}});
      if (c) return new Response(json(c.data), {status: c.status, headers: {"content-type": "application/json"}});
    }
    const r = await http(method, url, init.body);
    return new Response(json(r.data), {status: r.status, headers: {"content-type": "application/json"}});
  };

  const XHR = window.XMLHttpRequest;
  window.XMLHttpRequest = class extends XHR {
    open(method, url, ...rest) { this._m = String(method).toUpperCase(); this._u = String(url); this._mock = isBackend(this._u); return super.open(method, this._mock ? `${MOCK}/index.json` : rebase(this._u), ...rest); }
    setRequestHeader(...a) { if (!this._mock) super.setRequestHeader(...a); }
    send(data) {
      if (!this._mock) return super.send(data);
      http(this._m, this._u, data).then(r => {
        const text = json(r.data);
        const set = (k, v) => Object.defineProperty(this, k, {configurable: true, get: () => v});
        set("readyState", 4); set("status", r.status); set("statusText", r.status < 400 ? "OK" : "Error"); set("responseURL", this._u);
        set("responseText", text); set("response", this.responseType === "json" ? r.data : text);
        this.getAllResponseHeaders = () => "content-type: application/json\r\n"; this.getResponseHeader = k => /content-type/i.test(k) ? "application/json" : null;
        this.dispatchEvent(new Event("readystatechange")); this.onreadystatechange?.(new Event("readystatechange"));
        for (const t of ["load", "loadend"]) { this.dispatchEvent(new ProgressEvent(t)); this["on" + t]?.(new ProgressEvent(t)); }
      });
    }
  };

  // The data WebSocket: auth, ping and request/response, answered from the recordings.
  const RealWS = window.WebSocket, SOCKETS = new Set();
  class StaticSocket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) {
      super(); SOCKETS.add(this); this.url = String(url); this.readyState = 0; this.protocol = ""; this.extensions = ""; this.binaryType = "blob"; this.bufferedAmount = 0;
      setTimeout(() => { this.readyState = 1; this._emit("open"); }, 0);
    }
    _emit(type, data) { const e = type === "message" ? new MessageEvent("message", {data: JSON.stringify(data)}) : new Event(type); this.dispatchEvent(e); this["on" + type]?.(e); }
    send(raw) {
      const m = JSON.parse(raw), now = new Date().toISOString();
      if (m.type === "auth") return setTimeout(() => this._emit("message", {type: "auth_response", status: 200, timestamp: now}), 0);
      if (m.type === "ping") return setTimeout(() => this._emit("message", {type: "pong", timestamp: now}), 0);
      if (!m.id || !m.path) return;
      answer("ws", (m.method || "GET").toUpperCase(), m.path, m.query).then(r => demoView(m.path, r)).then(r => this._emit("message", {id: m.id, status: r.status, data: r.data, error: r.status < 400 ? null : r.data?.detail}));
    }
    close() { this.readyState = 3; setTimeout(() => this._emit("close"), 0); }
  }
  if (demo) {
    const push = (event, data) => { for (const s of SOCKETS) if (s.readyState === 1) s._emit("message", {type: "notification", event, data, timestamp: new Date().toISOString()}); };
    let rows;
    window.__twinDemo = {
      // The recorded records, newest first: what the tour uploads.
      async records() {
        if (!rows) { // the longest recording of the list holds them all
          const lists = await Promise.all(Object.keys(INDEX.paged).filter(k => k.startsWith("ws GET /records/paginated?")).map(async k => (await listRows(INDEX.paged[k])).data));
          rows = lists.reduce((a, b) => b.length > a.length ? b : a, []).slice().sort((a, b) => a.created_at < b.created_at ? 1 : -1);
        }
        return rows.map(r => r.id);
      },
      // The first n records that have their document in the example, for the tour to put in the Upload dialog.
      async files(n = 5) {
        await this.records();
        return rows.filter(r => typeof r.url === "string" && r.url.includes("/app/files/") && !r.url.includes("/missing"))
          .slice(0, n).map(r => ({name: r.original_file_name || r.file_name, url: r.url}));
      },
      // One live update, as the server sends it while a record is read.
      progress(id, progress, stage = "PARSING") {
        const row = rows?.find(r => r.id === id); if (!row) return;
        const s = demo[id] ||= {at: new Date().toISOString()}, done = progress >= 100;
        if (s.progress >= 100) return;
        Object.assign(s, {progress, stage});
        push("record.progress", {user_id: row.user_id, record_id: id, progress, progress_stage: done ? "STORING" : stage, status: done ? "completed" : "processing", file_name: row.file_name,
          estimated_remaining_seconds: done ? null : Math.max(30, Math.round((100 - progress) * 1.2))});
        if (done) push("record.processed", {user_id: row.user_id, record_id: id, status: "COMPLETED"});
      },
    };
  }
  // Whose twin, top left: the doctor's patient switcher, for the two example people. A choice opens that twin.
  const WHO = [{id: "jasper", name: "Jasper", focus: "Weight loss and fitness"}, {id: "jy", name: "Jean-Yves", focus: "Longevity"}];
  const current = WHO.find(p => MOCK.endsWith(PEOPLE[p.id])) || WHO[0];
  const CHEVRON = '<svg class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const TICK = '<svg class="h-4 w-4 shrink-0 text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  function choose(id) {
    if (id === current.id) return;
    try { sessionStorage.setItem("twin.who", id); } catch { /* no storage */ }
    if (window.top !== window) window.top.location.href = `${SITE}/examples.html?who=${id}`;
    else location.href = `${BASE}/library/records?who=${id}`;
  }
  function mountSwitcher() {
    const slot = document.querySelector("header > div:first-child");
    if (!slot || slot.querySelector("#twin-who")) return;
    const wrap = document.createElement("div"); wrap.id = "twin-who"; wrap.className = "relative min-w-0 -ml-2";
    wrap.innerHTML = `<button type="button" class="inline-flex h-10 min-w-0 items-center gap-2.5 rounded-lg px-2 text-left transition-colors select-none hover:bg-[var(--n1-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
        aria-haspopup="menu" aria-expanded="false" aria-label="Current twin: ${current.name}. Click to change twin" data-testid="dropdown-twin-selector">
        <span class="truncate text-[14px] font-semibold text-foreground">${current.name}</span>${CHEVRON}</button>
      <div role="menu" hidden style="position:fixed;z-index:1000" class="w-72 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-md">
        <p class="px-3 pb-1 pt-2 text-[12px] font-medium text-muted-foreground">Example twins</p>
        ${WHO.map(p => `<button type="button" role="menuitemradio" aria-checked="${p.id === current.id}" data-who="${p.id}"
          class="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer">
          <img src="${SITE}/examples-pick-${p.id}.webp" alt="" class="h-8 w-8 shrink-0 rounded-full object-cover" style="object-position:50% 8%">
          <span class="min-w-0 flex-1"><span class="block truncate text-[14px] font-medium text-foreground">${p.name}</span>
          <span class="block truncate text-[12px] text-muted-foreground">${p.focus}</span></span>${p.id === current.id ? TICK : ""}</button>`).join("")}
      </div>`;
    const btn = wrap.querySelector("button"), menu = wrap.querySelector("[role=menu]");
    menu.id = "twin-who-menu"; document.getElementById("twin-who-menu")?.remove(); document.body.append(menu);
    const set = open => {
      if (open) { const r = btn.getBoundingClientRect(); menu.style.left = `${Math.max(8, r.left)}px`; menu.style.top = `${r.bottom + 6}px`; }
      menu.hidden = !open; btn.setAttribute("aria-expanded", String(open)); btn.querySelector("svg").style.transform = open ? "rotate(180deg)" : ""; };
    btn.addEventListener("click", e => { e.stopPropagation(); set(menu.hidden); if (!menu.hidden) menu.querySelector("[aria-checked=true]")?.focus(); });
    menu.addEventListener("click", e => { const item = e.target.closest("[data-who]"); if (item) { set(false); choose(item.dataset.who); } });
    document.addEventListener("click", e => { if (!wrap.contains(e.target) && !menu.contains(e.target)) set(false); });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && !menu.hidden) { set(false); btn.focus(); } });
    slot.append(wrap);
  }
  // The app draws its header itself and may draw it again: put the switcher back whenever it goes.
  if (!only) new MutationObserver(mountSwitcher).observe(document.documentElement, {childList: true, subtree: true});

  window.WebSocket = new Proxy(RealWS, {construct: (target, args) => /n1\.care/.test(String(args[0])) ? new StaticSocket(args[0]) : new target(...args)});
  navigator.serviceWorker && (navigator.serviceWorker.register = () => Promise.reject(new Error("off in the example")));
})();
