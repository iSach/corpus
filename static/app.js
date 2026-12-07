/* Corpus is deliberately a thin client. The server owns search, facets,
   authentication, metadata normalization, export and all persistent state. */
(function () {
  'use strict';

  const root = document.getElementById('app');
  const toastRegion = document.getElementById('toast-region');
  const SCORE_KEYS = ['rel', 'cred', 'qual', 'reimpl'];
  // Columns whose first click sorts high-to-low (best scores, newest, starred, most artifacts first).
  const SORT_DESC_FIRST = new Set([...SCORE_KEYS, 'year', 'added', 'flag', 'art']);
  const SCORE_LABELS = { rel: 'relevance', cred: 'credibility', qual: 'quality', reimpl: 'reimpl' };
  const FACET_KEYS = ['field', 'state', 'has', 'venue_class', 'year'];
  const EXPORT_PRESETS = {
    minimal: { url: 'none', include: { doi: false, eprint: false, keywords: false, scores: false, notes: false, code: false, local_paths: false } },
    standard: { url: 'best', include: { doi: true, eprint: true, keywords: false, scores: false, notes: false, code: false, local_paths: false } },
    full: { url: 'best', include: { doi: true, eprint: true, keywords: true, scores: true, notes: true, code: true, local_paths: false } }
  };
  const VIEW_NAMES = ['ROWS', 'BARS', 'LEDGER'];
  const VIEW_NOTES = ['numeric scores', 'score bars', 'ledger · zebra rows'];
  const ARTIFACT_KINDS = ['pdf', 'code', 'data', 'slides', 'video', 'other'];
  // A shared viewbox and explicit geometry keep icons independent of font metrics.
  const SYMBOL_PATHS = {
    triangle: 'M12 3 22 21H2Z', circle: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z',
    square: 'M4 4h16v16H4Z', diamond: 'M12 1 23 12 12 23 1 12Z',
    star: 'm12 1 3.4 7 7.6 1.1-5.5 5.4 1.3 7.5-6.8-3.6L5.2 22l1.3-7.5L1 9.1 8.6 8Z',
    cross: 'M8 2h8v6h6v8h-6v6H8v-6H2V8h6Z',
    hexagon: 'M6.5 2.5h11L23 12l-5.5 9.5h-11L1 12Z',
    pentagon: 'M12 1 23 9l-4.2 13H5.2L1 9Z',
    'triangle-down': 'M2 3h20L12 21Z',
    x: 'M5.6 1.4 12 7.8l6.4-6.4 4.2 4.2-6.4 6.4 6.4 6.4-4.2 4.2-6.4-6.4-6.4 6.4-4.2-4.2 6.4-6.4-6.4-6.4Z',
    ring: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 5a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z',
    hourglass: 'M3 2h18l-9 10 9 10H3l9-10Z',
    moon: 'M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z',
    heart: 'M12 21.4 10.6 20C5.4 15.4 2 12.3 2 8.5 2 5.4 4.4 3 7.5 3c1.7 0 3.4.8 4.5 2.1C13.1 3.8 14.8 3 16.5 3 19.6 3 22 5.4 22 8.5c0 3.8-3.4 6.9-8.6 11.5Z',
    bolt: 'M14 1 4 14h7l-2 9 11-13h-7Z',
    drop: 'M12 1.5S4.5 10 4.5 15a7.5 7.5 0 0 0 15 0C19.5 10 12 1.5 12 1.5Z'
  };
  const SYMBOL_NAMES = { 'triangle-down': 'Down triangle', x: 'X' };
  const symbolName = symbol => SYMBOL_NAMES[symbol] || symbol[0].toUpperCase() + symbol.slice(1);
  // Matches corpus/topics.py COLORS; values live in app.css per theme.
  const TOPIC_COLORS = ['vermillion', 'yellow', 'green', 'sky', 'blue', 'purple'];

  function projectSymbol(symbol, color) {
    if (!SYMBOL_PATHS[symbol]) return null;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', `project-symbol symbol-${symbol}${TOPIC_COLORS.includes(color) ? ` topic-color-${color}` : ''}`);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '1em'); svg.setAttribute('height', '1em');
    svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', SYMBOL_PATHS[symbol]); path.setAttribute('fill', 'currentColor'); path.setAttribute('fill-rule', 'evenodd');
    svg.appendChild(path);
    return svg;
  }
  const topicIcon = topic => topic ? projectSymbol(topic.symbol, topic.color) : null;
  function projectName(id) {
    const field = state.config.fields.find(item => item.id === id);
    return h('span', { class: 'project-name' }, topicIcon(field), field ? field.label : id);
  }

  const persistedView = (() => {
    try { return Math.max(0, Math.min(2, Number(localStorage.getItem('corpus.view') || 0))); }
    catch (_) { return 0; }
  })();

  const state = {
    booting: true,
    bootError: '',
    config: { fields: [], auth_required: false },
    session: null,
    screen: 'library',
    routePaperId: null,
    q: '',
    papers: [],
    total: 0,
    libraryTotal: 0,
    elapsed: null,
    offset: 0,
    limit: 100,
    sort: 'rel',
    sortDesc: true,
    // A clicked column header ('+name' / '-name'); it overrides a sort: directive in the query.
    sortChoice: (() => { try { return localStorage.getItem('corpus.sort') || ''; } catch (_) { return ''; } })(),
    resultFacets: {},
    facetTotals: {},
    facetUniverse: {},
    queryError: '',
    selectedId: null,
    selectedDetail: null,
    selectedLoading: false,
    facetFilters: { field: [], state: [], has: [], venue_class: [], year: [] },
    floors: { rel: null, cred: null, qual: null, reimpl: null },
    view: persistedView,
    showFacets: true,
    showDetail: true,
    showConsole: false,
    sql: { text: '', loading: false, result: null, error: '', smartName: '' },
    stats: null,
    statsLoading: false,
    statsError: '',
    topics: [],
    topicsLoading: false,
    topicsError: '',
    topicsQuery: '',
    topicOriginal: '',
    topicForm: null,
    topicSaving: false,
    topicDraft: null,
    passkeySettings: { keys: [], loading: false, error: '', name: 'iCloud Keychain', password: '', busy: false },
    passkeyLoginBusy: false,
    passkeyLoginError: '',
    passwordLoginBusy: false,
    loginPassword: '',
    loginEmail: (() => { try { return localStorage.getItem('corpus.loginEmail') || ''; } catch (_) { return ''; } })(),
    inbox: { papers: [], total: 0, counts: { pending: 0, approved: 0, dismissed: 0, later: 0 }, selectedId: null, detail: null, status: 'pending', field: '', q: '', sort: 'newest', evidence: '', origin: '', offset: 0, limit: 50, loading: false, detailLoading: false, busy: false, error: '', lastDecision: null, editor: null, textPage: null, filtersOpen: false, mobileList: false },
    smartLists: [],
    smartListsLoaded: false,
    form: null,
    formLoading: false,
    formError: '',
    duplicateCandidates: [],
    duplicateLoading: false,
    export: { settings: exportDefaults(), papers: [], excluded: new Set(), listLoaded: false, listLoading: false, listError: '', filter: '', preview: '', filename: '', mime: '', count: 0, loading: false, error: '' },
    palette: false,
    paletteFilter: '',
    paletteIndex: 0,
    paletteListName: ''
  };

  let papersRequest = 0;
  let paperRequest = 0;
  let searchTimer = null;
  let exportTimer = null;
  let exportSaveTimer = null;
  let duplicateTimer = null;
  let statsPromise = null;
  let statsRequest = 0;
  let formPromise = null;
  let autoPasskeyAttempted = false;
  let passkeyAbort = null;
  let inboxRequest = 0;
  let inboxDetailRequest = 0;
  let inboxTimer = null;
  const capture = window.CorpusCapture({ h, api, render, toast,
    fields: () => state.config.fields, topicIcon,
    currentProjects: () => state.facetFilters.field,
    onProjects: projects => { if (state.form && !state.form.id) { state.form.projects = [...projects]; if (!projects.includes(state.form.field)) state.form.field = projects[0] || ''; } },
    onAdded: () => { state.papers = []; state.selectedDetail = null; loadStats(true).then(() => { if (state.stats) state.libraryTotal = state.stats.total; render(); }); },
    openPaper: id => navigate('library', id), openInbox: id => navigate('inbox', id)
  });

  const accounts = window.CorpusAccounts({ h, api, render, toast, session: () => state.session, navigate: (...args) => navigate(...args) });
  const claude = window.CorpusClaude({ h, api, render, toast, session: () => state.session, config: () => state.config });
  const sharing = window.CorpusSharing({ h, api, render, toast, fields: () => state.config.fields, topicIcon, authorsToText,
    openView: (owner, paperId) => navigate('shared', paperId, false, owner),
    viewUrl: (owner, paperId) => routeUrl('shared', paperId, owner) });

  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) Object.entries(attrs).forEach(([key, value]) => {
      if (value == null || value === false) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'html') node.innerHTML = value;
      else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
      else if (key === 'dataset' && typeof value === 'object') Object.entries(value).forEach(([k, v]) => { node.dataset[k] = v; });
      else if (key === 'checked' || key === 'selected' || key === 'multiple' || key === 'disabled' || key === 'hidden' || key === 'required' || key === 'autofocus') node[key] = Boolean(value);
      else if (key === 'value') node.value = value;
      else if (key === 'onclick' || key === 'oninput' || key === 'onchange' || key === 'onkeydown' || key === 'onkeyup' || key === 'onfocus' || key === 'onblur' || key === 'onsubmit' || key === 'onmousedown') node.addEventListener(key.slice(2), value);
      else if (key === 'ontouchstart' || key === 'ontouchend') node.addEventListener(key.slice(2), value, { passive: true });
      else if (key === 'ariaLabel') node.setAttribute('aria-label', value);
      else if (key === 'ariaCurrent') node.setAttribute('aria-current', value);
      else if (key === 'ariaSelected') node.setAttribute('aria-selected', value);
      else if (key === 'ariaHidden') node.setAttribute('aria-hidden', value);
      else node.setAttribute(key, value === true ? '' : String(value));
    });
    children.flat(Infinity).forEach(child => {
      if (child == null || child === false) return;
      node.appendChild(child.nodeType ? child : document.createTextNode(String(child)));
    });
    return node;
  }

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function captureRenderState() {
    const active = document.activeElement;
    let focus = null;
    if (active && active !== document.body && active.isConnected) {
      const key = active.dataset.focusKey || active.id || '';
      if (key) {
        focus = { key, start: typeof active.selectionStart === 'number' ? active.selectionStart : null, end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null };
      }
    }
    const scroll = [...document.querySelectorAll('[data-scroll-key]')].map(node => ({ key: node.dataset.scrollKey, top: node.scrollTop, left: node.scrollLeft }));
    const disclosures = [...document.querySelectorAll('[data-disclosure-key]')].map(node => ({ key: node.dataset.disclosureKey, open: node.open }));
    return { focus, scroll, disclosures };
  }
  function restoreRenderState(snapshot) {
    if (!snapshot) return;
    (snapshot.disclosures || []).forEach(saved => {
      const node = [...document.querySelectorAll('[data-disclosure-key]')].find(item => item.dataset.disclosureKey === saved.key);
      if (node) node.open = saved.open;
    });
    snapshot.scroll.forEach(saved => {
      const node = document.querySelector(`[data-scroll-key="${saved.key}"]`);
      if (node) { node.scrollTop = saved.top; node.scrollLeft = saved.left; }
    });
    if (!snapshot.focus) return;
    const node = document.getElementById(snapshot.focus.key) || document.querySelector(`[data-focus-key="${snapshot.focus.key}"]`);
    if (!node || typeof node.focus !== 'function') return;
    node.focus({ preventScroll: true });
    if (snapshot.focus.start != null && typeof node.setSelectionRange === 'function') {
      try { node.setSelectionRange(snapshot.focus.start, snapshot.focus.end); } catch (_) {}
    }
  }
  function text(value) { return value == null || value === '' ? '' : String(value); }
  function fmt(value, empty = '—') { return value == null || value === '' ? empty : String(value); }
  function number(value) { return value == null || value === '' || Number.isNaN(Number(value)) ? null : Number(value); }
  function score(value) { const n = number(value); return n == null ? null : Math.max(0, Math.min(10, n)); }
  function scoreLabel(value) { const n = score(value); return n == null ? '—' : String(n); }
  function scoreClass(value) { const n = score(value); return n == null ? '' : n >= 8 ? 'high' : n <= 5 ? 'low' : ''; }
  // Amber heat tint: the theme accent, mixed in more strongly as the score rises (a curve, so 9s stand out from 6s).
  function scoreHeat(value) { const n = score(value); return n == null || n === 0 ? null : { background: `color-mix(in srgb, var(--accent) ${Math.round(Math.pow(n / 10, 1.6) * 55)}%, transparent)` }; }
  function fieldLabel(id) {
    const found = (state.config.fields || []).find(f => String(f.id) === String(id));
    return found ? found.label : fmt(id);
  }
  function toast(message, isError = false) {
    const node = h('div', { class: `toast${isError ? ' error' : ''}` }, message);
    toastRegion.appendChild(node);
    window.setTimeout(() => node.remove(), isError ? 6500 : 3200);
  }
  function getError(error) {
    if (!error) return 'Request failed';
    if (typeof error === 'string') return error;
    if (error.detail) {
      if (typeof error.detail === 'string') return error.detail;
      if (error.detail.message) return `${error.detail.message}${error.detail.position == null ? '' : ` (at ${error.detail.position})`}`;
      try { return JSON.stringify(error.detail); } catch (_) { return 'Request failed'; }
    }
    return error.message || 'Request failed';
  }

  async function api(path, options = {}) {
    const opts = { credentials: 'same-origin', ...options, headers: { ...(options.headers || {}) } };
    if (options.body && typeof options.body !== 'string' && !(options.body instanceof Blob)) {
      opts.body = JSON.stringify(options.body);
      opts.headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(path, opts);
    let payload = null;
    const type = response.headers.get('content-type') || '';
    try { payload = type.includes('json') ? await response.json() : await response.text(); }
    catch (_) { payload = null; }
    if (!response.ok) {
      const error = new Error(getError(payload) || response.statusText || `HTTP ${response.status}`);
      error.status = response.status;
      error.detail = payload && payload.detail != null ? payload.detail : payload;
      throw error;
    }
    return payload;
  }

  function routeFromLocation() {
    const url = new URL(window.location.href);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    let screen = url.searchParams.get('screen') || '';
    if (!screen) {
      const segment = path.split('/').filter(Boolean)[0];
      screen = segment || 'library';
    }
    if (screen === 'paper') screen = 'library';
    if (screen === 'passkeys') screen = 'account';
    if (!['library', 'shared', 'stats', 'add', 'export', 'topics', 'inbox', 'admin', 'account', 'claude'].includes(screen)) screen = 'library';
    return { screen, paperId: url.searchParams.get('paper') || url.searchParams.get('id') || null,
      sharedOwner: screen === 'shared' ? url.searchParams.get('owner') : null,
      captureUrl: screen === 'add' ? url.searchParams.get('url') : null,
      captureTitle: screen === 'add' ? url.searchParams.get('title') : null };
  }

  function routeUrl(screen, paperId, sharedOwner) {
    const params = new URLSearchParams();
    if (screen !== 'library') params.set('screen', screen);
    if (paperId) params.set(screen === 'add' ? 'id' : 'paper', paperId);
    if (sharedOwner) params.set('owner', sharedOwner);
    const query = params.toString();
    return `${window.location.pathname.replace(/\/[^/]*$/, '/') || '/'}${query ? `?${query}` : ''}`;
  }

  function navigate(screen, paperId = null, replace = false, sharedOwner = null) {
    const route = { screen, paperId, sharedOwner };
    window.history[replace ? 'replaceState' : 'pushState'](route, '', routeUrl(screen, paperId, sharedOwner));
    activateRoute(route);
  }

  function activateRoute(route) {
    if (route.screen !== 'add' || route.paperId) capture.cancel();
    if (route.screen !== 'shared') sharing.leave();
    state.screen = route.screen;
    state.routePaperId = route.paperId;
    state.formError = '';
    if (route.screen === 'library') {
      sharing.refresh().catch(() => {});
      if (route.paperId) {
        state.selectedId = route.paperId;
        loadPaper(route.paperId);
      }
      if (!state.papers.length && state.session && !state.booting) loadPapers();
    } else if (route.screen === 'shared') sharing.activate(route.sharedOwner, route.paperId);
    else if (route.screen === 'stats') loadStats();
    else if (route.screen === 'add') { if (!route.paperId) capture.activate(route); loadForm(route.paperId); }
    else if (route.screen === 'export') loadExportPage();
    else if (route.screen === 'topics') loadTopics();
    else if (route.screen === 'account') { accounts.load(); loadPasskeys(); }
    else if (route.screen === 'admin') accounts.load();
    else if (route.screen === 'claude') claude.load();
    else if (route.screen === 'inbox') { state.inbox.seenMarked = false; if (route.paperId) { state.inbox.focusId = route.paperId; state.inbox.field = ''; state.inbox.q = ''; state.inbox.offset = 0; } loadInbox(); }
    render();
  }

  function buildFacetPayload() {
    const facets = {};
    FACET_KEYS.forEach(key => { if (state.facetFilters[key] && state.facetFilters[key].length) facets[key] = state.facetFilters[key]; });
    Object.entries(state.floors).forEach(([key, value]) => { if (value != null && value > 0) facets[key] = value; });
    return facets;
  }

  async function loadPapers() {
    if (!state.session && state.config.auth_required) return;
    const requestId = ++papersRequest;
    const params = new URLSearchParams({ q: state.q, facets: JSON.stringify(buildFacetPayload()), limit: String(state.limit), offset: String(state.offset), sort: state.sortChoice });
    state.loadingPapers = true;
    render();
    try {
      // Facet sections stay put while filtering: the option list comes from the
      // query without any facets, and a section's counts ignore its own ticks.
      const payload = buildFacetPayload();
      const activeKeys = FACET_KEYS.filter(key => (state.facetFilters[key] || []).length);
      const countQuery = facets => api(`/api/papers?${new URLSearchParams({ q: state.q, facets: JSON.stringify(facets), limit: '1', offset: '0' })}`);
      const [data, baseData, ...ownData] = await Promise.all([
        api(`/api/papers?${params}`),
        Object.keys(payload).length ? countQuery({}) : Promise.resolve(null),
        ...activeKeys.map(key => { const facets = { ...payload }; delete facets[key]; return countQuery(facets); })
      ]);
      if (requestId !== papersRequest) return;
      state.papers = Array.isArray(data.papers) ? data.papers : [];
      state.total = Number(data.total || 0);
      state.libraryTotal = Number(data.library_total == null ? state.libraryTotal : data.library_total);
      state.elapsed = data.elapsed_ms == null ? null : data.elapsed_ms;
      state.sort = data.sort || state.sort;
      state.sortDesc = data.sort_desc == null ? state.sortDesc : Boolean(data.sort_desc);
      state.resultFacets = data.facets || {};
      state.facetTotals = { ...state.resultFacets };
      activeKeys.forEach((key, index) => { state.facetTotals[key] = ownData[index].facets?.[key] || []; });
      state.facetUniverse = (baseData || data).facets || {};
      state.queryError = '';
      if (!state.papers.length) { state.selectedId = null; state.selectedDetail = null; ++paperRequest; state.selectedLoading = false; }
      if (state.selectedId && !state.papers.some(p => String(p.id) === String(state.selectedId)) && state.papers.length) {
        state.selectedId = state.papers[0].id;
      } else if (!state.selectedId && state.papers.length) state.selectedId = state.papers[0].id;
      if (state.selectedId && state.screen === 'library') loadPaper(state.selectedId);
    } catch (error) {
      if (requestId !== papersRequest) return;
      state.queryError = getError(error);
    } finally {
      if (requestId === papersRequest) { state.loadingPapers = false; render(); }
    }
  }

  async function loadPaper(id) {
    if (!id || !state.session && state.config.auth_required) return;
    const requestId = ++paperRequest;
    state.selectedLoading = true;
    render();
    try {
      const params = new URLSearchParams({ id: String(id) });
      if (state.q) params.set('q', state.q);
      const detail = await api(`/api/paper?${params}`);
      if (requestId !== paperRequest || String(state.selectedId) !== String(id)) return;
      state.selectedDetail = detail;
      state.selectedId = state.selectedDetail.id || id;
    } catch (error) {
      if (requestId !== paperRequest || String(state.selectedId) !== String(id)) return;
      state.selectedDetail = null;
      toast(getError(error), true);
    } finally {
      if (requestId === paperRequest) { state.selectedLoading = false; render(); }
    }
  }

  async function loadSmartLists() {
    if (state.smartListsLoaded || (state.config.auth_required && !state.session)) return;
    try {
      const data = await api('/api/smart-lists');
      state.smartLists = Array.isArray(data.lists) ? data.lists : [];
    } catch (error) { state.smartLists = []; }
    state.smartListsLoaded = true;
    render();
  }

  function queryForSmartList() {
    const parts = [];
    if (state.q.trim()) parts.push(state.q.trim());
    FACET_KEYS.forEach(key => {
      (state.facetFilters[key] || []).forEach(value => {
        if (key === 'venue_class') return; // The query grammar intentionally has no venue-class field.
        parts.push(`${key === 'field' ? 'topic' : key}:${value}`);
      });
    });
    Object.entries(state.floors).forEach(([key, value]) => { if (value != null && value > 0) parts.push(`${key}:>=${value}`); });
    return parts.join(' AND ');
  }
  async function saveQueryList() {
    const name = String(state.paletteListName || '').trim();
    if (!name) { toast('Enter a smart-list name', true); return; }
    try {
      await api('/api/smart-lists', { method: 'POST', body: { name, query: state.q.trim(), facets: buildFacetPayload(), kind: 'query' } });
      state.paletteListName = '';
      state.smartListsLoaded = false;
      await loadSmartLists();
      toast('Query saved as smart list');
    } catch (error) { toast(getError(error), true); }
  }
  async function deleteSmartList(list) {
    if (!list || list.id == null) return;
    try {
      await api(`/api/smart-lists/${encodeURIComponent(list.id)}`, { method: 'DELETE' });
      state.smartLists = state.smartLists.filter(item => String(item.id) !== String(list.id));
      render();
      toast('Smart list deleted');
    } catch (error) { toast(getError(error), true); }
  }
  async function deletePaper(paper) {
    if (!paper || !window.confirm(`Remove “${paper.title}” from your library? Its notes and review records will also be deleted.`)) return;
    try {
      await api(`/api/paper?id=${encodeURIComponent(paper.id)}`, { method: 'DELETE' });
      ++paperRequest;
      state.selectedId = null;
      state.selectedDetail = null;
      if (state.offset && state.papers.length === 1) state.offset = Math.max(0, state.offset - state.limit);
      window.history.replaceState({}, '', routeUrl('library', null));
      await Promise.all([loadPapers(), loadStats(true)]);
      toast('Paper removed');
    } catch (error) { toast(getError(error), true); }
  }
  function applySavedFacets(facets) {
    const saved = facets && typeof facets === 'object' ? facets : {};
    FACET_KEYS.forEach(key => { state.facetFilters[key] = Array.isArray(saved[key]) ? saved[key].map(String) : []; });
    Object.keys(state.floors).forEach(key => { state.floors[key] = saved[key] == null ? null : Number(saved[key]) || null; });
  }

  async function loadStats(force = false) {
    if (statsPromise && !force) return statsPromise;
    const requestId = ++statsRequest;
    state.statsLoading = true;
    render();
    statsPromise = api('/api/stats').then(data => {
      if (requestId !== statsRequest) return;
      state.stats = data || {};
      state.libraryTotal = Number(data.total || 0);
      if (data.inbox) state.inbox.counts = data.inbox;
      state.statsError = '';
    }).catch(error => {
      if (requestId !== statsRequest) return;
      state.statsError = getError(error);
      state.stats = null;
    }).finally(() => {
      if (requestId !== statsRequest) return;
      state.statsLoading = false;
      statsPromise = null;
      render();
    });
    return statsPromise;
  }

  async function loadTopics() {
    state.topicsLoading = true;
    state.topicsError = '';
    render();
    try {
      const data = await api('/api/topics');
      state.topics = data.topics;
      state.config.fields = data.topics.map(topic => ({ id: topic.id, label: topic.label, symbol: topic.symbol, color: topic.color }));
    } catch (error) { state.topicsError = getError(error); }
    finally { state.topicsLoading = false; render(); }
  }

  async function saveTopic() {
    if (!state.topicForm || state.topicSaving) return;
    state.topicSaving = true;
    state.topicsError = '';
    const topic = state.topicForm;
    render();
    try {
      await api('/api/topics', { method: 'POST', body: { id: topic.id, label: topic.label, description: topic.description, relevance_criteria: topic.relevance_criteria || '', symbol: topic.symbol || '', color: topic.color || '' } });
      state.topicForm = null;
      state.inbox.detail = null; // The open Inbox card shows this topic's brief; reload it on return.
      await loadTopics();
      toast('Topic saved');
    } catch (error) { state.topicsError = getError(error); }
    finally { state.topicSaving = false; render(); }
  }

  // Claude drafts relevance criteria from the topic's papers; the draft fills the
  // editor and is saved like any edit. The request returns at once and is polled.
  async function draftCriteria() {
    const form = state.topicForm;
    if (!form || !form.existing || (state.topicDraft && state.topicDraft.status === 'running')) return;
    const id = form.id;
    state.topicDraft = { id, status: 'running' };
    render();
    try {
      let draft = await api('/api/topics/criteria-draft', { method: 'POST', body: { id } });
      while (draft.status === 'running') {
        state.topicDraft = { id, ...draft };
        render();
        await new Promise(resolve => setTimeout(resolve, 3000));
        if (!state.topicDraft || state.topicDraft.id !== id) return;
        draft = await api(`/api/topics/criteria-draft?id=${encodeURIComponent(id)}`);
      }
      state.topicDraft = { id, ...draft };
      if (draft.status === 'complete' && state.topicForm && state.topicForm.id === id) {
        state.topicForm.relevance_criteria = draft.criteria;
        toast('Claude drafted the criteria. Review them, then save the topic.');
      }
    } catch (error) { state.topicDraft = { id, status: 'failed', error: getError(error) }; }
    render();
  }

  function criteriaDraftStatus(form) {
    const draft = state.topicDraft && state.topicDraft.id === form.id ? state.topicDraft : null;
    if (!draft) return null;
    if (draft.status === 'running') return h('p', { class: 'topic-help topic-draft-status', role: 'status' }, draft.papers ? `Claude is reading ${draft.papers} papers${draft.dismissed ? ` and ${draft.dismissed} dismissed ones` : ''}…` : 'Asking Claude…');
    if (draft.status === 'failed') return h('p', { class: 'topic-help error-text', role: 'alert' }, draft.error || 'Claude could not draft the criteria.');
    if (draft.status === 'complete') return h('p', { class: 'topic-help topic-draft-status', role: 'status' }, `Drafted by Claude from ${draft.papers} papers${draft.dismissed ? ` and ${draft.dismissed} dismissed ones` : ''}. ${draft.basis || ''} Saving changed criteria queues this topic's papers for a fresh Claude review.`);
    return null;
  }

  function markInboxSeen() {
    state.inbox.seenMarked = true;
    state.inbox.counts.new = 0;
    api('/api/inbox/seen', { method: 'POST' }).catch(() => {});
  }

  async function loadInbox(quiet = false) {
    quiet = quiet === true;
    const inbox = state.inbox;
    const requestId = ++inboxRequest;
    if (!quiet) { inbox.loading = true; render(); }
    try {
      const params = new URLSearchParams({ q: inbox.q, field: inbox.field, status: inbox.status, sort: inbox.sort, evidence: inbox.evidence, origin: inbox.origin, limit: String(inbox.limit), offset: String(inbox.offset) });
      const data = await api(`/api/inbox?${params}`);
      if (requestId !== inboxRequest) return;
      inbox.papers = data.papers;
      inbox.total = data.total;
      inbox.counts = data.counts;
      if (state.screen === 'inbox' && (inbox.counts.new || !inbox.seenMarked)) markInboxSeen();
      inbox.topics = data.topics || {};
      inbox.error = '';
      if (inbox.focusId) { inbox.selectedId = inbox.focusId; inbox.focusId = null; }
      else if (!inbox.papers.some(paper => paper.id === inbox.selectedId)) inbox.selectedId = inbox.papers.length ? inbox.papers[0].id : null;
      const selected = inbox.papers.find(paper => paper.id === inbox.selectedId);
      if (inbox.selectedId && (!inbox.detail || inbox.detail.id !== inbox.selectedId || !selected || inbox.detail.modified !== selected.modified || inbox.detail.review_revision !== selected.review_revision)) loadInboxPaper(inbox.selectedId);
      else if (!inbox.selectedId) { inbox.detail = null; inbox.detailLoading = false; ++inboxDetailRequest; }
    } catch (error) { if (requestId === inboxRequest) inbox.error = getError(error); }
    finally { if (requestId === inboxRequest) { inbox.loading = false; render(); } }
  }
  async function loadInboxPaper(id) {
    const inbox = state.inbox;
    const requestId = ++inboxDetailRequest;
    if (inbox.selectedId !== id) { inbox.editor = null; inbox.textPage = null; }
    inbox.selectedId = id;
    inbox.detail = null;
    inbox.detailLoading = true;
    render();
    try {
      const paper = await api(`/api/paper?id=${encodeURIComponent(id)}`);
      if (requestId === inboxDetailRequest && inbox.selectedId === id) {
        const view = paper.admission === 'pending' && paper.deferred_until && new Date(paper.deferred_until) > new Date() ? 'later' : paper.admission;
        if (view !== inbox.status) { inbox.status = view; inbox.focusId = id; loadInbox(); }
        else {
          paper.review_revision = (inbox.papers.find(row => row.id === id) || {}).review_revision;
          inbox.detail = paper;
        }
      }
    } catch (error) { if (requestId === inboxDetailRequest) inbox.error = getError(error); }
    finally { if (requestId === inboxDetailRequest) { inbox.detailLoading = false; render(); } }
  }
  async function decideInbox(action) {
    const inbox = state.inbox;
    if (inbox.busy || inbox.loading || inbox.editor || !inbox.detail || inbox.detail.id !== inbox.selectedId) return;
    if (inbox.mobileList && window.matchMedia('(max-width: 700px)').matches) return;
    const paper = inbox.detail;
    const index = inbox.papers.findIndex(row => row.id === paper.id);
    inbox.busy = true;
    inbox.error = '';
    render();
    try {
      const data = await api('/api/inbox/decision', { method: 'POST', body: { id: paper.id, action, expected_modified: paper.modified, assessment_id: paper.review && paper.review.current ? paper.review.current.id : null } });
      inbox.lastDecision = data.decision;
      inbox.editor = null;
      inbox.textPage = null;
      inbox.selectedId = (inbox.papers[index + 1] || inbox.papers[index - 1] || {}).id || null;
      if (inbox.offset && inbox.offset >= inbox.total - 1) inbox.offset = Math.max(0, inbox.offset - inbox.limit);
      state.papers = [];
      state.selectedDetail = null;
      await Promise.all([loadInbox(), loadStats(true)]);
      toast(action === 'approve' ? 'Approved and added to your library' : action === 'dismiss' ? 'Dismissed; future imports will remember this' : action === 'defer' ? 'Set aside until tomorrow; available in Later' : 'Moved back to the Inbox');
    } catch (error) { inbox.error = getError(error); }
    finally { inbox.busy = false; render(); }
  }
  async function undoInboxDecision() {
    const inbox = state.inbox;
    if (inbox.busy || !inbox.lastDecision) return;
    inbox.busy = true;
    inbox.error = '';
    render();
    try {
      await api('/api/inbox/undo', { method: 'POST', body: { decision_id: inbox.lastDecision.id } });
      inbox.selectedId = inbox.lastDecision.paper_id;
      inbox.lastDecision = null;
      state.papers = [];
      state.selectedDetail = null;
      await Promise.all([loadInbox(), loadStats(true)]);
      toast('Decision undone');
    } catch (error) { inbox.error = getError(error); }
    finally { inbox.busy = false; render(); }
  }
  function moveInboxSelection(delta) {
    const inbox = state.inbox;
    if (!inbox.papers.length || inbox.busy) return;
    const index = inbox.papers.findIndex(paper => paper.id === inbox.selectedId);
    const next = inbox.papers[Math.max(0, Math.min(inbox.papers.length - 1, index + delta))];
    if (next.id === inbox.selectedId && !inbox.mobileList) return;
    inbox.mobileList = false;
    loadInboxPaper(next.id);
  }

  // On a phone, a horizontal swipe on the open paper moves to the next or
  // previous one. Decisions stay on buttons so a stray swipe can't file a paper.
  let inboxSwipe = null;
  function startInboxSwipe(event) {
    const touch = event.touches.length === 1 ? event.touches[0] : null;
    inboxSwipe = touch && window.matchMedia('(max-width: 700px)').matches ? { x: touch.clientX, y: touch.clientY, at: Date.now() } : null;
  }
  function endInboxSwipe(event) {
    const start = inboxSwipe, touch = event.changedTouches[0];
    inboxSwipe = null;
    if (!start || !touch || state.inbox.editor || Date.now() - start.at > 600) return;
    const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
    if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) / 2) return;
    if (window.getSelection && String(window.getSelection())) return;
    moveInboxSelection(dx < 0 ? 1 : -1);
  }
  async function requestAiReview(paper) {
    const inbox = state.inbox;
    if (inbox.busy || !paper) return;
    inbox.busy = true; inbox.error = ''; render();
    try {
      await api('/api/review/ai', { method: 'POST', body: { id: paper.id } });
      if (inbox.detail && inbox.detail.id === paper.id) await loadInboxPaper(paper.id);
      if (state.selectedDetail && state.selectedDetail.id === paper.id) await loadPaper(paper.id);
      toast('Claude review queued');
    } catch (error) { toast(getError(error), true); }
    finally { inbox.busy = false; render(); }
  }


  async function prepareFullText() {
    const inbox = state.inbox;
    if (inbox.busy || !inbox.detail) return;
    inbox.busy = true; inbox.error = ''; render();
    try {
      await api('/api/review/check', { method: 'POST', body: { id: inbox.detail.id } });
      await loadInboxPaper(inbox.detail.id);
      toast('Full-text preparation requested. Approval remains available.');
    } catch (error) { inbox.error = getError(error); }
    finally { inbox.busy = false; render(); }
  }
  async function loadReviewPage(page = 1) {
    const inbox = state.inbox;
    const id = inbox.selectedId;
    try {
      const data = await api(`/api/review/text?id=${encodeURIComponent(id)}&page=${page}`);
      if (inbox.selectedId !== id) return;
      inbox.textPage = data;
      if (inbox.editor) { inbox.editor.evidencePage = data.page; inbox.editor.quote = ''; }
      render();
    } catch (error) { inbox.error = getError(error); render(); }
  }
  function startAssessment(stage) {
    const inbox = state.inbox;
    const review = inbox.detail.review;
    const old = review.current && review.current.stage === stage && review.current.assessor !== 'not-assessed' ? review.current : null;
    inbox.editor = { stage, paperId: inbox.detail.id, expectedId: review.current ? review.current.id : null,
      priority: old ? old.priority : '', role: old ? old.role : '', confidence: old ? old.confidence : '',
      explanation: old ? old.explanation : '', limitation: old ? old.limitation : '',
      version: old ? old.source_version : review.abstract ? review.abstract.source_version : '',
      questions: old ? old.questions.join('\n') : '', sections: old ? old.sections.join('\n') : '',
      evidencePage: 1, quote: '' };
    if (stage === 'full_text') loadReviewPage();
    render();
  }
  async function saveAssessment(event) {
    event.preventDefault();
    const inbox = state.inbox, editor = inbox.editor;
    if (!editor || inbox.busy) return;
    const lines = value => value.split('\n').map(line => line.trim()).filter(Boolean);
    const body = { id: editor.paperId, stage: editor.stage, priority: editor.priority, role: editor.role,
      confidence: editor.confidence, explanation: editor.explanation, limitation: editor.limitation,
      source_version: editor.version, expected_assessment_id: editor.expectedId, questions: lines(editor.questions) };
    if (editor.stage === 'full_text') {
      body.abstract_id = inbox.detail.review.abstract.id;
      body.sections = lines(editor.sections);
      body.evidence = [{ page: Number(editor.evidencePage), quote: editor.quote }];
    }
    inbox.busy = true; inbox.error = ''; render();
    try {
      await api('/api/review/assessments', { method: 'POST', body });
      inbox.editor = null; inbox.textPage = null;
      await loadInbox();
      await loadInboxPaper(editor.paperId);
      toast(editor.stage === 'abstract' ? 'Abstract assessment saved' : 'Full-text check saved; abstract assessment preserved');
    } catch (error) { inbox.error = getError(error); }
    finally { inbox.busy = false; render(); }
  }
  function openDuplicateCandidate(candidate) {
    if (candidate.admission && candidate.admission !== 'approved') {
      state.inbox.status = candidate.admission;
      navigate('inbox', candidate.id);
    } else navigate('library', candidate.id);
  }
  function refreshDiscoveries() {
    if (document.visibilityState !== 'visible' || !state.session || !state.session.authenticated || state.inbox.busy) return;
    if (state.screen === 'inbox') loadInbox(true);
    if (state.screen === 'inbox' || state.screen === 'library') loadStats(true);
    if (claude.available()) claude.refresh(state.screen === 'claude');
  }

  function passkeysAvailable() {
    return Boolean(state.config.passkeys && state.config.passkeys.enabled && window.CorpusPasskeys && window.CorpusPasskeys.supported());
  }
  async function loadPasskeys() {
    const settings = state.passkeySettings;
    settings.loading = true;
    settings.error = '';
    render();
    try {
      const data = await api('/api/passkeys');
      settings.keys = data.passkeys;
      state.config.passkeys = { enabled: data.enabled, registered: data.registered };
    } catch (error) { settings.error = getError(error); }
    finally { settings.loading = false; render(); }
  }
  async function registerPasskey() {
    const settings = state.passkeySettings;
    if (settings.busy) return;
    settings.busy = true;
    settings.error = '';
    render();
    try {
      const data = await api('/api/passkeys/register/options', { method: 'POST', body: { name: settings.name, password: settings.password } });
      const credential = await window.CorpusPasskeys.register(data.options);
      await api('/api/passkeys/register/verify', { method: 'POST', body: { challenge_id: data.challenge_id, credential } });
      settings.password = '';
      await loadPasskeys();
      toast('Passkey added. It will be tried first next time you sign in.');
    } catch (error) {
      settings.error = error.name === 'NotAllowedError' ? 'Passkey setup was canceled. You can try again.' : getError(error);
    } finally { settings.busy = false; render(); }
  }
  async function removePasskey(key) {
    const settings = state.passkeySettings;
    if (settings.busy) return;
    if (!settings.password) { settings.error = 'Enter your current password to remove a passkey.'; render(); return; }
    settings.busy = true;
    settings.error = '';
    render();
    try {
      await api(`/api/passkeys/${key.id}/remove`, { method: 'POST', body: { password: settings.password } });
      settings.password = '';
      await loadPasskeys();
      toast('Passkey removed');
    } catch (error) { settings.error = getError(error); }
    finally { settings.busy = false; render(); }
  }

  function finishSignIn() {
    try { localStorage.setItem('corpus.loginEmail', state.loginEmail); } catch (_) {}
    window.location.reload();
  }
  async function refreshLoginAccount() {
    try {
      const config = await api('/api/config?email=' + encodeURIComponent(state.loginEmail));
      state.config.passkeys = config.passkeys;
      render();
    } catch (_) {}
  }
  function cancelPasskeyLogin() {
    if (passkeyAbort) passkeyAbort.abort();
    passkeyAbort = null;
    state.passkeyLoginBusy = false;
    render();
  }
  async function signInWithPasskey() {
    if (!passkeysAvailable() || state.passkeyLoginBusy) return;
    autoPasskeyAttempted = true;
    const controller = new AbortController();
    passkeyAbort = controller;
    state.passkeyLoginBusy = true;
    state.passkeyLoginError = '';
    render();
    try {
      const data = await api('/api/passkeys/authenticate/options?email=' + encodeURIComponent(state.loginEmail), { method: 'POST', signal: controller.signal });
      const credential = await window.CorpusPasskeys.authenticate(data.options, controller.signal);
      if (controller.signal.aborted) return;
      await api('/api/passkeys/authenticate/verify?email=' + encodeURIComponent(state.loginEmail), { method: 'POST', body: { challenge_id: data.challenge_id, credential }, signal: controller.signal });
      if (!controller.signal.aborted) finishSignIn();
    } catch (error) {
      if (!controller.signal.aborted) state.passkeyLoginError = error.name === 'NotAllowedError' ? 'Passkey sign-in was canceled. Try again or use your password.' : getError(error);
    } finally {
      if (passkeyAbort === controller) { passkeyAbort = null; state.passkeyLoginBusy = false; render(); }
    }
  }
  function tryDefaultPasskey() {
    if (!autoPasskeyAttempted && state.config.passkeys && state.config.passkeys.registered && passkeysAvailable()) signInWithPasskey();
  }
  async function signInWithPassword() {
    if (state.passwordLoginBusy) return;
    cancelPasskeyLogin();
    state.passwordLoginBusy = true;
    render();
    try {
      await api('/api/login', { method: 'POST', body: { email: state.loginEmail, password: state.loginPassword } });
      finishSignIn();
    } catch (error) { toast(getError(error), true); }
    finally { state.passwordLoginBusy = false; render(); }
  }

  function blankForm() {
    const firstField = state.config.fields && state.config.fields[0];
    const projects = [...capture.projects()];
    return {
      id: null,
      admission: 'approved',
      identifier: '',
      title: '',
      authors: '',
      venue: '',
      year: '',
      field: projects[0] || (firstField ? firstField.id : ''),
      projects,
      state: 'unreviewed',
      starred: false,
      abstract: '',
      canonical_url: '',
      arxiv_id: '',
      doi: '',
      openreview_id: '',
      notes: '',
      tags: '',
      scores: { rel: null, cred: null, qual: null, reimpl: null },
      proposed: { rel: null, cred: null, qual: null, reimpl: null },
      proposed_reason: '',
      artifacts: [],
      activeScore: 'rel'
    };
  }

  function authorsToText(authors) {
    if (Array.isArray(authors)) return authors.join('; ');
    return text(authors);
  }
  function tagsToText(tags) {
    if (Array.isArray(tags)) return tags.join(', ');
    return text(tags);
  }
  function formFromPaper(paper, identifier = '') {
    const f = blankForm();
    if (!paper) { f.identifier = identifier; return f; }
    f.id = paper.id || null;
    f.admission = paper.admission || 'approved';
    f.identifier = identifier || paper.doi || paper.arxiv_id || paper.canonical_url || paper.id || '';
    f.title = paper.title || '';
    f.authors = authorsToText(paper.authors);
    f.venue = paper.venue || '';
    f.year = paper.year == null ? '' : paper.year;
    f.field = paper.field || f.field;
    if (Array.isArray(paper.projects)) f.projects = [...paper.projects];
    else if (paper.field) f.projects = [paper.field];
    f.state = paper.state || 'unreviewed';
    f.starred = Boolean(paper.starred);
    f.abstract = paper.abstract || '';
    f.canonical_url = paper.canonical_url || '';
    f.arxiv_id = paper.arxiv_id || '';
    f.doi = paper.doi || '';
    f.openreview_id = paper.openreview_id || '';
    f.notes = paper.notes || '';
    f.tags = tagsToText(paper.tags);
    SCORE_KEYS.forEach(key => { f.scores[key] = score(paper[key]); f.proposed[key] = score(paper[`proposed_${key}`]); });
    f.proposed_reason = paper.proposed_reason || '';
    f.review = paper.review;
    f.artifacts = Array.isArray(paper.artifacts) ? paper.artifacts.map(a => ({ kind: a.kind || 'other', url: a.url || '', local_path: a.local_path || '', fetch_status: a.fetch_status || '' })) : [];
    return f;
  }

  async function loadForm(id) {
    if (state.form && ((id && String(state.form.id) === String(id)) || (!id && !state.form.id))) return;
    if (state.formPromise) return state.formPromise;
    state.formLoading = true;
    state.form = id ? null : blankForm();
    render();
    state.formPromise = (id ? api(`/api/paper?id=${encodeURIComponent(id)}`) : Promise.resolve(null)).then(paper => {
      state.form = formFromPaper(paper);
      state.formError = '';
      if (paper) {
        state.selectedDetail = paper;
        state.selectedId = paper.id;
      }
    }).catch(error => {
      state.formError = getError(error);
      state.form = blankForm();
    }).finally(() => {
      state.formLoading = false;
      state.formPromise = null;
      render();
      if (state.form && state.form.title) checkDuplicates();
    });
    return state.formPromise;
  }

  function updateForm(key, value) {
    if (!state.form) state.form = blankForm();
    state.form[key] = value;
    if (key === 'title' || key === 'authors') {
      window.clearTimeout(duplicateTimer);
      duplicateTimer = window.setTimeout(checkDuplicates, 350);
    }
  }

  async function fetchMetadata() {
    if (!state.form) return;
    const sourceForm = state.form;
    const identifier = String(state.form.identifier || '').trim();
    if (!identifier) { toast('Enter a DOI, arXiv id or URL first', true); return; }
    const button = document.querySelector('[data-action="fetch-metadata"]');
    if (button) button.disabled = true;
    try {
      const data = await api('/api/metadata', { method: 'POST', body: { identifier } });
      if (state.form !== sourceForm) return;
      const previous = state.form;
      const fetched = formFromPaper(data, identifier);
      const artifacts = [...previous.artifacts];
      fetched.artifacts.forEach(artifact => {
        if (!artifacts.some(existing => existing.kind === artifact.kind && existing.url === artifact.url)) artifacts.push(artifact);
      });
      state.form = {
        ...previous,
        ...fetched,
        id: previous.id || fetched.id || (data && data.id) || null,
        admission: previous.admission,
        identifier,
        field: previous.field,
        projects: previous.projects,
        notes: previous.notes,
        tags: previous.tags,
        scores: previous.scores,
        proposed: previous.proposed,
        proposed_reason: previous.proposed_reason,
        artifacts,
        state: previous.state,
        starred: previous.starred,
        activeScore: previous.activeScore
      };
      state.formError = '';
      toast('Metadata fetched');
      render();
      checkDuplicates();
    } catch (error) {
      state.formError = getError(error);
      render();
      toast(state.formError, true);
    } finally { if (button) button.disabled = false; }
  }

  async function checkDuplicates() {
    if (!state.form || !state.form.title.trim()) { state.duplicateCandidates = []; render(); return; }
    state.duplicateLoading = true;
    try {
      const authors = splitAuthors(state.form.authors);
      const data = await api('/api/duplicates', { method: 'POST', body: { title: state.form.title, authors, id: state.form.id || undefined } });
      state.duplicateCandidates = Array.isArray(data.candidates) ? data.candidates : [];
    } catch (_) { state.duplicateCandidates = []; }
    state.duplicateLoading = false;
    render();
  }

  function splitAuthors(value) {
    return String(value || '').split(/\s*;\s*|\s+and\s+/).map(s => s.trim()).filter(Boolean);
  }
  function splitTags(value) { return String(value || '').split(',').map(s => s.trim()).filter(Boolean); }

  function formPayload() {
    const f = state.form || blankForm();
    const payload = {
      title: f.title.trim(), authors: splitAuthors(f.authors), venue: f.venue.trim(), year: number(f.year), field: f.field, projects: f.projects,
      state: f.state || 'unreviewed', starred: Boolean(f.starred), abstract: f.abstract, canonical_url: f.canonical_url,
      arxiv_id: f.arxiv_id, doi: f.doi, openreview_id: f.openreview_id, notes: f.notes, tags: splitTags(f.tags),
      artifacts: (f.artifacts || []).filter(a => a.url || a.local_path).map(a => ({ kind: a.kind, url: a.url, local_path: a.local_path })),
      rel: score(f.scores.rel), cred: score(f.scores.cred), qual: score(f.scores.qual), reimpl: score(f.scores.reimpl),
      proposed_rel: score(f.proposed.rel), proposed_cred: score(f.proposed.cred), proposed_qual: score(f.proposed.qual), proposed_reimpl: score(f.proposed.reimpl),
      proposed_reason: f.proposed_reason
    };
    if (f.id) payload.id = f.id;
    Object.keys(payload).forEach(k => { if (payload[k] === undefined) delete payload[k]; });
    return payload;
  }

  async function savePaper(goNext = false) {
    if (!state.form || !state.form.title.trim()) { toast('Title is required', true); return null; }
    const buttons = [...document.querySelectorAll('[data-action="save-paper"], [data-action="save-next"]')];
    buttons.forEach(b => { b.disabled = true; });
    try {
      const payload = formPayload();
      if (goNext && payload.state === 'unreviewed') payload.state = 'reviewed';
      const data = await api('/api/papers', { method: 'POST', body: payload });
      const paper = data && data.paper ? data.paper : data;
      toast(data && data.duplicate ? `Saved; duplicate candidate ${data.duplicate.id || ''}` : 'Paper saved');
      if (paper && paper.admission !== 'approved') { state.form = null; navigate('inbox', paper.id); return paper; }
      if (goNext) {
        const next = await api('/api/papers?q=state%3Aunreviewed&facets=%7B%7D&limit=100&offset=0');
        const rows = Array.isArray(next.papers) ? next.papers : [];
        const nextPaper = rows.find(row => !paper || String(row.id) !== String(paper.id));
        if (nextPaper) { state.form = null; navigate('add', nextPaper.id); }
        else { state.form = null; state.papers = []; navigate('library'); loadPapers(); }
      } else {
        state.form = null;
        state.papers = [];
        state.selectedDetail = null;
        navigate('library', paper && paper.id ? paper.id : null);
        loadPapers();
      }
      return paper;
    } catch (error) {
      state.formError = getError(error);
      render();
      toast(state.formError, true);
      return null;
    } finally { buttons.forEach(b => { b.disabled = false; }); }
  }

  async function acceptDraft() {
    if (!state.form) return;
    SCORE_KEYS.forEach(key => { if (state.form.proposed[key] != null) state.form.scores[key] = state.form.proposed[key]; });
    render();
    toast('Scores filled in; save to keep them');
  }

  function selectPaper(id) {
    state.selectedId = id;
    loadPaper(id);
    render();
  }

  function setView(view) {
    state.view = (view + VIEW_NAMES.length) % VIEW_NAMES.length;
    try { localStorage.setItem('corpus.view', String(state.view)); } catch (_) {}
    render();
  }

  function toggleFacet(key, value, checked) {
    const values = state.facetFilters[key] || [];
    state.facetFilters[key] = checked ? [...new Set([...values, String(value)])] : values.filter(v => String(v) !== String(value));
    state.offset = 0;
    loadPapers();
  }

  function clearFacets() {
    FACET_KEYS.forEach(key => { state.facetFilters[key] = []; });
    Object.keys(state.floors).forEach(key => { state.floors[key] = null; });
    state.offset = 0;
    loadPapers();
  }

  function onQuery(value) {
    state.q = value;
    // Typing a sort: directive takes over from a clicked column header.
    if (/(^|[\s(])sort:\S/.test(value)) setSortChoice('');
    state.offset = 0;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(loadPapers, 170);
  }

  async function runSql(save = false) {
    const sql = state.sql.text.trim();
    if (!sql) { toast('Enter a SELECT statement', true); return; }
    state.sql.loading = true;
    state.sql.error = '';
    render();
    try {
      const data = await api('/api/sql', { method: 'POST', body: { sql } });
      state.sql.result = data || { columns: [], rows: [] };
      if (save) {
        const name = state.sql.smartName.trim();
        if (!name) { toast('Add a smart-list name before saving', true); }
        else {
          await api('/api/smart-lists', { method: 'POST', body: { name, query: sql, kind: 'sql' } });
          state.smartListsLoaded = false;
          await loadSmartLists();
          toast('SQL saved as smart list');
        }
      }
    } catch (error) { state.sql.error = getError(error); state.sql.result = null; }
    finally { state.sql.loading = false; render(); }
  }

  // Export presets choose what each BibTeX entry contains; style choices
  // (keys, venue names, capitals…) are kept separately so a preset never
  // changes citation keys that a manuscript already uses.
  function exportDefaults() {
    return { topics: null, format: 'bibtex', sort: 'author', more: false,
      include: { ...EXPORT_PRESETS.standard.include },
      bibtex: { url: 'best', keys: 'stored', venue: 'full', authors: 0, protect: 'smart', accents: 'unicode', preprints: 'article' } };
  }
  function mergeExportSettings(saved) {
    const base = exportDefaults();
    if (!saved || typeof saved !== 'object') return base;
    return { ...base, ...saved, topics: Array.isArray(saved.topics) ? saved.topics.map(String) : null,
      include: { ...base.include, ...(saved.include || {}) }, bibtex: { ...base.bibtex, ...(saved.bibtex || {}) } };
  }
  function exportPreset(settings) {
    return Object.keys(EXPORT_PRESETS).find(name => {
      const preset = EXPORT_PRESETS[name];
      return preset.url === settings.bibtex.url && Object.entries(preset.include).every(([key, value]) => Boolean(settings.include[key]) === value);
    }) || 'custom';
  }
  function exportTopicSelected(id) {
    const topics = state.export.settings.topics;
    return topics == null || topics.includes(id);
  }
  function exportTopicPapers() {
    return state.export.papers.filter(paper => paper.topics.some(exportTopicSelected));
  }
  function exportIncludedIds() {
    return exportTopicPapers().filter(paper => !state.export.excluded.has(paper.id)).map(paper => paper.id);
  }
  async function loadExportPage() {
    const e = state.export;
    if (e.listLoading) return;
    e.listLoading = true; e.listError = ''; render();
    try {
      const data = await api('/api/export/papers');
      e.papers = Array.isArray(data.papers) ? data.papers : [];
      e.excluded = new Set(Array.isArray(data.excluded) ? data.excluded : []);
      if (!e.listLoaded) e.settings = mergeExportSettings(data.settings);
      e.listLoaded = true;
    } catch (error) { e.listError = getError(error); }
    finally { e.listLoading = false; render(); }
    if (!e.listError) runExport();
  }
  function changeExport(update) {
    update(state.export.settings);
    window.clearTimeout(exportSaveTimer);
    const settings = JSON.parse(JSON.stringify(state.export.settings));
    exportSaveTimer = window.setTimeout(() => api('/api/export/settings', { method: 'PUT', body: { settings } }).catch(error => toast(`Export settings not saved: ${getError(error)}`, true)), 400);
    scheduleExport();
  }
  async function setExcluded(ids, excluded) {
    const e = state.export;
    if (!ids.length) return;
    const before = new Set(e.excluded);
    ids.forEach(id => { if (excluded) e.excluded.add(id); else e.excluded.delete(id); });
    scheduleExport();
    try { await api('/api/export/exclusions', { method: 'POST', body: { ids, excluded } }); }
    catch (error) { e.excluded = before; toast(`Not saved: ${getError(error)}`, true); scheduleExport(); }
  }
  function scheduleExport() {
    window.clearTimeout(exportTimer);
    render();
    exportTimer = window.setTimeout(runExport, 120);
  }
  let exportRequest = 0;
  async function runExport() {
    if (state.screen !== 'export' || (state.config.auth_required && !state.session)) return;
    const e = state.export;
    if (!e.listLoaded) { loadExportPage(); return; }
    const requestId = ++exportRequest;
    e.loading = true; e.error = ''; render();
    try {
      const settings = e.settings;
      const body = { scope: 'selection', ids: exportIncludedIds(), format: settings.format, include: settings.include, bibtex: settings.bibtex, sort: settings.sort };
      const data = await api('/api/export', { method: 'POST', body });
      if (requestId !== exportRequest) return;
      e.preview = text(data.text);
      e.filename = data.filename || `corpus.${settings.format === 'bibtex' ? 'bib' : settings.format}`;
      e.mime = data.mime || 'text/plain;charset=utf-8';
      e.count = Number(data.count || 0);
    } catch (error) { if (requestId === exportRequest) { e.error = getError(error); e.preview = ''; } }
    finally { if (requestId === exportRequest) { e.loading = false; render(); } }
  }
  async function copyExport() {
    try { await copyText(state.export.preview || ''); toast('Export copied'); }
    catch (error) { toast(getError(error), true); }
  }
  async function copyText(value) {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(value);
    else {
      const input = h('textarea', { value });
      input.style.position = 'fixed'; input.style.opacity = '0'; document.body.appendChild(input); input.select(); document.execCommand('copy'); input.remove();
    }
  }
  function bibtexForPaper(paper) {
    const key = paper.bibtex_key || paper.id || 'paper';
    const author = Array.isArray(paper.authors) ? paper.authors.join(' and ') : text(paper.authors);
    // Same rules as the server export: cite the published version, keep the eprint.
    const proceedings = ['conference', 'other'].includes(paper.venue_class);
    const venue = paper.venue_class === 'preprint' && paper.arxiv_id ? `arXiv preprint arXiv:${paper.arxiv_id}` : paper.venue;
    const fields = [
      ['title', text(paper.title)], ['author', author], [proceedings ? 'booktitle' : 'journal', venue], ['year', paper.year],
      ['doi', paper.doi], ['eprint', paper.arxiv_id], ['archiveprefix', paper.arxiv_id ? 'arXiv' : ''], ['url', paper.canonical_url]
    ].filter(([, value]) => value != null && value !== '');
    return `@${proceedings ? 'inproceedings' : 'article'}{${key},\n${fields.map(([name, value]) => `  ${name} = {${value}}`).join(',\n')}\n}`;
  }
  async function copyPaperBibtex(paper) {
    try { await copyText(bibtexForPaper(paper)); toast('BibTeX copied'); }
    catch (error) { toast(getError(error), true); }
  }
  function downloadExport() {
    const blob = new Blob([state.export.preview || ''], { type: state.export.mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = h('a', { href: url, download: state.export.filename || 'corpus-export.txt' });
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function openPdf(paper) {
    const detail = paper || state.selectedDetail;
    const artifacts = detail && Array.isArray(detail.artifacts) ? detail.artifacts : [];
    const pdf = artifacts.find(a => String(a.kind).toLowerCase() === 'pdf');
    if (!pdf) { toast('No PDF artifact is available', true); return; }
    const target = pdf.local_path ? `/api/artifacts/${encodeURIComponent(pdf.id || detail.id)}/file` : pdf.url;
    if (!target) { toast('PDF artifact has no URL', true); return; }
    window.open(target, '_blank', 'noopener');
  }

  function openCanonical(paper) {
    const target = paper && (paper.canonical_url || paper.url);
    if (!target) { toast('This paper has no canonical URL', true); return; }
    window.open(target, '_blank', 'noopener');
  }

  async function queueArtifact(artifactId, retry = false) {
    if (!artifactId) return;
    try {
      const endpoint = retry ? 'retry' : 'cache';
      const result = await api(`/api/artifacts/${encodeURIComponent(artifactId)}/${endpoint}`, { method: 'POST' });
      toast(result && result.queued === false ? 'PDF was not queued' : (retry ? 'PDF retry queued' : 'PDF cache queued'));
      if (state.selectedId) loadPaper(state.selectedId);
      if (state.screen === 'stats') { state.stats = null; loadStats(); }
    } catch (error) { toast(getError(error), true); }
  }

  function updateStarred(paper) {
    if (!paper || !paper.id) return;
    api('/api/papers', { method: 'POST', body: { id: paper.id, starred: !paper.starred } }).then(data => {
      const updated = data && data.paper ? data.paper : data;
      state.selectedDetail = updated || { ...paper, starred: !paper.starred };
      const row = state.papers.find(p => String(p.id) === String(paper.id));
      if (row) row.starred = !paper.starred;
      render();
    }).catch(error => toast(getError(error), true));
  }

  const VENUE_SOURCES = { crossref: 'Crossref', dblp: 'DBLP', openalex: 'OpenAlex', semanticscholar: 'Semantic Scholar' };
  const VENUE_OUTCOMES = {
    applied: 'Published version found and applied',
    proposed: 'Possible published version found; confirm it below',
    none: 'No published version found yet',
    'rejected-before': 'Only a version you dismissed was found',
  };
  function showVenueResult(paperId, updated) {
    if (!updated) return;
    if (String(state.selectedId) === String(paperId)) state.selectedDetail = updated;
    const row = state.papers.find(p => String(p.id) === String(paperId));
    if (row) Object.assign(row, { venue: updated.venue, venue_class: updated.venue_class, year: updated.year, doi: updated.doi });
  }
  async function checkVenue(paper) {
    state.venueBusy = paper.id; render();
    try {
      const data = await api('/api/papers/venue-check', { method: 'POST', body: { id: paper.id } });
      showVenueResult(paper.id, data.paper);
      const errors = (data.errors || []).join('; ');
      if (data.status === 'error') toast(`Sources unavailable: ${errors}`, true);
      else toast(VENUE_OUTCOMES[data.status] || 'Checked');
    } catch (error) { toast(getError(error), true); }
    finally { state.venueBusy = null; render(); }
  }
  async function decideVenue(paper, proposal, action) {
    state.venueBusy = paper.id; render();
    try {
      const data = await api(`/api/venue-proposals/${encodeURIComponent(proposal.id)}`, { method: 'POST', body: { action } });
      showVenueResult(paper.id, data.paper);
      toast(action === 'apply' ? 'Published version applied' : 'Dismissed; it will not be proposed again');
    } catch (error) { toast(getError(error), true); }
    finally { state.venueBusy = null; render(); }
  }
  function renderPublication(paper) {
    if (!paper.arxiv_id) return null;
    const proposal = paper.venue_proposal, busy = state.venueBusy === paper.id;
    const note = (...children) => h('div', { class: 'soft venue-note' }, ...children);
    let body;
    if (proposal) {
      body = [
        h('div', { class: 'venue-found' }, `${proposal.venue}${proposal.year ? ` ${proposal.year}` : ''}`),
        proposal.year ? null : note(`Year not confirmed; applying keeps ${fmt(paper.year, 'the current year')}`),
        note(`Possible published version · via ${(proposal.sources || []).join(', ')}`, proposal.url ? [' · ', h('a', { href: proposal.url, target: '_blank', rel: 'noopener' }, 'record ↗')] : null),
        h('div', { class: 'detail-actions' },
          h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: () => decideVenue(paper, proposal, 'apply') }, 'APPLY'),
          h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => decideVenue(paper, proposal, 'reject') }, 'NOT THIS'))
      ];
    } else if (paper.venue_class === 'preprint') {
      body = [
        note(paper.venue_checked ? `No published version found · checked ${formatDate(paper.venue_checked)}` : 'Not checked yet'),
        paper.venue_check_error ? note(paper.venue_check_error) : null,
        h('div', { class: 'detail-actions' }, h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => checkVenue(paper) }, busy ? 'CHECKING…' : 'CHECK NOW'))
      ];
    } else {
      const source = String(paper.venue_source || '');
      const how = source === 'manual' ? 'set by you' : source.startsWith('auto:') ? `found via ${source.slice(5).split('+').map(s => VENUE_SOURCES[s] || s).join(', ')}` : 'as imported';
      body = [h('div', { class: 'venue-found' }, `${fmt(paper.venue)} ${fmt(paper.year, '')}`), note(`${how} · preprint arXiv:${paper.arxiv_id}`)];
    }
    return h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'PUBLISHED VERSION'), ...body);
  }

  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
    const days = Math.max(0, Math.floor((Date.now() - date.getTime()) / 86400000));
    if (days < 1) return 'today';
    if (days < 30) return `${days}d ago`;
    return date.toISOString().slice(0, 10);
  }
  function formatBytes(value) {
    const n = number(value);
    if (n == null) return '—';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
  }
  function artifactKinds(paper) { return Array.isArray(paper && paper.artifacts) ? paper.artifacts : []; }

  function renderHeader() {
    const alert = claude.attention();
    const screens = ['library', 'inbox', 'stats', 'add', 'export', 'topics', ...(claude.available() ? ['claude'] : [])];
    const nav = h('nav', { class: 'screen-nav', ariaLabel: 'Primary navigation' }, ...screens.map(screen => h('a', {
      href: routeUrl(screen), ariaCurrent: state.screen === screen ? 'page' : null,
      ariaLabel: screen === 'inbox' ? (state.inbox.counts.new && state.screen !== 'inbox' ? `Inbox, ${state.inbox.counts.new} new` : 'Inbox') : screen === 'claude' ? (alert ? `Claude: ${alert.label}` : 'Claude') : null,
      title: screen === 'claude' && alert ? alert.label : null,
      onclick: event => { event.preventDefault(); navigate(screen); }
    }, screen[0].toUpperCase() + screen.slice(1),
      screen === 'inbox' && state.inbox.counts.pending ? h('span', { class: 'inbox-badge', ariaHidden: true }, state.inbox.counts.pending) : null,
      screen === 'inbox' && state.screen !== 'inbox' && state.inbox.counts.new ? h('span', { class: 'inbox-new', title: `${state.inbox.counts.new} new since you last opened the Inbox` }, `+${state.inbox.counts.new}`) : null,
      screen === 'claude' && alert ? h('span', { class: 'inbox-badge claude-badge', ariaHidden: true }, alert.mark) : null)));
    const actions = state.config.auth_required ? [state.session && state.session.user && state.session.user.role === 'admin' ? h('button', { class: 'header-action', type: 'button', onclick: () => navigate('admin') }, 'ADMIN') : null, h('button', { class: 'header-action', type: 'button', onclick: () => navigate('account') }, 'ACCOUNT'), h('button', { class: 'header-action', type: 'button', onclick: logout }, 'LOG OUT')] : null;
    return h('header', { class: 'topbar' },
      h('div', { class: 'brand-block' }, h('span', { class: 'brand' }, 'Corpus')),
      nav,
      actions
    );
  }
  function renderQueryBar() {
    const query = h('div', { class: 'query-wrap' },
      h('span', { class: 'query-prompt', ariaHidden: 'true' }, '>'),
      h('input', { id: 'query-input', 'data-focus-key': 'query-input', class: 'query-input', type: 'search', value: state.q, placeholder: 'tag:reading AND rel:>7 AND pdf:"key result"', ariaLabel: 'Search query', oninput: event => onQuery(event.target.value), onkeydown: event => { if (event.key === 'Escape') { event.target.value = ''; onQuery(''); } } }),
      h('span', { class: 'query-result' }, state.loadingPapers ? 'loading…' : `${state.total} / ${state.libraryTotal || state.total} rows${state.elapsed == null ? '' : ` · ${state.elapsed} ms`}`)
    );
    return h('div', { class: 'query-toolbar' }, query,
      h('button', { id: 'share-library-button', class: 'toolbar-button', type: 'button', onclick: sharing.manage }, 'Share'),
      h('button', { class: 'toolbar-button', type: 'button', onclick: () => { state.showConsole = !state.showConsole; render(); } }, 'SQL'),
      h('button', { class: 'toolbar-button', type: 'button', onclick: () => setView(state.view + 1) }, `VIEW: ${VIEW_NAMES[state.view]}`),
      h('button', { class: 'toolbar-button', type: 'button', onclick: () => { state.showFacets = !state.showFacets; render(); }, ariaLabel: 'Toggle facet rail' }, state.showFacets ? 'FACETS' : 'NO FACETS')
    );
  }

  function renderSql() {
    const defaultSql = "select id, title, rel, reimpl from papers\nwhere rel > 7\norder by reimpl desc;";
    if (!state.showConsole) return null;
    const sqlEditor = h('textarea', { id: 'sql-editor', 'data-focus-key': 'sql-editor', class: 'sql-editor', spellcheck: 'false', placeholder: defaultSql, value: state.sql.text, ariaLabel: 'SQL console', oninput: event => { state.sql.text = event.target.value; }, onkeydown: event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); runSql(Boolean(event.shiftKey)); } } });
    const controls = h('div', { class: 'sql-actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => runSql(false), disabled: state.sql.loading }, state.sql.loading ? 'RUNNING…' : 'RUN ⏎'),
      h('input', { id: 'sql-smart-name', 'data-focus-key': 'sql-smart-name', class: 'input', value: state.sql.smartName, placeholder: 'smart list name', ariaLabel: 'Smart list name', oninput: event => { state.sql.smartName = event.target.value; } }),
      h('button', { class: 'btn', type: 'button', onclick: () => runSql(true), disabled: state.sql.loading }, 'RUN + SAVE')
    );
    const wrap = h('div', { class: 'sql-console' }, sqlEditor, controls);
    const result = state.sql.result ? renderSqlResult(state.sql.result) : null;
    if (state.sql.error) wrap.appendChild(h('div', { class: 'status-line error-text' }, state.sql.error));
    return h('div', null, wrap, result);
  }
  function renderSqlResult(result) {
    const columns = Array.isArray(result.columns) ? result.columns : [];
    const rows = Array.isArray(result.rows) ? result.rows : [];
    const table = h('table', { class: 'data-table' },
      h('thead', null, h('tr', null, ...columns.map(column => h('th', null, column)))),
      h('tbody', null, ...rows.map(row => h('tr', null, ...columns.map(column => h('td', null, fmt(row && row[column], ''))))))
    );
    return h('div', { class: 'sql-result', 'data-scroll-key': 'sql-result' }, h('div', { class: 'sql-meta' }, `${rows.length} rows${result.elapsed_ms == null ? '' : ` · ${result.elapsed_ms} ms`}${result.truncated ? ' · truncated' : ''}`), table);
  }

  function facetRows(source, key) {
    const raw = source && source[key];
    if (!Array.isArray(raw)) return [];
    return raw.map(item => typeof item === 'object' && item !== null ? { value: item.value == null ? item.label : item.value, count: item.count } : { value: item, count: null }).filter(item => item.value != null);
  }
  function renderFacets() {
    const shared = sharing.navigation();
    if (!state.showFacets) return h('aside', { class: 'facet-rail' }, shared);
    const sections = [
      ['field', 'TOPICS'], ['state', 'STATUS'], ['has', 'ARTIFACTS'], ['venue_class', 'VENUE'], ['year', 'YEAR']
    ].map(([key, title]) => {
      const countOf = (source, value) => Number((facetRows(source, key).find(row => String(row.value) === String(value)) || {}).count) || 0;
      const values = key === 'field' ? (state.config.fields || []).map(field => field.id) : [...facetRows(state.facetUniverse, key).map(row => row.value), ...(state.facetFilters[key] || [])];
      const rows = [...new Map(values.map(value => [String(value), value])).values()].map(value => ({ value, count: countOf(state.facetTotals, value), visibleCount: countOf(state.resultFacets, value) }));
      if (!rows.length) return null;
      return h('section', { class: 'facet-section' }, h('div', { class: 'facet-title' }, title), ...rows.map(row => {
        const checked = (state.facetFilters[key] || []).some(value => String(value) === String(row.value));
        // A section's count ignores its own ticks. Options with nothing in the current results grey out
        // instead of disappearing; when the other ticks narrow an option, show how many of its papers remain.
        const unavailable = row.visibleCount === 0;
        const partial = !unavailable && row.visibleCount !== row.count;
        const title = unavailable ? (row.count ? `None in the current results; ${row.count} with the other filters` : 'No matching papers') : partial ? `${row.visibleCount} of ${row.count} papers match the current filters` : '';
        return h('label', { class: `facet-option${unavailable ? ' facet-option-empty' : ''}`, title },
          h('input', { type: 'checkbox', checked, onchange: event => toggleFacet(key, row.value, event.target.checked) }),
          h('span', { class: 'facet-label' }, key === 'field' ? projectName(row.value) : row.value),
          h('span', { class: 'facet-count' }, partial ? `${row.visibleCount} / ${row.count}` : row.count)
        );
      }));
    });
    const floorSection = h('section', { class: 'facet-section' }, h('div', { class: 'facet-title' }, 'SCORE FLOORS'), ...SCORE_KEYS.map(key => {
      const value = state.floors[key] == null ? 0 : state.floors[key];
      return h('div', { class: 'slider-row' }, h('label', { for: `floor-${key}` }, key), h('input', { id: `floor-${key}`, type: 'range', min: 0, max: 10, step: 1, value, style: { background: `linear-gradient(to right, var(--accent) 0%, var(--accent) ${value * 10}%, var(--neutral-300) ${value * 10}%, var(--neutral-300) 100%)` }, ariaLabel: `${key} score floor`, oninput: event => { state.floors[key] = Number(event.target.value) || null; event.target.style.background = `linear-gradient(to right, var(--accent) 0%, var(--accent) ${Number(event.target.value) * 10}%, var(--neutral-300) ${Number(event.target.value) * 10}%, var(--neutral-300) 100%)`; }, onchange: () => { state.offset = 0; loadPapers(); } }), h('span', { class: 'slider-value' }, value || '—'));
    }));
    return h('aside', { class: 'facet-rail' }, shared, ...sections, floorSection, h('button', { class: 'btn facet-clear', type: 'button', onclick: clearFacets }, 'CLEAR FACETS'));
  }

  function scoreCell(value, withBars) {
    const n = score(value);
    if (!withBars) return h('span', { class: `score-value ${scoreClass(n)}` }, scoreLabel(n));
    return h('span', { class: `score-value ${scoreClass(n)}` }, h('span', { class: 'score-bar', ariaHidden: 'true' }, h('i', { class: n != null && n <= 5 ? 'low' : '', style: { width: n == null ? '0%' : `${n * 10}%` } })), scoreLabel(n));
  }
  function setSortChoice(value) {
    state.sortChoice = value;
    try { if (value) localStorage.setItem('corpus.sort', value); else localStorage.removeItem('corpus.sort'); } catch (_) {}
  }
  function sortByColumn(name) {
    const active = String(state.sort || '').replace(/^[+-]/, '') === name;
    const descending = active ? !state.sortDesc : SORT_DESC_FIRST.has(name);
    setSortChoice(`${descending ? '-' : '+'}${name}`);
    state.offset = 0;
    loadPapers();
  }
  function renderTable() {
    const withBars = state.view === 1;
    const ledger = state.view === 2;
    const activeSort = String(state.sort || '').replace(/^[+-]/, '');
    const headCell = (label, className, sortName, title) => {
      const active = activeSort === sortName;
      const arrow = active ? (state.sortDesc ? '▼' : '▲') : '';
      return h('div', { class: `table-cell ${className} sortable${active ? ' sorted' : ''}`, role: 'columnheader', 'aria-sort': active ? (state.sortDesc ? 'descending' : 'ascending') : 'none' },
        h('button', { class: 'sort-button', type: 'button', 'data-focus-key': `sort-${sortName}`, title: `Sort by ${title}`, onclick: () => sortByColumn(sortName) }, h('span', { class: 'sort-label' }, label), h('span', { class: 'sort-arrow', ariaHidden: 'true' }, arrow)));
    };
    const head = h('div', { class: 'table-head', role: 'row' }, headCell('★', 'gutter', 'flag', 'starred, then unreviewed'), headCell('TITLE / AUTHORS', 'title', 'title', 'title'), headCell('VENUE', 'venue', 'venue', 'venue'), headCell('YR', 'year', 'year', 'year'), ...SCORE_KEYS.map(key => headCell(key.toUpperCase(), 'score', key, key)), headCell('ART', 'artifacts', 'art', 'artifacts (PDF, then source code)'), headCell('ADDED', 'added', 'added', 'date added'));
    const body = state.papers.length ? state.papers.map((paper, index) => {
      const artifacts = artifactKinds(paper);
      const hasCode = artifacts.some(a => String(a.kind).toLowerCase() === 'code');
      const flag = paper.starred ? '★' : paper.state === 'unreviewed' ? '○' : '';
      const flagLabel = paper.starred ? 'Starred' : paper.state === 'unreviewed' ? 'Unreviewed: not yet marked as reviewed' : '';
      const rowClass = `paper-row${state.selectedId != null && String(state.selectedId) === String(paper.id) ? ' selected' : ''}${ledger ? ' zebra' : ''}`;
      return h('div', { class: rowClass, role: 'row', tabIndex: 0, ariaSelected: state.selectedId != null && String(state.selectedId) === String(paper.id), onclick: () => selectPaper(paper.id), onkeydown: event => { if (event.key === 'Enter') { event.preventDefault(); if (event.shiftKey) openPdf(state.selectedDetail || paper); else openCanonical(state.selectedDetail || paper); } } },
        h('div', { class: 'table-cell gutter', title: flagLabel, ariaLabel: flagLabel || null }, flag),
        h('div', { class: 'table-cell title' }, h('span', { class: 'title-text', title: paper.title }, fmt(paper.title)), h('span', { class: 'authors' }, authorsToText(paper.authors))),
        h('div', { class: 'table-cell venue', title: paper.venue || '' }, fmt(paper.venue)),
        h('div', { class: 'table-cell year' }, fmt(paper.year)),
        ...SCORE_KEYS.map(key => h('div', { class: 'table-cell score', style: withBars ? null : scoreHeat(paper[key]) }, scoreCell(paper[key], withBars))),
        h('div', { class: 'table-cell artifacts' }, artifacts.some(a => String(a.kind).toLowerCase() === 'pdf') ? h('span', { class: 'artifact-badge' }, 'PDF') : null, hasCode ? h('span', { class: 'artifact-badge code' }, 'SRC') : null),
        h('div', { class: 'table-cell added' }, formatDate(paper.added || paper.date_added))
      );
    }) : [h('div', { class: 'empty' }, state.loadingPapers ? 'Loading papers…' : state.queryError ? 'Previous results retained.' : 'No papers match this query.')];
    const page = h('div', { class: 'pagination' },
      h('button', { class: 'icon-button', type: 'button', ariaLabel: 'Previous page', disabled: state.offset <= 0, onclick: () => { state.offset = Math.max(0, state.offset - state.limit); loadPapers(); } }, '‹'),
      h('span', null, `${state.total ? state.offset + 1 : 0}–${Math.min(state.offset + state.limit, state.total)} / ${state.total}`),
      h('button', { class: 'icon-button', type: 'button', ariaLabel: 'Next page', disabled: state.offset + state.limit >= state.total, onclick: () => { state.offset += state.limit; loadPapers(); } }, '›')
    );
    return h('main', { class: `table-region ${withBars ? 'bars-view' : ''} ${ledger ? 'ledger-view' : ''}` }, h('div', { class: 'table-scroll', 'data-scroll-key': 'table-scroll' }, h('div', { class: 'paper-table', role: 'table', ariaLabel: 'Paper library' }, head, ...body)), h('div', { class: 'table-footer' }, h('span', null, `sort: ${String(state.sort || 'added').replace(/^[+-]/, '')} ${state.sortDesc ? '↓' : '↑'}`), h('span', null, '○ unreviewed · ★ starred · j/k move · ⏎ open · ⇧⏎ PDF · ⌘k palette'), page, h('span', { class: 'push' }, VIEW_NOTES[state.view])));
  }

  function sanitizeHighlightedHTML(value) {
    const source = String(value || '');
    const wrapper = document.createElement('div');
    const parser = new DOMParser();
    const parsed = parser.parseFromString(`<div>${source}</div>`, 'text/html').body.firstElementChild;
    if (!parsed) return wrapper;
    (function walk(from, to) {
      [...from.childNodes].forEach(child => {
        if (child.nodeType === Node.TEXT_NODE) to.appendChild(document.createTextNode(child.nodeValue));
        else if (child.nodeType === Node.ELEMENT_NODE) {
          const mark = child.tagName.toLowerCase() === 'mark' ? document.createElement('mark') : null;
          if (mark) { mark.textContent = child.textContent || ''; to.appendChild(mark); }
          else walk(child, to);
        }
      });
    })(parsed, wrapper);
    return wrapper;
  }
  function sanitizeNotesHTML(value) {
    const wrapper = document.createElement('div');
    const parsed = new DOMParser().parseFromString(`<div>${String(value || '')}</div>`, 'text/html').body.firstElementChild;
    const allowed = new Set(['p', 'em', 'strong', 'code', 'pre', 'ul', 'ol', 'li', 'a', 'br']);
    if (!parsed) return wrapper;
    (function walk(from, to) {
      [...from.childNodes].forEach(child => {
        if (child.nodeType === Node.TEXT_NODE) to.appendChild(document.createTextNode(child.nodeValue));
        else if (child.nodeType === Node.ELEMENT_NODE) {
          const name = child.tagName.toLowerCase();
          if (!allowed.has(name)) { walk(child, to); return; }
          const out = document.createElement(name);
          if (name === 'a') {
            const href = child.getAttribute('href') || '';
            if (/^https?:\/\//i.test(href)) { out.setAttribute('href', href); out.setAttribute('target', '_blank'); out.setAttribute('rel', 'noopener'); }
          }
          to.appendChild(out); walk(child, out);
        }
      });
    })(parsed, wrapper);
    return wrapper;
  }

  function renderDetail() {
    const paper = state.selectedDetail;
    if (!state.showDetail) return null;
    if (!paper) return h('aside', { class: 'detail-pane', 'data-scroll-key': 'detail-pane' }, h('div', { class: 'empty' }, state.selectedLoading ? 'Loading paper…' : 'Select a paper to inspect it.'));
    const artifacts = artifactKinds(paper);
    const proposed = SCORE_KEYS.map(key => score(paper[`proposed_${key}`]));
    const proposedText = proposed.some(v => v != null) ? proposed.map(v => scoreLabel(v)).join('/') : '—';
    // Scores that still match Claude's latest review are Claude's; any other set score was changed by hand.
    const fromClaude = (paper.proposed_reason || '').startsWith('Claude · ');
    const scored = SCORE_KEYS.filter(key => score(paper[key]) != null);
    const byHand = scored.filter(key => !fromClaude || score(paper[key]) !== score(paper[`proposed_${key}`]));
    const scoreSource = !scored.length ? 'not yet scored' : !byHand.length ? 'scored by Claude' : byHand.length === scored.length ? 'scored by me' : `${byHand.map(key => SCORE_LABELS[key]).join(', ')} set by me, the rest by Claude`;
    const scoreRows = SCORE_KEYS.map(key => {
      const n = score(paper[key]);
      return h('div', { class: 'detail-score-row' }, h('span', { class: 'detail-score-label' }, SCORE_LABELS[key]), h('span', { class: 'detail-score-track' }, h('i', { style: { width: n == null ? '0%' : `${n * 10}%` } })), h('span', { class: 'detail-score-value' }, scoreLabel(n), n == null ? '' : '/10'));
    });
    const hitNodes = Array.isArray(paper.pdf_hits) && paper.pdf_hits.length ? paper.pdf_hits.map(hit => h('div', { class: 'pdf-hit' }, `p.${fmt(hit.page, '?')} — `, sanitizeHighlightedHTML(hit.snippet))) : [h('div', { class: 'soft' }, 'No PDF full-text hits for this query.')];
    const prov = Array.isArray(paper.provenance) && paper.provenance.length ? paper.provenance.map(item => h('div', null, `${fmt(item.agent, 'agent')} · run ${fmt(item.run_id, '—')}${item.status ? ` · ${item.status}` : ''}${item.query ? ` · ${item.query}` : ''}${item.similarity == null ? '' : ` · dedupe similarity ${item.similarity}`}${item.reason ? ` · ${item.reason}` : ''}`)) : [h('div', null, 'No ingest provenance recorded.')];
    const artifactLinks = artifacts.length ? artifacts.map((artifact, index) => {
      const isCached = Boolean(artifact.local_path);
      const target = isCached ? `/api/artifacts/${encodeURIComponent(artifact.id || paper.id)}/file` : artifact.url;
      const link = target ? h('a', { class: 'artifact-link', href: target, target: '_blank', rel: 'noopener', download: isCached ? '' : null }, `${artifact.kind || 'artifact'}${artifact.fetch_status === 'failed' ? ' !' : ''} ↗`) : h('span', { class: 'artifact-link' }, artifact.kind || `artifact ${index + 1}`);
      const canQueue = String(artifact.kind).toLowerCase() === 'pdf' && !isCached && artifact.id && ['linked', 'failed'].includes(String(artifact.fetch_status || 'linked'));
      const status = artifact.fetch_status === 'pending' ? ' · queued' : artifact.fetch_status === 'fetching' ? ' · fetching' : artifact.fetch_status === 'failed' ? ' !' : '';
      const statusLink = target && status ? h('span', { class: 'soft', style: { font: '9px var(--mono)' } }, status) : null;
      return h('span', { class: 'artifact-entry' }, link, statusLink, canQueue ? h('button', { class: 'btn', type: 'button', onclick: () => queueArtifact(artifact.id, artifact.fetch_status === 'failed') }, artifact.fetch_status === 'failed' ? 'RETRY' : 'CACHE') : null);
    }) : [h('span', { class: 'soft' }, 'No artifacts')];
    const paperLinks = [];
    if (paper.canonical_url) paperLinks.push(h('a', { class: 'artifact-link', href: paper.canonical_url, target: '_blank', rel: 'noopener' }, paper.arxiv_id ? 'abs page ↗' : 'paper ↗'));
    paperLinks.push(h('button', { class: 'artifact-link', type: 'button', onclick: () => copyPaperBibtex(paper) }, 'bibtex'));
    const noteNode = paper.notes_html ? sanitizeNotesHTML(paper.notes_html) : paper.notes ? document.createTextNode(paper.notes) : h('span', { class: 'soft' }, 'No note');
    return h('aside', { class: 'detail-pane', 'data-scroll-key': 'detail-pane' },
      h('div', { class: 'detail-header' }, h('div', { class: 'detail-id' }, h('span', null, fmt(paper.arxiv_id || paper.doi || paper.openreview_id || paper.id)), h('span', null, (paper.projects || [paper.field]).map(id => projectName(id)))), h('div', { class: 'detail-title' }, fmt(paper.title)), h('div', { class: 'detail-meta' }, `${authorsToText(paper.authors)} · ${fmt(paper.venue)} ${fmt(paper.year, '')}`), h('div', { class: 'detail-actions' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => navigate('add', paper.id) }, 'EDIT'), h('button', { class: 'btn', type: 'button', onclick: () => updateStarred(paper) }, paper.starred ? 'UNSTAR' : 'STAR'), h('button', { class: 'btn', type: 'button', onclick: () => openPdf(paper) }, 'PDF'), h('button', { class: 'btn', type: 'button', onclick: () => deletePaper(paper) }, 'REMOVE'))),
      renderPublication(paper),
      renderClaude(paper),
      h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'ABSTRACT'), h('div', { class: 'detail-abstract' }, paper.abstract || h('span', { class: 'soft' }, 'No abstract'))),
      h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'SCORES'), ...scoreRows, h('div', { class: 'soft', style: { marginTop: '3px', font: '9.5px var(--mono)' } }, `${scoreSource}${byHand.length || !fromClaude ? ` · ${fromClaude ? 'Claude' : 'suggested'} ${proposedText}` : ''}${paper.proposed_reason ? ` · ${paper.proposed_reason}` : ''}`)),
      h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'ARTIFACTS'), h('div', { class: 'artifact-list' }, paperLinks, artifactLinks)),
      h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'MY NOTE'), h('div', { class: 'detail-note' }, noteNode)),
      h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'PDF FULL-TEXT HITS'), ...hitNodes),
      h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'TAGS'), h('div', { class: 'tag-list' }, Array.isArray(paper.tags) && paper.tags.length ? paper.tags.map(tag => h('span', { class: 'tag' }, tag)) : h('span', { class: 'soft' }, 'No tags'))),
      h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'PROVENANCE'), h('div', { class: 'provenance' }, ...prov))
    );
  }

  function renderLibrary() {
    const classes = ['library-layout'];
    const showRail = state.showFacets || sharing.hasReceived();
    if (!showRail) classes.push('no-facets');
    if (!state.showDetail) classes.push('no-detail');
    return h('div', { class: 'screen' }, renderQueryBar(), sharing.navigation(true), renderSql(), state.queryError ? h('div', { class: 'notice' }, state.queryError) : null, h('div', { class: classes.join(' ') }, showRail ? renderFacets() : null, renderTable(), renderDetail()));
  }

  function renderAssessmentForm(paper) {
    const inbox = state.inbox, editor = inbox.editor;
    if (!editor || editor.paperId !== paper.id) return null;
    const select = (name, label, choices) => h('div', { class: 'form-line' }, h('label', { class: 'form-label', for: `assessment-${name}` }, label),
      h('select', { id: `assessment-${name}`, class: 'form-control select', required: true, value: editor[name], onchange: event => { editor[name] = event.target.value; } },
        h('option', { value: '', selected: !editor[name] }, 'Choose…'), ...choices.map(([value, caption]) => h('option', { value, selected: editor[name] === value }, caption))));
    const area = (name, label, required = false, maximum = 3000) => h('div', { class: 'form-line' }, h('label', { class: 'form-label', for: `assessment-${name}` }, label),
      h('textarea', { id: `assessment-${name}`, class: 'form-control textarea', rows: 3, required, maxlength: maximum, value: editor[name], oninput: event => { editor[name] = event.target.value; } }));
    const full = editor.stage === 'full_text', page = inbox.textPage;
    return h('form', { class: 'review-form', onsubmit: saveAssessment },
      h('div', { class: 'form-kicker' }, h('strong', null, full ? 'FULL-TEXT ASSESSMENT' : 'ABSTRACT ASSESSMENT')),
      h('p', { class: 'review-form-hint' }, full ? 'Record the inspected sections. The abstract assessment is preserved.' : 'Use the abstract only; leave missing details unknown.'),
      h('div', { class: 'review-selects' },
        select('priority', 'Relevance', [['high','High'],['medium','Medium'],['low','Low'],['exclude','Exclude']]),
        select('role', 'Role', [['model','Model to investigate'],['evaluation','Evaluation evidence'],['supporting','Supporting work'],['adjacent','Adjacent']]),
        select('confidence', 'Confidence', [['high','High'],['moderate','Moderate'],['low','Low']])),
      area('explanation', 'Why it fits', true, 5000),
      area('limitation', 'Limitations'),
      h('div', { class: 'form-line' }, h('label', { class: 'form-label', for: 'assessment-version' }, 'Version'), h('input', { id: 'assessment-version', class: 'form-control', value: editor.version, maxlength: 200, readonly: full, placeholder: 'v2, published version, or unknown', oninput: event => { editor.version = event.target.value; } })),
      full ? null : area('questions', 'Open questions'),
      full ? area('sections', 'Sections checked', true) : null,
      full && page ? h('div', { class: 'review-reader' },
        h('div', { class: 'review-page-controls' }, h('button', { class: 'btn', type: 'button', disabled: page.page <= 1, onclick: () => loadReviewPage(page.page - 1) }, 'PREVIOUS PAGE'), h('span', null, `PDF page ${page.page} / ${page.pages}`), h('button', { class: 'btn', type: 'button', disabled: page.page >= page.pages, onclick: () => loadReviewPage(page.page + 1) }, 'NEXT PAGE'), h('a', { href: `/api/artifacts/${page.artifact_id}/file#page=${page.page}`, target: '_blank', rel: 'noopener' }, 'OPEN PDF ↗')),
        h('pre', { class: 'review-page-text' }, page.text || 'No text on this page.'),
        area('quote', 'Page passage', true)) : full ? h('p', { class: 'review-form-hint' }, 'Loading PDF text…') : null,
      h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', type: 'submit', disabled: inbox.busy || (full && !page) }, 'SAVE ASSESSMENT'), h('button', { class: 'btn', type: 'button', disabled: inbox.busy, onclick: () => { inbox.editor = null; inbox.textPage = null; render(); } }, 'CANCEL')));
  }

  function assessorLabel(assessor) {
    if (assessor === 'owner') return 'You';
    if (assessor === 'automatic-topic-match-v1') return 'Keyword match (retired)';
    if (assessor.startsWith('ai:')) return 'Claude · ' + assessor.split(':')[1];
    return 'Agent · ' + assessor;
  }

  function claudeStatus(job) {
    if (!job) return '';
    const label = { queued: 'waiting in the Claude queue', running: 'Claude is reading this paper…', complete: 'review ready', superseded: 'paper or topics changed; queued again', failed: job.attempts >= 3 ? 'review failed; retry available' : 'review failed; retrying later' }[job.status] || job.status;
    return label + (job.error && job.status !== 'complete' ? ` · ${job.error}` : '');
  }

  function renderClaude(paper) {
    const review = paper.review || {}, claude = review.claude, job = review.ai;
    const configured = state.config.ai_review && state.config.ai_review.enabled;
    if (!claude && !configured) return null;
    const refresh = configured && paper.admission !== 'dismissed' && (!job || !['queued', 'running'].includes(job.status) || job.attempts >= 3)
      ? h('button', { class: 'btn', type: 'button', disabled: state.inbox.busy, onclick: () => requestAiReview(paper) }, claude ? 'REVIEW AGAIN' : 'REVIEW NOW') : null;
    if (!claude) return h('section', { class: 'detail-section claude-review' }, h('div', { class: 'panel-title' }, 'CLAUDE REVIEW'),
      h('p', { class: 'review-hint', role: 'status' }, job ? claudeStatus(job) : paper.admission === 'approved' ? 'Not reviewed yet. Library papers are reviewed once you turn on library reviews in the Inbox.' : 'Not reviewed yet.'), refresh);
    const result = claude.result, digest = result.digest;
    const roles = { model: 'model to investigate', evaluation: 'evaluation evidence', supporting: 'supporting work', adjacent: 'adjacent' };
    const full = claude.evidence === 'full_text';
    return h('section', { class: 'detail-section claude-review' },
      h('div', { class: 'panel-title' }, 'CLAUDE REVIEW'),
      h('p', { class: 'review-hint' }, `${claude.model} · ${full ? 'full text' : 'abstract only'} · ${digest.kind} · ${formatDate(claude.created)}`),
      claude.stale ? h('p', { class: 'review-hint', role: 'status' }, `The paper or its topics changed since this review${job && job.status !== 'complete' ? ` · ${claudeStatus(job)}` : ''}.`) : null,
      h('p', { class: 'claude-tldr' }, digest.tldr),
      digest.contributions.length ? h('ul', { class: 'claude-contributions' }, ...digest.contributions.map(item => h('li', null, item))) : null,
      h('div', { class: 'claude-topics' }, ...result.topics.map(topic => h('div', { class: 'claude-topic' },
        h('div', { class: 'claude-topic-head' }, h('span', { class: 'claude-topic-name' }, topic.label || projectName(topic.topic)),
          h('span', { class: `claude-topic-score${topic.priority === 'high' ? ' review-high' : ''}` }, `${topic.relevance}/10 · ${topic.priority} · ${roles[topic.role] || topic.role} · ${topic.confidence} confidence`)),
        h('p', null, topic.explanation),
        topic.questions.length ? h('ul', { class: 'claude-questions' }, ...topic.questions.map(question => h('li', null, question))) : null))),
      result.suggested_topics.length ? h('p', { class: 'claude-suggestions' }, h('strong', null, 'Also fits: '), ...result.suggested_topics.flatMap((item, index) => [index ? ' · ' : '', `${item.label} (${item.relevance}/10): ${item.reason}`])) : null,
      h('details', { class: 'claude-more', 'data-disclosure-key': `claude:${paper.id}:${claude.id}` }, h('summary', null, 'Method, results & limits'),
        h('p', null, h('strong', null, 'Method. '), digest.method),
        h('p', null, h('strong', null, 'Results. '), digest.results),
        h('p', null, h('strong', null, 'Limitations. '), digest.limitations),
        h('p', null, h('strong', null, 'Scores. '), full ? SCORE_KEYS.filter(key => key !== 'rel').map(key => `${SCORE_LABELS[key]}: ${result.scores[key] == null ? 'unknown' : result.scores[key] + '/10'} (${result.score_reasons[key]})`).join(' · ') : 'Credibility, quality and reimplementation are scored once Claude has read the full text.'),
        ...result.evidence.map(item => h('blockquote', null, item.quote, ` (p. ${item.page})`)),
        h('p', { class: 'review-hint' }, result.limitation)),
      refresh);
  }

  function renderReviewEvidence(paper) {
    const review = paper.review || {}, assessment = review.current, abstract = review.abstract, check = review.check;
    const assessed = assessment && assessment.assessor !== 'not-assessed';
    const full = assessed && assessment.stage === 'full_text';
    const roles = { model: 'Model to investigate', evaluation: 'Evaluation evidence', supporting: 'Supporting work', adjacent: 'Adjacent' };
    const cap = value => value ? value[0].toUpperCase() + value.slice(1) : '';
    const checkLabel = { queued: 'Full text queued', preparing: 'Preparing full text', ready: 'Full text ready to inspect', unavailable: 'Full text unavailable', checked: 'Full text checked' };
    const fact = (label, value, attrs = {}) => [h('dt', null, label), h('dd', attrs, value)];
    const facts = h('dl', { class: 'review-facts' },
      fact('relevance', assessed ? `${cap(assessment.priority)} · ${roles[assessment.role]}` : 'Awaiting assessment', { class: assessed && assessment.priority === 'high' ? 'review-high' : '' }),
      fact('evidence', full ? 'Full text checked' : assessed ? 'Abstract only' : 'No assessment yet', { class: 'evidence-level' }),
      assessed ? fact('confidence', cap(assessment.confidence), { title: 'Confidence in the relevance assessment, not model quality' }) : null,
      assessed ? fact('reviewed by', assessorLabel(assessment.assessor)) : null,
      fact('version', assessment && assessment.source_version ? assessment.source_version : 'Unspecified'),
      check && !full ? fact('full text', checkLabel[check.status]) : null);
    const comparison = full && abstract ? h('details', { class: 'review-comparison', 'data-disclosure-key': `comparison:${paper.id}:${assessment.id}` },
      h('summary', null, 'Abstract comparison'),
      h('p', { class: 'abstract-assessment' }, abstract.assessor === 'not-assessed' ? 'No abstract relevance judgment was recorded before this check.' : abstract.explanation),
      abstract.limitation ? h('p', { class: 'soft' }, `Earlier limitation: ${abstract.limitation}`) : null,
      h('p', { class: 'review-change' }, abstract.assessor === 'not-assessed' ? `Full-text relevance: ${cap(assessment.priority)}.` : `Relevance: ${cap(abstract.priority)} → ${cap(assessment.priority)}. Confidence: ${cap(abstract.confidence)} → ${cap(assessment.confidence)}.`)) : null;
    const history = (review.history || []).filter(entry => entry.assessor !== 'not-assessed' && (!assessment || (entry.id !== assessment.id && (!abstract || entry.id !== abstract.id))));
    const decision = paper.last_decision;
    return h('section', { class: 'detail-section review-evidence' }, h('div', { class: 'panel-title' }, 'RELEVANCE'), facts,
      h('p', { class: 'review-explanation' }, assessed ? assessment.explanation : 'No relevance explanation supplied yet.'),
      assessment && assessment.limitation && assessed ? h('p', { class: 'review-limitation' }, h('strong', null, 'Limit: '), assessment.limitation) : null,
      assessment && assessment.questions.length ? h('div', { class: 'review-questions' }, h('strong', null, 'Questions before deciding'), h('ul', null, ...assessment.questions.map(question => h('li', null, question)))) : null,
      full ? h('details', { class: 'review-citations', 'data-disclosure-key': `citations:${paper.id}:${assessment.id}` }, h('summary', null, `Sections & citations (${assessment.evidence.length})`), h('p', null, `Sections checked: ${assessment.sections.join('; ')}`), ...assessment.evidence.map(item => h('blockquote', null,
        h('p', null, item.quote), h('a', { href: `/api/artifacts/${check.artifact_id}/file#page=${item.page}`, target: '_blank', rel: 'noopener' }, `PDF page ${item.page} ↗`)))) : null,
      check && check.error ? h('p', { class: 'review-limitation', role: 'status' }, check.error) : null,
      check && check.status === 'ready' ? h('p', { class: 'review-hint' }, 'PDF prepared; a full-text assessment has not been recorded.') : null,
      decision && decision.after_admission === 'approved' && decision.assessment_id && assessment && decision.assessment_id !== assessment.id ? h('p', { class: 'review-limitation' }, 'The assessment has changed since your approval. Your library decision is unchanged.') : null,
      comparison,
      history.length ? h('details', { class: 'review-history', 'data-disclosure-key': `history:${paper.id}` }, h('summary', null, `Assessment history (${history.length})`), ...history.map(entry => h('div', { class: 'review-history-entry' }, h('strong', null, `${fieldLabel(entry.field)} · ${entry.stage === 'abstract' ? 'Abstract' : 'Full text'} · ${formatDate(entry.created)}`), h('p', null, entry.explanation)))) : null,
      h('details', { class: 'review-criteria', 'data-disclosure-key': `criteria:${paper.id}` }, h('summary', null, 'Topic criteria'), h('p', { class: 'review-criteria-text' }, review.topic ? review.topic.relevance_criteria || review.topic.description || 'No criteria supplied. Add them in Topics.' : 'Open Topics to inspect or update the relevance criteria.')),
      paper.admission !== 'dismissed' ? h('div', { class: 'detail-actions' },
        h('button', { class: 'btn', type: 'button', disabled: state.inbox.busy, onclick: () => startAssessment('abstract') }, 'ASSESS ABSTRACT'),
        check && ['ready','checked'].includes(check.status) ? h('button', { class: 'btn', type: 'button', disabled: state.inbox.busy, onclick: () => startAssessment('full_text') }, 'RECORD FULL-TEXT CHECK') : h('button', { class: 'btn', type: 'button', disabled: state.inbox.busy || (check && ['queued','preparing'].includes(check.status)), onclick: prepareFullText }, check && check.status === 'unavailable' ? 'RETRY FULL TEXT' : 'CHECK FULL TEXT')) : null,
      renderAssessmentForm(paper));
  }

  function renderInbox() {
    const inbox = state.inbox;
    const paper = inbox.detail;
    const changeView = (key, value) => { inbox[key] = value; inbox.offset = 0; inbox.selectedId = null; inbox.filtersOpen = false; loadInbox(); };
    const views = [['pending', 'Pending'], ['later', 'Later'], ['approved', 'Approved'], ['dismissed', 'Dismissed']];
    const tabs = h('div', { class: 'inbox-tabs', ariaLabel: 'Inbox views' }, ...views.map(([value, label]) => h('button', {
      class: 'toolbar-button inbox-tab', type: 'button', 'aria-pressed': String(inbox.status === value), disabled: inbox.busy,
      onclick: () => changeView('status', value)
    }, `${label} (${inbox.counts[value] || 0})`)));
    // Short option lists read better as visible choices than as dropdowns.
    const filter = (key, title, label, choices) => h('section', { class: 'facet-section', role: 'radiogroup', ariaLabel: label },
      h('div', { class: 'facet-title' }, title),
      ...choices.map(([value, caption, count]) => h('label', { class: `facet-option${count === 0 ? ' facet-option-empty' : ''}` },
        h('input', { type: 'radio', name: `inbox-${key}`, value, checked: inbox[key] === value, onchange: () => changeView(key, value) }),
        h('span', { class: 'facet-label' }, caption),
        count == null ? null : h('span', { class: 'facet-count' }, count))));
    const topicCounts = inbox.topics || {};
    const filterCount = [inbox.field, inbox.evidence, inbox.origin].filter(Boolean).length;
    const filters = h('aside', { id: 'inbox-filters', class: 'facet-rail inbox-filter-rail', ariaLabel: 'Discovery filters' },
      filter('field', 'TOPIC', 'Inbox topic', [['', 'All topics'], ...(state.config.fields || []).map(field => [field.id, projectName(field.id), topicCounts[field.id] || 0])]),
      filter('evidence', 'EVIDENCE', 'Inbox evidence', [['','All evidence'],['unassessed','Awaiting assessment'],['abstract','Abstract only'],['ready','Ready to inspect'],['full_text','Full text checked'],['unavailable','Unavailable']]),
      filter('origin', 'DISCOVERY', 'Discovery origin', [['','All discoveries'],['existing','Existing imports'],['discovery','New discoveries']]),
      filter('sort', 'ORDER', 'Inbox order', [['relevance','Suggested relevance'],['newest','Newest first'],['oldest','Oldest first']]),
      h('button', { class: 'btn facet-clear', type: 'button', disabled: !filterCount, onclick: () => { inbox.field = ''; inbox.evidence = ''; inbox.origin = ''; inbox.offset = 0; inbox.filtersOpen = false; loadInbox(); } }, 'CLEAR FILTERS'));
    const query = h('div', { class: 'query-toolbar inbox-query-toolbar' },
      h('div', { class: 'query-wrap' }, h('span', { class: 'query-prompt', ariaHidden: true }, '>'),
        h('input', { id: 'inbox-query', class: 'query-input', type: 'search', value: inbox.q, placeholder: 'Search discoveries…', ariaLabel: 'Search inbox', oninput: event => { inbox.q = event.target.value; inbox.offset = 0; window.clearTimeout(inboxTimer); inboxTimer = window.setTimeout(loadInbox, 200); } }),
        h('span', { class: 'query-result' }, `${inbox.total} papers`)),
      h('button', { class: 'toolbar-button inbox-filter-toggle', type: 'button', ariaLabel: 'Toggle discovery filters', 'aria-expanded': String(inbox.filtersOpen), 'aria-controls': 'inbox-filters', onclick: () => { inbox.filtersOpen = !inbox.filtersOpen; render(); } }, `FILTERS${filterCount ? ` ${filterCount}` : ''}`),
      h('button', { class: 'toolbar-button', type: 'button', disabled: inbox.busy || inbox.loading, onclick: loadInbox }, 'REFRESH'));
    const rows = inbox.papers.map(item => h('button', {
      class: `paper-row inbox-item${inbox.selectedId === item.id ? ' selected' : ''}`, type: 'button', disabled: inbox.busy,
      ariaLabel: `Show ${item.title}`, 'aria-pressed': String(inbox.selectedId === item.id), onclick: () => { inbox.mobileList = false; loadInboxPaper(item.id); }
    }, h('span', { class: 'inbox-item-main' },
      h('span', { class: 'inbox-item-title' }, item.title),
      h('span', { class: 'inbox-item-meta' }, projectName(item.field), ` · ${fmt(item.year)} · ${formatDate(item.added)}`, item.assessor && item.assessor !== 'not-assessed' ? ` · ${item.priority} · ${item.stage === 'full_text' ? 'full text' : 'abstract'}` : '')),
    h('span', { class: 'inbox-item-scores' }, ...SCORE_KEYS.map(key => h('span', { class: `score-value ${scoreClass(item[`proposed_${key}`])}`, title: SCORE_LABELS[key], style: scoreHeat(item[`proposed_${key}`]) }, scoreLabel(item[`proposed_${key}`]))))));
    const pager = h('div', { class: 'table-footer inbox-pagination' },
      h('button', { class: 'btn', type: 'button', ariaLabel: 'Inbox previous page', disabled: inbox.busy || inbox.offset <= 0, onclick: () => { inbox.offset = Math.max(0, inbox.offset - inbox.limit); loadInbox(); } }, '‹'),
      h('span', null, `${inbox.total ? inbox.offset + 1 : 0}–${Math.min(inbox.offset + inbox.limit, inbox.total)} / ${inbox.total}`),
      h('button', { class: 'btn', type: 'button', ariaLabel: 'Inbox next page', disabled: inbox.busy || inbox.offset + inbox.limit >= inbox.total, onclick: () => { inbox.offset += inbox.limit; loadInbox(); } }, '›')
    );
    let detail = h('div', { class: 'empty' }, inbox.detailLoading ? 'Loading discovery…' : inbox.loading ? 'Loading Inbox…' : inbox.status === 'pending' && !inbox.total && !inbox.q && !inbox.field ? 'Your Inbox is clear. New discoveries will appear here for approval.' : 'Select a paper to inspect it.');
    if (paper) {
      const provenance = (paper.provenance || []).map(item => h('p', null, `${item.agent} · ${formatDate(item.timestamp)}${item.query ? ` · ${item.query}` : ''}`));
      const links = (paper.artifacts || []).map(artifact => h('a', { class: 'artifact-link', href: artifact.local_path ? `/api/artifacts/${artifact.id}/file` : artifact.url, target: '_blank', rel: 'noopener' }, `OPEN ${artifact.kind.toUpperCase()} ↗`));
      const fullChecked = paper.review && paper.review.current && paper.review.current.stage === 'full_text';
      const actions = inbox.status === 'later' ? [h('button', { class: 'btn btn-primary', type: 'button', disabled: inbox.busy, onclick: () => decideInbox('resume') }, 'RETURN TO PENDING')] : paper.admission === 'pending' ? [
        h('button', { class: 'btn btn-primary inbox-approve', type: 'button', disabled: inbox.busy || Boolean(inbox.editor), onclick: () => decideInbox('approve') }, fullChecked ? 'APPROVE & NEXT' : paper.abstract ? 'APPROVE FROM ABSTRACT' : 'APPROVE WITHOUT ASSESSMENT'),
        h('button', { class: 'btn inbox-dismiss', type: 'button', disabled: inbox.busy || Boolean(inbox.editor), onclick: () => decideInbox('dismiss') }, 'DISMISS & NEXT'),
        h('button', { class: 'btn', type: 'button', disabled: inbox.busy || Boolean(inbox.editor), onclick: () => decideInbox('defer') }, 'LATER')
      ] : paper.admission === 'dismissed' ? [h('button', { class: 'btn btn-primary', type: 'button', disabled: inbox.busy, onclick: () => decideInbox('restore') }, 'RESTORE TO INBOX')] : [
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => navigate('library', paper.id) }, 'OPEN IN LIBRARY'),
        h('button', { class: 'btn', type: 'button', disabled: inbox.busy, onclick: () => decideInbox('return') }, 'MOVE BACK TO INBOX')
      ];
      const index = inbox.papers.findIndex(row => row.id === paper.id);
      const mobileBar = h('nav', { class: 'inbox-mobile-bar', ariaLabel: 'Paper navigation' },
        h('button', { class: 'btn btn-quiet inbox-mobile-back', type: 'button', ariaLabel: 'Back to papers', onclick: () => { inbox.mobileList = true; inbox.filtersOpen = false; render(); } }, '← LIST'),
        h('span', { class: 'inbox-mobile-position' }, index < 0 ? '' : `${inbox.offset + index + 1} / ${inbox.total}`),
        h('button', { class: 'btn btn-quiet', type: 'button', ariaLabel: 'Previous paper', disabled: inbox.busy || index <= 0, onclick: () => moveInboxSelection(-1) }, '‹'),
        h('button', { class: 'btn btn-quiet', type: 'button', ariaLabel: 'Next paper', disabled: inbox.busy || index < 0 || index >= inbox.papers.length - 1, onclick: () => moveInboxSelection(1) }, '›'));
      detail = h('article', { class: 'inbox-paper' }, mobileBar,
        h('div', { class: 'inbox-scroll', 'data-scroll-key': 'inbox-scroll', ontouchstart: startInboxSwipe, ontouchend: endInboxSwipe },
        h('header', { class: 'detail-header inbox-paper-header' },
          h('div', { class: 'detail-id' }, h('span', null, paper.arxiv_id || paper.doi || paper.openreview_id || paper.id), h('span', null, projectName(paper.field))),
          h('h1', { class: 'detail-title inbox-paper-title' }, paper.title),
          h('div', { class: 'detail-meta inbox-paper-meta' }, `${authorsToText(paper.authors)} · ${fmt(paper.venue)} · ${fmt(paper.year)}`),
          h('div', { class: 'artifact-list' }, paper.canonical_url ? h('a', { class: 'artifact-link', href: paper.canonical_url, target: '_blank', rel: 'noopener' }, 'SOURCE ↗') : null, ...links,
            h('button', { class: 'artifact-link', type: 'button', disabled: inbox.busy, onclick: () => navigate('add', paper.id) }, 'EDIT DETAILS'))),
        h('div', { class: 'inbox-reading', 'data-scroll-key': 'inbox-detail' },
          renderClaude(paper),
          renderReviewEvidence(paper),
          h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'ABSTRACT'), h('p', { class: 'detail-abstract inbox-abstract' }, paper.abstract || 'No abstract available.')),
          paper.proposed_reason || paper.proposed_rel != null ? h('section', { class: 'detail-section inbox-suggestion' }, h('div', { class: 'panel-title' }, (paper.proposed_reason || '').startsWith('Claude · ') ? 'CLAUDE SCORES' : 'IMPORTER SUGGESTION'),
            h('div', { class: 'review-hint' }, (paper.proposed_reason || '').startsWith('Claude · ') ? `${paper.proposed_reason.includes(' · full text.') ? 'Full text' : 'Abstract only'} · ${SCORE_KEYS.map(key => `${SCORE_LABELS[key]}: ${paper['proposed_' + key] == null ? 'unknown' : scoreLabel(paper['proposed_' + key]) + '/10'}`).join(' · ')}` : `${paper.proposed_rel == null ? '' : `Suggested relevance ${scoreLabel(paper.proposed_rel)}/10 · `}evidence not specified`),
            paper.proposed_reason ? h('p', { class: 'inbox-reason' }, paper.proposed_reason) : null) : null,
          paper.notes ? h('section', { class: 'detail-section' }, h('div', { class: 'panel-title' }, 'MY NOTE'), h('div', { class: 'detail-note' }, paper.notes_html ? sanitizeNotesHTML(paper.notes_html) : paper.notes)) : null,
          h('section', { class: 'detail-section' }, h('details', { class: 'inbox-provenance', 'data-disclosure-key': `discovery:${paper.id}` }, h('summary', null, 'Discovery history'),
            h('p', { class: 'review-hint' }, paper.inbox_origin === 'existing' ? 'Existing automatic import' : 'New discovery'), h('div', { class: 'provenance' }, ...provenance))))),
        h('footer', { class: 'inbox-actionbar' }, h('div', { class: 'inbox-decision-actions' }, ...actions),
          h('div', { class: `review-hint${inbox.editor ? '' : ' inbox-action-hint'}` }, inbox.editor ? 'Save or cancel your assessment before deciding.' : paper.admission === 'pending' ? 'Approval adds to the library · leaves unread' : paper.admission === 'dismissed' ? 'Dismissed · restore to consider again' : 'In your library · reading status unchanged')));
    }
    return h('main', { class: `inbox-screen${inbox.filtersOpen ? ' filters-open' : ''}${inbox.mobileList || !inbox.selectedId ? ' mobile-list' : ' mobile-reading'}` },
      query, tabs,
      inbox.error ? h('div', { class: 'notice error-text', role: 'alert' }, inbox.error) : null,
      inbox.lastDecision ? h('div', { class: 'inbox-undo', role: 'status' }, `Last decision: ${inbox.lastDecision.after}. `, h('button', { class: 'btn', type: 'button', disabled: inbox.busy, onclick: undoInboxDecision }, 'UNDO LAST DECISION')) : null,
      h('div', { class: 'inbox-layout' }, filters,
        h('aside', { class: 'inbox-queue table-region', ariaLabel: 'Discovery queue' }, h('div', { class: 'table-head inbox-list-head' }, h('span', { class: 'inbox-head-title' }, `PAPERS · ${inbox.total} ${inbox.status}`), h('span', { class: 'inbox-item-scores' }, ...SCORE_KEYS.map(key => h('span', { title: SCORE_LABELS[key] }, key === 'reimpl' ? 'IMPL' : key.toUpperCase())))),
          h('div', { class: 'inbox-items', 'data-scroll-key': 'inbox-items' }, ...rows, !rows.length ? h('div', { class: 'empty' }, inbox.loading ? 'Loading discoveries…' : inbox.status === 'later' ? 'No papers set aside.' : 'No papers in this view.') : null), pager),
        h('section', { class: 'detail-pane inbox-detail', ariaLabel: 'Discovery details' }, detail)),
      h('div', { class: 'inbox-shortcuts' }, 'a approve · d dismiss · j/k move · u undo · approval and reading are separate')
    );
  }

  function renderStats() {
    if (state.statsLoading && !state.stats) return h('div', { class: 'empty' }, 'Loading statistics…');
    if (state.statsError) return h('div', { class: 'notice error-text' }, state.statsError);
    const stats = state.stats || {};
    const fields = Array.isArray(stats.fields) ? stats.fields : [];
    const maxField = Math.max(1, ...fields.map(f => Number(f.count || 0)));
    const fieldPanel = h('section', { class: 'stats-panel' }, h('div', { class: 'panel-title' }, 'COUNTS BY TOPIC'), fields.length ? fields.map(field => h('div', { class: 'field-stat' }, h('span', { class: 'field-stat-name', title: field.label || field.field }, field.label || field.field || 'unfiled'), h('span', { class: 'field-stat-track' }, h('i', { style: { width: `${Number(field.count || 0) / maxField * 100}%` } })), h('span', { class: 'field-stat-count' }, field.count || 0))) : h('div', { class: 'empty' }, 'No topic counts yet.'));
    const distributions = stats.distributions || {};
    const distPanel = h('section', { class: 'stats-panel' }, h('div', { class: 'panel-title' }, 'SCORE DISTRIBUTIONS · 0–10'), ...SCORE_KEYS.map(key => {
      const dist = distributions[key] || {};
      const bins = Array.isArray(dist.bins) ? dist.bins : [];
      const max = Math.max(1, ...bins.map(Number));
      return h('div', { class: 'hist-row' }, h('span', { class: 'hist-label' }, SCORE_LABELS[key]), h('span', { class: 'hist-bars' }, ...bins.map((bin, index) => h('i', { class: index >= 8 ? 'high' : '', style: { height: `${Math.max(2, Number(bin || 0) / max * 34)}px` } }))), h('span', { class: 'hist-mean' }, `μ ${fmt(dist.mean)}`));
    }), h('div', { class: 'legend' }, 'gold bins = ≥8 · the shortlist'));
    const runs = Array.isArray(stats.runs) ? stats.runs : [];
    const runMax = Math.max(1, ...runs.map(run => Number(run.proposed || 0)));
    const ingestRuns = runs.slice(0, 14);
    const ingestPanel = h('section', { class: 'stats-panel' }, h('div', { class: 'panel-title' }, 'INGEST · LAST 14 RUNS'), ingestRuns.length ? h('div', { class: 'ingest-chart' }, ...ingestRuns.map(run => h('i', { title: `${fmt(run.timestamp)} · ${run.proposed || 0} proposed`, style: { height: `${Math.max(2, Number(run.proposed || 0) / runMax * 44)}px` } }))) : h('div', { class: 'empty' }, 'No ingest runs yet.'), ingestRuns.length ? h('div', { class: 'axis' }, h('span', null, ingestRuns.length === 1 ? 'latest' : `${ingestRuns.length} runs ago`), h('span', null, 'latest')) : null, h('div', { class: 'legend' }, `${fmt(stats.accepted, 0)} captured / ${fmt(stats.proposed, 0)} proposed`));
    const runDetails = runs.length ? runs.slice().reverse().map(run => {
      let extra = {};
      try { extra = typeof run.extra === 'string' ? JSON.parse(run.extra || '{}') : (run.extra || {}); } catch (_) { extra = {}; }
      const results = Array.isArray(extra.results) ? extra.results : [];
      const rejected = results.filter(item => item && (item.status === 'reject' || item.status === 'rejected'));
      return h('div', { class: 'failure-row' }, h('div', { class: 'failure-title' }, `run ${fmt(run.id)} · ${fmt(run.agent)} · ${formatDate(run.timestamp)}`), h('div', { class: 'soft' }, `${fmt(run.query, '')} · ${fmt(run.accepted, 0)} accepted · ${fmt(run.rejected, 0)} rejected · ${fmt(run.duplicate, 0)} duplicate`), rejected.length ? h('div', { class: 'soft' }, ...rejected.slice(0, 4).map(item => h('div', null, `reject: ${fmt(item.reason)}`))) : null);
    }) : [h('div', { class: 'empty' }, 'No run details yet.')];
    const runPanel = h('section', { class: 'stats-panel' }, h('div', { class: 'panel-title' }, 'INGEST RUN DETAILS'), ...runDetails);
    const states = stats.states || {};
    const kpis = [['total entries', stats.total], ['unreviewed', states.unreviewed], ['reviewed', states.reviewed], ['archived', states.archived], ['rel ≥ 8 · shortlist', stats.shortlist], ['reimpl ≥ 8 · queue', stats.reimplementation], ['code available', stats.code], ['pdf full-text indexed', stats.indexed], ['pdf pending', stats.pdf_pending], ['pdf failures', Array.isArray(stats.pdf_failures) ? stats.pdf_failures.length : 0], ['pdf cache', formatBytes(stats.cache_bytes)]];
    const statePanel = h('section', { class: 'stats-panel' }, h('div', { class: 'panel-title' }, 'STATE OF THE LIBRARY'), ...kpis.map(([label, value]) => h('div', { class: 'kpi' }, h('span', { class: 'kpi-label' }, label), h('span', null, fmt(value)))));
    const failures = Array.isArray(stats.pdf_failures) ? stats.pdf_failures : [];
    const failurePanel = h('section', { class: 'stats-panel' }, h('div', { class: 'panel-title' }, 'PDF FAILURES'), failures.length ? failures.map(failure => h('div', { class: 'failure-row' }, h('div', { class: 'failure-title' }, fmt(failure.title, failure.paper_id)), h('div', { class: 'soft' }, `${fmt(failure.url, '')}${failure.error ? ` · ${failure.error}` : ''}`), h('button', { class: 'btn', type: 'button', onclick: () => queueArtifact(failure.artifact_id, true) }, 'RETRY'))) : h('div', { class: 'empty' }, 'No PDF failures recorded.'));
    return h('div', { class: 'stats-grid', 'data-scroll-key': 'stats-grid' }, fieldPanel, distPanel, ingestPanel, statePanel, runPanel, failurePanel);
  }

  function formInput(label, key, options = {}) {
    const controlAttrs = { id: `form-${key}`, 'data-focus-key': `form-${key}` };
    const control = options.multiline ? h('textarea', { ...controlAttrs, class: 'form-control textarea', rows: options.rows || 3, value: state.form[key] || '', placeholder: options.placeholder || '', oninput: event => updateForm(key, event.target.value) }) : options.select ? h('select', { ...controlAttrs, class: 'form-control select', onchange: event => { updateForm(key, event.target.value); } }, ...options.select.map(opt => h('option', { value: opt.id || opt, selected: String(state.form[key] || '') === String(opt.id || opt) }, opt.label || opt))) : h('input', { ...controlAttrs, class: 'form-control', type: options.type || 'text', value: state.form[key] == null ? '' : state.form[key], placeholder: options.placeholder || '', oninput: event => updateForm(key, event.target.value) });
    return h('div', { class: 'form-line' }, h('label', { class: 'form-label', for: `form-${key}` }, label), control);
  }
  function renderScoreEditor() {
    return h('div', { class: 'form-section' }, h('div', { class: 'form-section-label', style: { marginBottom: '4px' } }, 'SCORES · click a cell, or 0–9 on the keyboard'), ...SCORE_KEYS.map(key => h('div', { class: 'score-grid-row' }, h('button', { class: 'score-grid-key', type: 'button', onclick: () => { state.form.activeScore = key; render(); } }, SCORE_LABELS[key]), h('span', { class: 'score-grid' }, ...Array.from({ length: 11 }, (_, value) => h('button', { class: `score-cell${score(state.form.scores[key]) === value ? ' active' : ''}`, type: 'button', onclick: () => { state.form.scores[key] = value; state.form.activeScore = key; render(); } }, value))), h('span', { class: 'score-hint' }, state.form.scores[key] == null ? 'unset' : `${state.form.scores[key]}/10`), h('button', { class: 'btn btn-quiet score-clear', type: 'button', onclick: () => { state.form.scores[key] = null; state.form.activeScore = key; render(); } }, 'clear'))));
  }
  function renderArtifactEditor() {
    const rows = state.form.artifacts || [];
    return h('div', { class: 'form-section' }, h('div', { class: 'form-section-label' }, 'ARTIFACTS'), h('div', { class: 'artifact-editor' }, ...rows.map((artifact, index) => h('div', { class: 'artifact-editor-row' }, h('select', { id: `artifact-${index}-kind`, 'data-focus-key': `artifact-${index}-kind`, class: 'select', value: artifact.kind, ariaLabel: `Artifact ${index + 1} kind`, onchange: event => { artifact.kind = event.target.value; } }, ...ARTIFACT_KINDS.map(kind => h('option', { value: kind, selected: artifact.kind === kind }, kind))), /^upload:/.test(artifact.url || '') ? h('input', { id: `artifact-${index}-url`, class: 'input', value: 'Imported PDF file', readonly: true, ariaLabel: `Artifact ${index + 1} URL` }) : h('input', { id: `artifact-${index}-url`, 'data-focus-key': `artifact-${index}-url`, class: 'input', value: artifact.url || '', placeholder: 'URL', ariaLabel: `Artifact ${index + 1} URL`, oninput: event => { artifact.url = event.target.value; } }), h('button', { class: 'icon-button', type: 'button', ariaLabel: 'Remove artifact', onclick: () => { state.form.artifacts.splice(index, 1); render(); } }, '×'))), h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => { state.form.artifacts.push({ kind: 'pdf', url: '', local_path: '', fetch_status: '' }); render(); } }, '+ ARTIFACT')));
  }
  function renderAdd() {
    if (!state.routePaperId && capture.state.mode !== 'manual') return capture.render();
    if (state.formLoading && !state.form) return h('div', { class: 'empty' }, 'Loading paper…');
    if (!state.form) state.form = blankForm();
    const fields = state.config.fields || [];
    const form = h('form', { class: 'entry-form', onsubmit: event => { event.preventDefault(); savePaper(false); } },
      h('div', { class: 'form-kicker' }, h('strong', null, state.form.id ? 'EDIT ENTRY' : 'ADD ENTRY'), h('span', null, 'paste a DOI, arXiv id or URL and the fields below autofill')),
      h('div', { class: 'form-line identifier-row' }, h('label', { class: 'form-label', for: 'form-identifier' }, 'IDENTIFIER'), h('input', { id: 'form-identifier', 'data-focus-key': 'form-identifier', class: 'form-control', value: state.form.identifier, placeholder: 'doi:… · arXiv:… · https://…', oninput: event => updateForm('identifier', event.target.value) }), h('button', { class: 'btn btn-primary', type: 'button', 'data-action': 'fetch-metadata', onclick: fetchMetadata }, 'FETCH')),
      formInput('TITLE', 'title', { placeholder: 'Paper title' }),
      formInput('AUTHORS', 'authors', { placeholder: 'Author; Author; …' }),
      formInput('VENUE', 'venue', { placeholder: 'Venue' }),
      formInput('YEAR', 'year', { type: 'number', placeholder: 'Year' }),
      h('div', { class: 'form-line' }, h('div', { class: 'form-label' }, 'TOPICS'), h('div', { class: 'form-control form-projects', role: 'group', ariaLabel: 'Paper topics' }, ...fields.map(field => h('label', null,
        h('input', { type: 'checkbox', checked: state.form.projects.includes(field.id), onchange: event => {
          state.form.projects = event.target.checked ? [...state.form.projects, field.id] : state.form.projects.filter(id => id !== field.id);
          if (!state.form.projects.includes(state.form.field)) state.form.field = state.form.projects[0] || '';
          if (!state.form.id) capture.setProjects(state.form.projects); else render();
        } }), topicIcon(field), field.label)))),
      formInput('STATE', 'state', { select: ['unreviewed', 'reviewed', 'archived'] }),
      h('div', { class: 'form-line' }, h('label', { class: 'form-label', for: 'form-starred' }, 'STARRED'), h('input', { id: 'form-starred', 'data-focus-key': 'form-starred', type: 'checkbox', checked: state.form.starred, style: { margin: '8px' }, ariaLabel: 'Star paper', onchange: event => updateForm('starred', event.target.checked) })),
      formInput('CANONICAL URL', 'canonical_url', { placeholder: 'https://…' }),
      formInput('ARXIV ID', 'arxiv_id'),
      formInput('DOI', 'doi'),
      formInput('OPENREVIEW ID', 'openreview_id'),
      formInput('TAGS', 'tags', { placeholder: 'comma, separated, tags' }),
      formInput('ABSTRACT', 'abstract', { multiline: true, rows: 4 }),
      renderScoreEditor(),
      h('div', { class: 'form-line' }, h('label', { class: 'form-label', for: 'form-notes' }, 'NOTE'), h('textarea', { id: 'form-notes', 'data-focus-key': 'form-notes', class: 'form-control textarea', rows: 3, value: state.form.notes || '', oninput: event => updateForm('notes', event.target.value) })),
      renderArtifactEditor(),
      state.formError ? h('div', { class: 'notice error-text' }, state.formError) : null,
      h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', type: 'submit', 'data-action': 'save-paper' }, 'SAVE'), state.form.admission === 'approved' ? h('button', { class: 'btn', type: 'button', 'data-action': 'save-next', onclick: () => savePaper(true) }, 'SAVE & NEXT UNREVIEWED') : null, h('button', { class: 'btn', type: 'button', onclick: () => { const screen = state.form.admission === 'approved' ? 'library' : 'inbox'; state.form = null; navigate(screen); } }, 'DISCARD'))
    );
    const layout = h('div', { class: 'add-layout', 'data-scroll-key': 'add-layout' }, form, renderEntryRail());
    return state.routePaperId ? layout : h('main', { class: 'screen' }, capture.tabs(), layout);
  }
  function renderEntryRail() {
    const proposed = state.form ? state.form.proposed : {};
    const values = SCORE_KEYS.map(key => `${SCORE_LABELS[key]}: ${scoreLabel(proposed[key])}`).join(' · ');
    const candidates = state.duplicateCandidates || [];
    return h('aside', { class: 'entry-rail' }, h('div', { class: 'panel-title' }, 'CLAUDE / IMPORTER SCORES'), h('p', { class: 'draft-values draft-reason' }, state.form && state.form.review && state.form.review.ai ? `Claude: ${claudeStatus(state.form.review.ai)} · ${state.form.review.ai.model}` : state.config.ai_review && state.config.ai_review.enabled ? 'Claude reviews Inbox papers automatically.' : 'Claude reviews are not configured.'), state.form && state.form.review && state.form.review.current ? h('p', { class: 'draft-values draft-reason' }, `${state.form.review.current.assessor === 'not-assessed' ? 'Awaiting review' : assessorLabel(state.form.review.current.assessor)}: ${state.form.review.current.explanation}`) : null, h('div', { class: 'draft-values' }, values), state.form && state.form.proposed_reason ? h('div', { class: 'draft-values draft-reason' }, `reason: ${state.form.proposed_reason}`) : h('div', { class: 'draft-values draft-reason' }, 'No proposed scores.'), h('button', { class: 'btn btn-primary', type: 'button', onclick: acceptDraft, disabled: !SCORE_KEYS.some(key => proposed[key] != null) }, 'USE THESE SCORES'), h('div', { class: 'rail-rule' }), h('div', { class: 'panel-title' }, 'NEAR-DUPLICATES'), state.duplicateLoading ? h('div', { class: 'duplicate-row' }, 'checking…') : candidates.length ? candidates.map(candidate => h('div', { class: 'duplicate-row' }, h('button', { type: 'button', onclick: () => openDuplicateCandidate(candidate) }, `${fmt(candidate.similarity)} — ${fmt(candidate.title)}`))) : h('div', { class: 'duplicate-row' }, 'No candidates.'), state.form && state.form.id ? h('div', { class: 'rail-rule' }) : null, state.form && state.form.id ? h('div', { class: 'draft-values draft-reason' }, `editing ${state.form.id}`) : null);
  }

  function renderExport() {
    const e = state.export, settings = e.settings;
    const bibtex = settings.format === 'bibtex';
    const topics = state.config.fields || [];
    const choices = (name, label, current, options, onPick, hint) => h('div', { class: 'export-choice' },
      h('div', { class: 'facet-title', id: `export-${name}-label` }, label),
      h('div', { class: 'segmented', role: 'group', 'aria-labelledby': `export-${name}-label` }, ...options.map(([value, caption, title]) => h('button', {
        class: 'segment', type: 'button', title: title || null, 'aria-pressed': String(current === value), onclick: () => onPick(value)
      }, caption))),
      hint ? h('p', { class: 'export-hint' }, hint) : null);
    const check = (key, label) => h('label', { class: 'facet-option' }, h('input', { type: 'checkbox', checked: Boolean(settings.include[key]), onchange: event => changeExport(s => { s.include[key] = event.target.checked; }) }), h('span', { class: 'facet-label' }, label));
    const setBib = key => value => changeExport(s => { s.bibtex[key] = value; });

    // Topic counts come from the list the page already has; a paper in two
    // topics counts in both.
    const countFor = id => e.papers.filter(paper => paper.topics.includes(id)).length;
    const toggleTopic = (id, on) => changeExport(s => {
      const current = s.topics == null ? topics.map(topic => topic.id) : s.topics;
      const next = on ? [...new Set([...current, id])] : current.filter(value => value !== id);
      s.topics = topics.every(topic => next.includes(topic.id)) ? null : next;
    });
    const topicRail = h('section', { class: 'facet-section' },
      h('div', { class: 'facet-title export-rail-heading' }, h('span', null, 'TOPICS'),
        h('span', { class: 'export-mini-actions' },
          h('button', { class: 'text-button', type: 'button', onclick: () => changeExport(s => { s.topics = null; }) }, 'all'),
          h('button', { class: 'text-button', type: 'button', onclick: () => changeExport(s => { s.topics = []; }) }, 'none'))),
      ...topics.map(topic => h('label', { class: `facet-option${countFor(topic.id) ? '' : ' facet-option-empty'}` },
        h('input', { type: 'checkbox', checked: exportTopicSelected(topic.id), onchange: event => toggleTopic(topic.id, event.target.checked) }),
        h('span', { class: 'facet-label' }, projectName(topic.id)),
        h('span', { class: 'facet-count' }, countFor(topic.id)))));

    const preset = exportPreset(settings);
    const optionRail = h('section', { class: 'facet-section export-options-section' },
      choices('format', 'FORMAT', settings.format, [['bibtex', 'BibTeX'], ['json', 'JSON'], ['csv', 'CSV']], value => changeExport(s => { s.format = value; })),
      bibtex ? choices('preset', 'CONTENT', preset, [['minimal', 'Minimal', 'Author, title, venue and year only — what most conference templates need'], ['standard', 'Standard', 'Adds a link, DOI and arXiv eprint'], ['full', 'Full', 'Also keeps topics, tags, your scores, notes and code links']],
        value => changeExport(s => { s.bibtex.url = EXPORT_PRESETS[value].url; s.include = { ...s.include, ...EXPORT_PRESETS[value].include }; }),
        preset === 'custom' ? 'Custom: adjusted below.' : null) : null,
      bibtex ? choices('url', 'LINK', settings.bibtex.url, [['none', 'None'], ['arxiv', 'arXiv'], ['published', 'Published', 'DOI or publisher page; nothing for preprints'], ['best', 'Best', 'Published version when known, otherwise arXiv']], setBib('url')) : null,
      h('div', { class: 'export-choice' }, h('div', { class: 'facet-title' }, 'INCLUDE'),
        bibtex ? check('doi', 'DOI') : null,
        bibtex ? check('eprint', 'arXiv eprint') : null,
        bibtex ? check('keywords', 'topics & tags as keywords') : null,
        check('scores', bibtex ? 'my scores as keywords' : 'my scores'),
        check('notes', bibtex ? 'notes as annotations' : 'notes'),
        check('code', 'code / data links'),
        check('local_paths', 'local PDF paths')),
      choices('sort', 'ORDER', settings.sort, [['author', 'Author'], ['year', 'Year'], ['added', 'Added'], ['key', 'Key']], value => changeExport(s => { s.sort = value; })),
      bibtex ? h('details', { class: 'export-more', open: settings.more },
        h('summary', { onclick: event => { event.preventDefault(); changeExport(s => { s.more = !s.more; }); } }, 'Style'),
        h('div', { class: 'export-more-body' },
        choices('keys', 'CITATION KEYS', settings.bibtex.keys, [['stored', 'Stored', 'Keys saved with each paper, e.g. vaswani2017_3f2a…; never change'], ['short', 'Short', 'authorYEARword, e.g. vaswani2017attention']], setBib('keys'),
          settings.bibtex.keys === 'short' ? 'Switching keys breaks \\cite commands that use the other style.' : null),
        choices('venue', 'VENUE NAMES', settings.bibtex.venue, [['full', 'Full'], ['short', 'Short', 'NeurIPS, ICML, ICLR… for common venues']], setBib('venue')),
        choices('authors', 'AUTHORS', settings.bibtex.authors, [[0, 'All'], [10, '10'], [5, '5'], [3, '3']], setBib('authors'), settings.bibtex.authors ? `Longer lists end with “and others”.` : null),
        choices('protect', 'TITLE CAPITALS', settings.bibtex.protect, [['smart', 'Acronyms', 'Brace PDE, ResNet, 3D… so styles keep their capitals'], ['all', 'Whole title', 'Keep the title exactly as written'], ['none', 'Off', 'Let the bibliography style change case']], setBib('protect')),
        choices('accents', 'ACCENTS', settings.bibtex.accents, [['unicode', 'Unicode', 'ü as is; fine with biber or a UTF-8 bibtex'], ['latex', 'LaTeX', 'ü as {\\"u} for classic BibTeX']], setBib('accents')),
        choices('preprints', 'PREPRINTS', settings.bibtex.preprints, [['article', '@article', 'journal = {arXiv preprint arXiv:…}, as Google Scholar does'], ['misc', '@misc', 'howpublished = {arXiv preprint arXiv:…}']], setBib('preprints')))) : null);

    const pool = exportTopicPapers();
    const filter = e.filter.trim().toLowerCase();
    const visible = filter ? pool.filter(paper => `${paper.title} ${paper.authors.join(' ')} ${paper.venue || ''} ${paper.year || ''}`.toLowerCase().includes(filter)) : pool;
    const included = pool.filter(paper => !e.excluded.has(paper.id)).length;
    const authorLine = paper => {
      const first = paper.authors[0] ? paper.authors[0].split(',')[0].trim().split(/\s+/).pop() : '';
      return [first ? `${first}${paper.authors.length > 1 ? ' et al.' : ''}` : '', paper.year, paper.venue].filter(Boolean).join(' · ');
    };
    const symbols = paper => paper.topics.map(id => topicIcon(topics.find(topic => topic.id === id))).filter(Boolean);
    const rows = visible.map(paper => {
      const on = !e.excluded.has(paper.id);
      return h('label', { class: `export-paper${on ? '' : ' excluded'}` },
        h('input', { type: 'checkbox', checked: on, ariaLabel: `Include ${paper.title}`, onchange: event => setExcluded([paper.id], !event.target.checked) }),
        h('span', { class: 'export-paper-copy' }, h('span', { class: 'export-paper-title' }, paper.title), h('span', { class: 'export-paper-meta' }, h('span', { class: 'export-paper-symbols' }, ...symbols(paper)), authorLine(paper))));
    });
    const papersPanel = h('section', { class: 'export-papers', ariaLabel: 'Papers to export' },
      h('header', { class: 'export-panel-head' },
        h('div', { class: 'panel-title' }, 'PAPERS'),
        h('span', { class: 'export-count', role: 'status' }, `${included} of ${pool.length} included`),
        h('span', { class: 'export-mini-actions' },
          h('button', { class: 'text-button', type: 'button', disabled: !visible.length, onclick: () => setExcluded(visible.filter(p => e.excluded.has(p.id)).map(p => p.id), false) }, 'all'),
          h('button', { class: 'text-button', type: 'button', disabled: !visible.length, onclick: () => setExcluded(visible.filter(p => !e.excluded.has(p.id)).map(p => p.id), true) }, 'none'))),
      h('div', { class: 'export-filter' }, h('input', { id: 'export-filter', class: 'input', type: 'search', placeholder: 'Filter papers…', ariaLabel: 'Filter papers', value: e.filter, oninput: event => { e.filter = event.target.value; render(); } })),
      h('div', { class: 'export-paper-list', 'data-scroll-key': 'export-papers' },
        e.listError ? h('div', { class: 'notice error-text', role: 'alert' }, e.listError, ' ', h('button', { class: 'btn', type: 'button', onclick: loadExportPage }, 'Retry'))
          : rows.length ? rows : h('div', { class: 'empty' }, e.listLoading && !e.listLoaded ? 'Loading papers…' : !pool.length ? 'Choose a topic to list its papers.' : 'No papers match the filter.')),
      h('footer', { class: 'export-panel-foot' }, 'Unticked papers stay in your library and stay out of exports until you tick them again.'));

    const extension = settings.format === 'bibtex' ? 'bib' : settings.format;
    const codePanel = h('section', { class: 'export-output', ariaLabel: 'Export preview' },
      h('header', { class: 'export-panel-head' },
        h('div', { class: 'panel-title' }, 'OUTPUT'),
        h('span', { class: 'export-count', role: 'status' }, e.error ? '' : e.loading ? 'Generating…' : `${e.count} ${e.count === 1 ? 'entry' : 'entries'} · ${e.filename || `corpus.${extension}`}`),
        h('span', { class: 'export-actions' },
          h('button', { class: 'btn', type: 'button', disabled: !e.preview, onclick: copyExport }, 'COPY'),
          h('button', { class: 'btn btn-primary', type: 'button', disabled: e.loading || !e.preview, onclick: downloadExport }, `DOWNLOAD .${extension}`))),
      e.error ? h('div', { class: 'notice error-text', role: 'alert' }, e.error) : null,
      h('pre', { class: `preview${e.preview ? '' : ' preview-empty'}`, 'data-scroll-key': 'export-preview' }, e.preview || (e.loading || !e.listLoaded ? 'Generating export…' : 'Nothing to export: tick a topic and at least one paper.')));

    return h('div', { class: 'export-layout' },
      h('aside', { class: 'facet-rail export-rail', ariaLabel: 'Export settings', 'data-scroll-key': 'export-rail' }, topicRail, optionRail),
      papersPanel, codePanel);
  }

  function closeTopicEditor() {
    if (state.topicSaving) return false;
    if (state.topicForm && JSON.stringify(state.topicForm) !== state.topicOriginal && !window.confirm('Discard unsaved topic changes?')) return false;
    state.topicForm = null;
    state.topicsError = '';
    if (state.topicDraft && state.topicDraft.status !== 'running') state.topicDraft = null;
    return true;
  }

  function editTopic(topic) {
    if (!closeTopicEditor()) return;
    state.topicForm = topic ? { ...topic, existing: true } : { id: '', label: '', description: '', relevance_criteria: '', symbol: '', color: '' };
    state.topicOriginal = JSON.stringify(state.topicForm);
    render();
    document.getElementById('topic-label').focus();
  }

  function renderTopics() {
    const form = state.topicForm;
    const query = state.topicsQuery.trim().toLowerCase();
    const topics = state.topics.filter(topic => `${topic.label} ${topic.id} ${topic.description}`.toLowerCase().includes(query));
    const viewPapers = topic => {
      if (!closeTopicEditor()) return;
      state.q = ''; applySavedFacets({ field: [topic.id] }); state.offset = 0; navigate('library'); loadPapers();
    };
    // Clicking anywhere on a row edits it; the buttons inside keep their own actions.
    const rowClick = topic => event => { if (!state.topicSaving && !event.target.closest('button, a, input')) editTopic(topic); };
    const rows = topics.map(topic => h('article', { class: `topic-row${form && form.existing && form.id === topic.id ? ' active' : ''}`, onclick: rowClick(topic) },
      h('div', { class: 'topic-row-identity' },
        h('span', { class: 'topic-symbol-slot' }, topicIcon(topic) || h('span', { class: 'topic-no-symbol', ariaHidden: true }, '—')),
        h('div', { class: 'topic-row-copy' },
          h('h2', { ariaLabel: topic.label }, h('button', { class: 'topic-name-button', type: 'button', disabled: state.topicSaving, title: 'Edit topic', onclick: () => editTopic(topic) }, topic.label, h('span', { class: 'topic-edit-hint', ariaHidden: true }, ' ✎'))),
          h('p', { class: 'topic-description', title: topic.description }, topic.description || 'No research description'))),
      h('div', { class: 'topic-row-actions' },
        h('span', { class: `topic-criteria-status${topic.relevance_criteria ? ' configured' : ''}`, title: topic.relevance_criteria ? 'Relevance criteria configured' : 'No relevance criteria yet' }, topic.relevance_criteria ? 'Criteria set' : 'No criteria'),
        h('button', { class: 'btn', type: 'button', disabled: state.topicSaving, ariaLabel: `Edit ${topic.label}`, onclick: () => editTopic(topic) }, 'Edit'),
        h('button', { class: 'btn', type: 'button', disabled: state.topicSaving, ariaLabel: `View papers in ${topic.label}`, onclick: () => viewPapers(topic) }, 'View papers'))
    ));
    const editor = form ? h('form', { class: 'topic-editor', ariaLabel: form.existing ? 'Edit topic' : 'New topic', onsubmit: event => { event.preventDefault(); saveTopic(); } },
      h('header', { class: 'topic-editor-heading' }, h('div', null, h('h2', null, form.existing ? 'Edit topic' : 'New topic'), h('p', null, form.existing ? form.label : 'Organize a new area of research.')),
        h('button', { class: 'btn', type: 'button', ariaLabel: 'Close topic editor', disabled: state.topicSaving, onclick: () => { if (closeTopicEditor()) render(); } }, '×')),
      h('fieldset', { class: 'topic-editor-fields', disabled: state.topicSaving },
        h('label', { for: 'topic-label' }, 'Name'),
        h('input', { id: 'topic-label', class: 'input', value: form.label, required: true, maxlength: 120, placeholder: 'e.g. Uncertainty calibration', oninput: event => { form.label = event.target.value; } }),
        h('label', { for: 'topic-id' }, 'Topic ID'),
        h('input', { id: 'topic-id', class: 'input', value: form.id, required: true, disabled: form.existing, maxlength: 80, pattern: '[a-zA-Z0-9][a-zA-Z0-9_-]*', 'aria-describedby': 'topic-id-help', placeholder: 'uncertainty-calibration', oninput: event => { form.id = event.target.value; } }),
        h('p', { id: 'topic-id-help', class: 'topic-help' }, form.existing ? 'Permanent identifier used in search and paper links.' : 'Use letters, numbers, hyphens or underscores. This cannot be changed later.'),
        h('fieldset', { class: 'symbol-picker' }, h('legend', null, 'Shape'),
          h('div', { class: 'symbol-options' }, ...['', ...Object.keys(SYMBOL_PATHS)].map(symbol => {
            const label = symbol ? symbolName(symbol) : 'No icon';
            return h('label', { class: 'symbol-choice', title: label }, h('input', { id: `topic-symbol-${symbol || 'none'}`, type: 'radio', name: 'topic-symbol', value: symbol, ariaLabel: label, checked: (form.symbol || '') === symbol, onchange: () => { form.symbol = symbol; render(); } }), h('span', { class: 'symbol-tile' }, projectSymbol(symbol, form.color) || '—'), h('span', { class: 'symbol-choice-name' }, label));
          }))),
        h('fieldset', { class: 'symbol-picker', disabled: !form.symbol }, h('legend', null, 'Color'),
          h('div', { class: 'symbol-options' }, ...['', ...TOPIC_COLORS].map(color => {
            const label = color ? color[0].toUpperCase() + color.slice(1) : 'Neutral';
            return h('label', { class: 'symbol-choice', title: label }, h('input', { id: `topic-color-${color || 'none'}`, type: 'radio', name: 'topic-color', value: color, ariaLabel: label, checked: (form.color || '') === color, onchange: () => { form.color = color; render(); } }), h('span', { class: 'symbol-tile' }, projectSymbol(form.symbol || 'circle', color)), h('span', { class: 'symbol-choice-name' }, label));
          })),
          h('p', { class: 'topic-help' }, form.symbol ? 'Okabe-Ito colors, chosen to stay distinct with common color blindness; the shape still does most of the work.' : 'Pick a shape first.')),
        h('label', { for: 'topic-description' }, 'Research description'),
        h('textarea', { id: 'topic-description', class: 'input topic-description-input', value: form.description, rows: 4, maxlength: 20000, placeholder: 'What questions does this topic cover?', oninput: event => { form.description = event.target.value; } }),
        h('div', { class: 'topic-criteria-heading' }, h('label', { for: 'topic-criteria' }, 'Relevance criteria'),
          form.existing && state.config.ai_review && state.config.ai_review.enabled ? h('button', { class: 'btn', type: 'button', disabled: Boolean(state.topicDraft && state.topicDraft.status === 'running'), title: "Ask Claude to infer the criteria from the papers filed under this topic, keeping what's already written", onclick: draftCriteria }, state.topicDraft && state.topicDraft.id === form.id && state.topicDraft.status === 'running' ? 'Drafting…' : (form.relevance_criteria ? 'Refine with Claude' : 'Draft with Claude')) : null),
        h('p', { id: 'topic-criteria-help', class: 'topic-help' }, 'Describe which papers belong here to guide relevance assessments.'),
        criteriaDraftStatus(form),
        h('textarea', { id: 'topic-criteria', class: 'input topic-description-input', value: form.relevance_criteria || '', rows: 5, maxlength: 20000, 'aria-describedby': 'topic-criteria-help', placeholder: 'Include methods, applications, or evidence to look for…', oninput: event => { form.relevance_criteria = event.target.value; } })),
      state.topicsError ? h('div', { class: 'notice error-text', role: 'alert' }, state.topicsError) : null,
      h('footer', { class: 'topic-editor-actions' }, h('button', { class: 'btn', type: 'button', disabled: state.topicSaving, onclick: () => { if (closeTopicEditor()) render(); } }, 'Cancel'), h('button', { class: 'btn btn-primary', type: 'submit', disabled: state.topicSaving }, state.topicSaving ? 'Saving…' : 'Save topic'))
    ) : null;
    return h('main', { class: `topics-layout${form ? ' editing' : ''}` },
      h('header', { class: 'topics-header' }, h('div', null, h('h1', null, 'Topics'), h('p', null, 'Organize your research topics, give each an icon, and define what makes a paper relevant. Click a topic to edit it.')),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: state.topicSaving, onclick: () => editTopic() }, '+ New topic')),
      h('div', { class: 'topics-workspace' },
        h('section', { class: 'topic-list', ariaLabel: 'Research topics' },
          h('div', { class: 'topics-toolbar' }, h('input', { id: 'topics-search', class: 'input', type: 'search', ariaLabel: 'Search topics', placeholder: 'Search topics…', value: state.topicsQuery, oninput: event => { state.topicsQuery = event.target.value; render(); } }), h('span', { role: 'status' }, query ? `${topics.length} of ${state.topics.length}` : `${state.topics.length} topics`)),
          !form && state.topicsError ? h('div', { class: 'notice', role: 'alert' }, state.topicsError, h('button', { class: 'btn', type: 'button', onclick: loadTopics }, 'Retry')) : null,
          h('div', { class: 'topic-rows', 'data-scroll-key': 'topic-rows' }, rows.length ? rows : h('div', { class: 'empty' }, state.topicsLoading ? 'Loading topics…' : query ? 'No topics match your search.' : 'Create a topic to start organizing your research.'))),
        editor));
  }

  function syntaxHelp() {
    return 'term · topic:value · tag:value · venue:value · author:value · year:2025\nrel:>7 · cred:>=5 · qual:6 · reimpl:10 · year:<2020\npdf:"posterior collapse" · state:unreviewed · has:code · has:pdf · is:starred · is:venue-proposed\nA AND B · A OR B · NOT A · (A OR B) · implicit AND\nsort:rel · sort:+rel · sort:-added';
  }

  function renderPasskeys() {
    const settings = state.passkeySettings;
    const available = passkeysAvailable();
    const keys = settings.keys.map(key => h('div', { class: 'passkey-row' },
      h('div', null, h('strong', null, key.name), h('div', { class: 'soft' }, `Added ${formatDate(key.created)} · ${key.last_used ? `last used ${formatDate(key.last_used)}` : 'not used yet'}`)),
      h('button', { class: 'btn', type: 'button', disabled: settings.busy || !available, ariaLabel: `Remove ${key.name}`, onclick: () => removePasskey(key) }, 'REMOVE')
    ));
    return h('section', { class: 'account-section' },
      h('h2', null, 'Passkeys'),
      h('p', null, 'Use Face ID, Touch ID, or your device unlock to sign in. After registration, Corpus tries a passkey first when you return.'),
      h('p', null, 'On Apple devices, choose iCloud Keychain when prompted. Your password remains available.'),
      !available ? h('div', { class: 'notice' }, 'Open Corpus at its secure address in a browser that supports passkeys to set them up.') : null,
      h('div', { class: 'passkey-list' }, settings.loading && !keys.length ? 'Loading passkeys…' : keys.length ? keys : h('p', { class: 'soft' }, 'No passkeys registered yet.')),
      h('form', { class: 'passkey-form', onsubmit: event => { event.preventDefault(); registerPasskey(); } },
        h('label', { for: 'passkey-name' }, 'PASSKEY NAME'),
        h('input', { id: 'passkey-name', class: 'input', value: settings.name, required: true, maxlength: 80, oninput: event => { settings.name = event.target.value; } }),
        h('label', { for: 'passkey-password' }, 'CURRENT PASSWORD'),
        h('input', { id: 'passkey-password', class: 'input', type: 'password', autocomplete: 'current-password', value: settings.password, required: true, oninput: event => { settings.password = event.target.value; } }),
        h('p', { class: 'soft' }, 'Enter your current password to add or remove a passkey.'),
        settings.error ? h('div', { class: 'notice error-text', role: 'alert' }, settings.error) : null,
        h('button', { class: 'btn btn-primary', type: 'submit', disabled: settings.busy || !available }, settings.busy ? 'WAITING…' : 'ADD PASSKEY')
      )
    );
  }
  function renderThemeSelector() {
    const selected = document.documentElement.dataset.theme || 'light';
    return h('section', { class: 'account-section' }, h('h2', null, 'Appearance'),
      h('label', { for: 'account-theme' }, 'THEME'),
      h('select', { id: 'account-theme', class: 'select theme-select', value: selected, onchange: event => {
        const theme = event.target.value;
        document.documentElement.dataset.theme = theme;
        try { localStorage.setItem('corpus.theme', theme); } catch (_) {}
      } }, ...[['light', 'Light'], ['midnight', 'Midnight blue'], ['oled', 'OLED black']].map(([value, label]) => h('option', { value, selected: value === selected }, label))),
      h('p', { class: 'soft' }, 'Saved on this browser and device.'));
  }
  function paletteItems() {
    const items = [
      ['Library', () => navigate('library')], ['Inbox', () => navigate('inbox')], ['Stats', () => navigate('stats')], ['Add entry', () => navigate('add')], ['Export', () => navigate('export')], ['Topics', () => navigate('topics')],
      ['Cycle table view', () => setView(state.view + 1)], ['Toggle SQL console', () => { state.showConsole = !state.showConsole; render(); }], ['Clear facets', clearFacets]
    ];
    const filter = state.paletteFilter.trim().toLowerCase();
    return items.filter(([label]) => !filter || label.toLowerCase().includes(filter)).map(([label, action]) => ({ label, action }));
  }
  function renderPalette() {
    if (!state.palette) return null;
    const items = paletteItems();
    const backdrop = h('div', { class: 'palette-backdrop', onclick: event => { if (event.target === event.currentTarget) { state.palette = false; render(); } } });
    const paletteInput = h('input', {
      id: 'palette-input', type: 'search', value: state.paletteFilter,
      placeholder: 'Jump, run, or search syntax…', ariaLabel: 'Command palette',
      oninput: event => { state.paletteFilter = event.target.value; state.paletteIndex = 0; render(); },
      onkeydown: event => {
        const list = paletteItems();
        if (event.key === 'Escape') { state.palette = false; render(); }
        else if (event.key === 'ArrowDown') { event.preventDefault(); state.paletteIndex = Math.min(Math.max(0, list.length - 1), state.paletteIndex + 1); render(); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); state.paletteIndex = Math.max(0, state.paletteIndex - 1); render(); }
        else if (event.key === 'Enter' && list[state.paletteIndex]) { event.preventDefault(); state.palette = false; list[state.paletteIndex].action(); render(); }
      }
    });
    const search = h('div', { class: 'palette-search' }, h('span', null, '⌘K'), paletteInput);
    const actions = h('div', { class: 'palette-section' }, ...items.map((item, index) => h('button', { class: `palette-item${index === state.paletteIndex ? ' selected' : ''}`, type: 'button', onclick: () => { state.palette = false; item.action(); render(); } }, h('span', { class: 'palette-key' }, item.label), h('span', null, 'action'))));
    const savedRows = state.smartLists.length ? state.smartLists.map(list => h('div', { class: 'palette-list-row' }, h('button', { class: 'palette-item', type: 'button', onclick: () => { state.palette = false; if (list.kind === 'sql') { state.showConsole = true; state.sql.text = list.query || ''; navigate('library'); } else { state.q = list.query || ''; applySavedFacets(list.facets); state.offset = 0; navigate('library'); loadPapers(); } } }, h('span', { class: 'palette-key' }, list.name), h('span', null, list.kind || 'query')), h('button', { class: 'icon-button', type: 'button', ariaLabel: `Delete ${list.name}`, onclick: () => deleteSmartList(list) }, '×'))) : [h('div', { class: 'empty' }, 'No saved lists.')];
    const saved = h('div', { class: 'palette-section' }, h('div', { class: 'panel-title' }, 'SMART LISTS'), ...savedRows, h('div', { class: 'palette-save' }, h('input', { id: 'palette-list-name', 'data-focus-key': 'palette-list-name', class: 'input', value: state.paletteListName, placeholder: 'name current query', ariaLabel: 'Smart list name', oninput: event => { state.paletteListName = event.target.value; } }), h('button', { class: 'btn btn-primary', type: 'button', onclick: saveQueryList }, 'SAVE QUERY')));
    const help = h('div', { class: 'palette-section' }, h('div', { class: 'panel-title' }, 'QUERY SYNTAX'), h('div', { class: 'syntax' }, syntaxHelp()));
    backdrop.appendChild(h('div', { class: 'palette' }, search, actions, saved, help));
    return backdrop;
  }

  function renderScreen() {
    if (state.screen === 'shared') return sharing.renderView();
    if (state.screen === 'admin') return accounts.renderAdmin();
    if (state.screen === 'account') return accounts.renderAccount(renderThemeSelector(), renderPasskeys());
    if (state.screen === 'stats') return renderStats();
    if (state.screen === 'add') return renderAdd();
    if (state.screen === 'export') return renderExport();
    if (state.screen === 'topics') return renderTopics();
    if (state.screen === 'passkeys') return renderPasskeys();
    if (state.screen === 'inbox') return renderInbox();
    if (state.screen === 'claude') return claude.renderPage();
    return renderLibrary();
  }
  function render() {
    const restore = captureRenderState();
    const paletteHadFocus = Boolean(restore.focus && restore.focus.key === 'palette-input');
    document.querySelectorAll('.palette-backdrop').forEach(node => node.remove());
    if (state.booting) { clear(root); root.appendChild(h('div', { class: 'loading-state' }, 'Loading Corpus…')); return; }
    if (accounts.hasInvitation()) { clear(root); root.appendChild(accounts.renderInvitation()); restoreRenderState(restore); return; }
    if (state.config.auth_required && (!state.session || !state.session.authenticated)) { renderGate(); return; }
    clear(root);
    root.appendChild(renderHeader());
    root.appendChild(renderScreen());
    const palette = renderPalette();
    if (palette) document.body.appendChild(palette);
    restoreRenderState(restore);
    // Focus synchronously: a deferred select() can arrive between the first
    // and second keystrokes when the palette is opened with ⌘K.
    const input = document.getElementById('palette-input');
    if (input && !paletteHadFocus) { input.focus({ preventScroll: true }); input.select(); }
  }

  function renderGate() {
    clear(root);
    const hasPasskey = passkeysAvailable() && state.config.passkeys.registered;
    const passkey = hasPasskey ? h('div', { class: 'gate-passkey' },
      h('button', { class: 'btn btn-primary', type: 'button', disabled: state.passkeyLoginBusy || state.passwordLoginBusy, onclick: signInWithPasskey }, state.passkeyLoginBusy ? 'WAITING FOR PASSKEY…' : 'SIGN IN WITH PASSKEY'),
      state.passkeyLoginBusy ? h('button', { class: 'btn', type: 'button', onclick: cancelPasskeyLogin }, 'USE PASSWORD') : null,
      state.passkeyLoginError ? h('p', { class: 'gate-passkey-error', role: 'status' }, state.passkeyLoginError) : null,
      h('div', { class: 'gate-divider' }, 'or use your password')
    ) : null;
    const form = h('form', { class: 'gate-form', onsubmit: event => { event.preventDefault(); signInWithPassword(); } },
      h('div', { class: 'gate-brand' }, 'Corpus'), h('div', { class: 'gate-copy' }, 'Sign in to your research library.'), passkey,
      h('label', { for: 'login-email' }, 'EMAIL'), h('input', { class: 'input', id: 'login-email', type: 'email', autocomplete: 'username', value: state.loginEmail, placeholder: 'Leave blank for the administrator', oninput: event => { state.loginEmail = event.target.value; }, onchange: refreshLoginAccount }),
      h('label', { for: 'password' }, 'PASSWORD'), h('input', { class: 'input', id: 'password', type: 'password', autocomplete: 'current-password', value: state.loginPassword, required: true, oninput: event => { state.loginPassword = event.target.value; } }),
      h('button', { class: 'btn btn-primary', type: 'submit', disabled: state.passwordLoginBusy }, 'ENTER')
    );
    root.appendChild(h('main', { class: 'gate' }, form));
    if (!state.passkeyLoginBusy) window.requestAnimationFrame(() => { const input = document.getElementById('password'); if (input) input.focus(); });
  }
  async function logout() {
    autoPasskeyAttempted = true;
    cancelPasskeyLogin();
    try {
      await api('/api/logout', { method: 'POST' });
      state.session = { authenticated: false };
      sharing.reset();
      state.papers = []; state.selectedDetail = null; state.selectedId = null;
      state.stats = null; state.topics = []; state.smartLists = [];
      state.form = null; state.sql.result = null; state.export.preview = '';
      state.inbox.papers = []; state.inbox.detail = null;
      state.passkeySettings.password = ''; state.passkeySettings.keys = [];
      render();
    } catch (error) { toast(getError(error), true); }
  }

  function moveSelection(delta) {
    if (!state.papers.length) return;
    let index = state.papers.findIndex(paper => String(paper.id) === String(state.selectedId));
    index = index < 0 ? 0 : Math.max(0, Math.min(state.papers.length - 1, index + delta));
    state.selectedId = state.papers[index].id;
    loadPaper(state.selectedId);
    render();
    const row = document.querySelector(`.paper-row:nth-child(${index + 2})`);
    if (row) row.focus();
  }
  function globalKeydown(event) {
    if (sharing.isManaging() || event.target.closest?.('#share-library-button, .sharing-nav')) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); state.palette = !state.palette; state.paletteFilter = ''; state.paletteIndex = 0; render(); return; }
    if (state.palette) return;
    const target = event.target;
    const editing = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
    if (state.screen === 'add' && (state.routePaperId || capture.state.mode === 'manual') && !editing && /^[0-9]$/.test(event.key) && state.form) {
      const key = state.form.activeScore || SCORE_KEYS[0];
      state.form.scores[key] = Number(event.key);
      render();
      return;
    }
    if (editing) return;
    if (state.screen === 'inbox') {
      if (event.key === 'j' || event.key === 'k') { event.preventDefault(); moveInboxSelection(event.key === 'j' ? 1 : -1); }
      else if (event.key === 'a' && state.inbox.detail && state.inbox.detail.admission === 'pending') { event.preventDefault(); decideInbox('approve'); }
      else if (event.key === 'd' && state.inbox.detail && state.inbox.detail.admission === 'pending') { event.preventDefault(); decideInbox('dismiss'); }
      else if (event.key === 'u') { event.preventDefault(); undoInboxDecision(); }
      return;
    }
    if (state.screen !== 'library') return;
    if (event.key === 'j') { event.preventDefault(); moveSelection(1); }
    else if (event.key === 'k') { event.preventDefault(); moveSelection(-1); }
    else if (event.key === 'Enter' && state.selectedId) { event.preventDefault(); const paper = state.selectedDetail || state.papers.find(row => String(row.id) === String(state.selectedId)); if (event.shiftKey) openPdf(paper); else openCanonical(paper); }
  }

  async function bootstrap() {
    const route = routeFromLocation();
    state.screen = route.screen;
    state.routePaperId = route.paperId;
    try {
      const [config, session] = await Promise.all([api('/api/config?email=' + encodeURIComponent(state.loginEmail)), api('/api/session')]);
      state.config = { fields: Array.isArray(config && config.fields) ? config.fields : [], auth_required: Boolean(config && config.auth_required), passkeys: config.passkeys || { enabled: false, registered: false }, ai_review: config && config.ai_review || null };
      state.session = session || { authenticated: !state.config.auth_required };
      if (accounts.hasInvitation()) { await accounts.inspect(); state.booting = false; render(); return; }
      state.booting = false;
      render();
      if (state.config.auth_required && !state.session.authenticated) { tryDefaultPasskey(); return; }
      loadSmartLists();
      if (route.screen === 'shared') sharing.refresh().catch(() => {});
      // The header's ingest summary is useful on every screen, including the
      // initial library route, so fetch its shared source immediately.
      loadStats();
      if (claude.available() && route.screen !== 'claude') claude.refresh();
      activateRoute(route);
    } catch (error) {
      state.booting = false;
      state.bootError = getError(error);
      state.config.auth_required = false;
      render();
      toast(state.bootError, true);
    }
  }

  // Dropping PDFs anywhere in the signed-in app imports them on the Add screen.
  const signedIn = () => Boolean(state.session && state.session.authenticated) || (!state.config.auth_required && !state.booting);
  const carriesFiles = event => Boolean(event.dataTransfer && [...(event.dataTransfer.types || [])].includes('Files'));
  let dragDepth = 0;
  function showDropTarget(visible) { document.body.classList.toggle('pdf-drop-active', visible); }
  window.addEventListener('dragenter', event => {
    if (!carriesFiles(event) || !signedIn()) return;
    event.preventDefault(); dragDepth += 1; showDropTarget(true);
  });
  window.addEventListener('dragover', event => {
    if (!carriesFiles(event) || !signedIn()) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', event => {
    if (!carriesFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) showDropTarget(false);
  });
  window.addEventListener('drop', event => {
    dragDepth = 0; showDropTarget(false);
    if (!carriesFiles(event) || !signedIn()) return;
    event.preventDefault();
    const files = [...event.dataTransfer.files];
    if (!files.some(file => file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''))) { toast('Only PDF files can be imported', true); return; }
    if (state.screen !== 'add' || state.routePaperId) navigate('add');
    capture.importPdfs(files);
  });
  window.addEventListener('popstate', () => activateRoute(routeFromLocation()));
  window.addEventListener('focus', refreshDiscoveries);
  document.addEventListener('visibilitychange', refreshDiscoveries);
  window.setInterval(refreshDiscoveries, 60000);
  document.addEventListener('keydown', globalKeydown);
  bootstrap();
})();
