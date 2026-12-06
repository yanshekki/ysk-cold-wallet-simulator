const BRAND_LABEL = {
  ledger: 'Ledger',
  trezor: 'Trezor',
  onekey: 'OneKey',
};

const HID_COPY = {
  idle: 'hidIdle',
  up: 'hidUp',
  skipped: 'hidSkipped',
  failed: 'hidFailed',
};

const PHASE_COPY = {
  idle: 'idle',
  scanning: 'scanning',
  connecting: 'connecting',
  gatt: 'gatt',
  hid: 'hid',
  error: 'error',
};

const LOG_FONT_MIN = 10;
const LOG_FONT_MAX = 16;
const EINK_MODELS = new Set(['stax', 'flex', 'gen5']);
const TOUCH_MODELS = new Set(['safe7', 'pro', 'pro2', 'touch', 'neo']);

function $(id) {
  return document.getElementById(id);
}

function pad(value, size = 2) {
  return String(value).padStart(size, '0');
}

function formatClock(running, startedAt, now) {
  if (!running || !startedAt) {
    return 'IDLE';
  }
  const total = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

function formatHex(value) {
  return `0x${value.toString(16)}`;
}

function formatTime(at) {
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

function screenStyleFor(modelId) {
  if (!modelId) {
    return 'oled';
  }
  if (EINK_MODELS.has(modelId)) {
    return 'eink';
  }
  if (TOUCH_MODELS.has(modelId)) {
    return 'touch';
  }
  return 'oled';
}

function rssiMeter(rssi) {
  if (typeof rssi !== 'number' || !Number.isFinite(rssi)) {
    return '—';
  }
  const bars =
    rssi >= -55 ? '▂▄▆█' : rssi >= -68 ? '▂▄▆░' : rssi >= -80 ? '▂▄░░' : '▂░░░';
  return `${bars} ${rssi} dBm`;
}

function inferChannel(entry) {
  if (entry?.channel) {
    const ch = entry.channel.toLowerCase();
    return ch === 'err' ? 'error' : ch;
  }
  const text = String(entry?.line ?? entry ?? '').toLowerCase();
  if (/\bfail|error|not privileged|aborted/.test(text)) {
    return 'error';
  }
  if (text.includes('hid')) {
    return 'hid';
  }
  if (text.includes('gatt') || text.includes('notify') || text.includes('mtu=')) {
    return 'gatt';
  }
  if (text.includes('scan') || text.includes('found ') || text.includes('connecting') || text.includes('ble')) {
    return 'ble';
  }
  return 'app';
}

function buildMatcher(query, caseSensitive, regex) {
  if (!query) {
    return { test: () => true, source: null, flags: 'g', error: null };
  }
  try {
    const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const flags = caseSensitive ? 'g' : 'gi';
    const pattern = new RegExp(source, flags);
    return {
      test: (text) => {
        pattern.lastIndex = 0;
        return pattern.test(text);
      },
      source,
      flags,
      error: null,
    };
  } catch {
    return { test: () => false, source: null, flags: 'g', error: 'Invalid regex' };
  }
}

function paint(text, highlight) {
  const frag = document.createDocumentFragment();
  if (!highlight) {
    frag.append(text);
    return frag;
  }
  const flags = highlight.flags.includes('g') ? highlight.flags : `${highlight.flags}g`;
  const pattern = new RegExp(highlight.source, flags);
  let last = 0;
  let match = pattern.exec(text);
  while (match) {
    if (match.index > last) {
      frag.append(text.slice(last, match.index));
    }
    const hit = document.createElement('mark');
    hit.className = 'hit';
    hit.textContent = match[0];
    frag.append(hit);
    last = match.index + match[0].length;
    if (match[0].length === 0) {
      pattern.lastIndex += 1;
    }
    match = pattern.exec(text);
  }
  if (last < text.length) {
    frag.append(text.slice(last));
  }
  return frag;
}

function stepMatchIndex(current, count, delta) {
  if (count <= 0) {
    return 0;
  }
  return (current + delta + count * 10) % count;
}

const state = {
  lang: loadLang(),
  view: 'workbench',
  tab: 'proxy',
  status: null,
  settings: {
    autoStart: false,
    scanMs: 4000,
    skipHid: false,
    trezordPort: 21325,
    logCap: 1000,
    decodeLogs: true,
    keepInMenuBar: true,
    bookmarks: [],
  },
  diagnostics: null,
  startedAt: 0,
  sseDisconnected: false,
  filter: 'all',
  query: '',
  caseSensitive: false,
  regex: false,
  wrap: true,
  follow: true,
  decodeLogs: true,
  fontSize: Number(localStorage.getItem('cws-proxy-font') || 12) || 12,
  matchIndex: 0,
  lab: null,
  labKey: '',
  labBrand: 'ledger',
  labSection: '',
  labBusy: false,
  labResult: '',
  labResultAt: 0,
  labError: false,
  labEditor: null,
  lastInvocation: null,
  wasPairing: false,
  toastTimer: null,
};

function setStatusContent(el, boldText, trailingText) {
  if (!el) {
    return;
  }
  el.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = boldText;
  el.append(strong);
  if (trailingText) {
    el.append(document.createTextNode(` ${trailingText}`));
  }
}

function showToast(msg) {
  const toast = $('toast');
  if (!toast) {
    return;
  }
  toast.textContent = msg;
  toast.classList.remove('hidden');
  if (state.toastTimer) {
    clearTimeout(state.toastTimer);
  }
  state.toastTimer = setTimeout(() => {
    toast.classList.add('hidden');
  }, 1600);
}

function t(key) {
  return (COPY[state.lang] ?? COPY.en)[key] ?? COPY.en[key] ?? key;
}

function labActionTitle(action) {
  return state.lang === 'zh-HK' ? action.zh : action.en;
}

function visibleLogs(status) {
  const chronological = (status?.logs ?? []).slice().reverse();
  const filtered =
    state.filter === 'all'
      ? chronological
      : chronological.filter((entry) => inferChannel(entry) === state.filter);
  const matcher = buildMatcher(state.query, state.caseSensitive, state.regex);
  const searching = Boolean(state.query) && !matcher.error;
  const matched = searching
    ? filtered.filter((entry) =>
        matcher.test(`${formatTime(entry.at)} ${entry.decoded ?? ''} ${entry.line}`),
      )
    : filtered;
  return { matcher, searching, filtered, matched, visible: searching ? matched : filtered };
}

function setView(view) {
  state.view = view;
  const isSettings = view === 'settings';
  $('nav-workbench')?.classList.toggle('on', !isSettings);
  $('nav-settings')?.classList.toggle('on', isSettings);
  $('view-workbench')?.classList.toggle('hidden', isSettings);
  $('pane-settings')?.classList.toggle('hidden', !isSettings);
  if (isSettings) {
    void fetchSettings();
    void fetchDiagnostics();
  } else {
    renderLogs();
  }
}

function setTab(tab) {
  state.tab = tab;
  for (const id of ['proxy', 'lab', 'console', 'settings']) {
    const btn = $(`tab-${id}`);
    if (btn) {
      btn.classList.toggle('on', tab === id);
      btn.setAttribute('aria-selected', tab === id ? 'true' : 'false');
    }
  }
  if (tab === 'settings') {
    setView('settings');
    return;
  }
  setView('workbench');
  $('pane-proxy')?.classList.toggle('hidden', tab !== 'proxy');
  $('pane-lab')?.classList.toggle('hidden', tab !== 'lab');
  $('pane-console')?.classList.toggle('hidden', tab !== 'console');
  if (tab === 'console') {
    renderLogs();
  }
  if (tab === 'lab') {
    void fetchLabCatalog();
  }
}

function renderCopy() {
  $('kicker').textContent = t('kicker');
  $('nav-workbench').textContent = t('navWorkbench');
  $('nav-settings').textContent = `⚙ ${t('navSettings')}`;
  $('sse-banner').textContent = t('sseOffline');
  const langLabelEl = $('lang-label');
  if (langLabelEl) {
    langLabelEl.textContent = t('lang');
  }
  renderPower();
  $('pair').textContent = t('pairingSubmit');
  $('pairing-label').textContent = t('pairing');
  $('tab-proxy').textContent = t('tabProxy');
  $('tab-lab').textContent = t('tabLab');
  $('tab-console-label').textContent = t('tabConsole');
  $('tab-settings').textContent = t('tabSettings');
  $('lab-kicker').textContent = t('labKicker');
  $('lab-replay').textContent = `↻ ${t('labReplay')}`;
  $('lab-faucet').textContent = t('labFaucet');
  $('lab-run').textContent = t('labRun');
  $('lab-close').textContent = t('labClose');
  $('lab-label-path').textContent = t('labPath');
  $('lab-label-utf8').textContent = t('labUtf8');
  $('lab-label-hex').textContent = t('labHex');
  $('raw-apdu-title').textContent = t('rawApduTitle');
  $('raw-apdu-input').placeholder = t('rawApduPlaceholder');
  $('raw-apdu-send').textContent = t('rawApduSend');
  $('filter-all').textContent = t('all');
  $('log-decode').textContent = t('decode');
  $('log-wrap').textContent = t('wrap');
  $('log-follow').textContent = t('follow');
  $('log-search').placeholder = t('search');
  $('log-prev').title = t('prev');
  $('log-next').title = t('next');
  $('log-copy-line').textContent = t('copyLine');
  $('log-copy-match').textContent = t('copyMatch');
  $('log-copy-all').textContent = t('copyAll');
  $('log-export').textContent = t('export');
  $('log-clear').textContent = t('clear');
  $('log-latest').textContent = t('latest');
  $('devices-title').textContent = t('devicesTitle');
  $('ble-rescan').textContent = t('rescan');
  $('ble-unlock').textContent = t('unlockChange');
  $('ble-bookmark-save').textContent = `★ ${t('saveBookmark')}`;
  $('label-phone').textContent = t('phone');
  $('label-uuid').textContent = t('uuid');
  $('label-vid').textContent = t('vid');
  $('label-mtu').textContent = t('mtu');
  $('label-mtu-inline').textContent = t('mtu');
  $('label-hid').textContent = t('hidLabel');
  $('label-trezord').textContent = t('trezord');

  // Settings copy
  $('settings-display-title').textContent = t('settingsDisplayTitle');
  $('settings-display-desc').textContent = t('settingsDisplayDesc');
  $('settings-font-label').textContent = t('settingsFontLabel');
  $('settings-wrap-label').textContent = t('settingsWrapLabel');
  $('settings-follow-label').textContent = t('settingsFollowLabel');
  $('settings-decode-label').textContent = t('settingsDecodeLabel');
  $('settings-log-cap-label').textContent = t('settingsLogCapLabel');
  $('settings-ble-title').textContent = t('settingsBleTitle');
  $('settings-ble-desc').textContent = t('settingsBleDesc');
  $('settings-auto-start-label').textContent = t('settingsAutoStartLabel');
  $('settings-scan-ms-label').textContent = t('settingsScanMsLabel');
  $('settings-menubar-label').textContent = t('settingsMenuBarLabel');
  $('bookmarks-title').textContent = t('bookmarksTitle');
  $('settings-clear-lock').textContent = t('settingsClearLock');
  $('settings-transport-title').textContent = t('settingsTransportTitle');
  $('settings-transport-desc').textContent = t('settingsTransportDesc');
  $('settings-hid-enabled-label').textContent = t('settingsHidEnabledLabel');
  $('settings-trezord-port-label').textContent = t('settingsTrezordPortLabel');
  $('settings-apply-port').textContent = t('settingsApplyPort');
  $('settings-doctor-title').textContent = t('settingsDoctorTitle');
  $('settings-doctor-desc').textContent = t('settingsDoctorDesc');
  $('doctor-refresh').textContent = t('doctorRefresh');
  $('doctor-export').textContent = t('doctorExport');
  $('webhid-test-btn').textContent = t('webhidTestBtn');
  $('settings-reset').textContent = t('settingsReset');

  const langSelect = $('lang-select');
  if (langSelect) {
    langSelect.value = state.lang;
    langSelect.setAttribute('aria-label', t('lang'));
  }
  document.documentElement.lang = state.lang === 'zh-HK' ? 'zh-HK' : state.lang;
  document.documentElement.dir = state.lang === 'ar' ? 'rtl' : 'ltr';
  renderSettingsControls();
  if (state.status) {
    renderStatus(state.status);
  }
  renderLab();
  renderDiagnostics();
}

function renderStatus(status) {
  state.status = status;
  if (status.running) {
    state.startedAt = status.startedAt || state.startedAt || Date.now();
  } else {
    state.startedAt = 0;
  }
  const live = status.radio !== 'IDLE';
  $('clock').textContent = formatClock(status.running, state.startedAt, Date.now());
  $('clock').classList.toggle('locked', !status.running);
  $('radio').textContent = status.radio;
  $('radio').parentElement.classList.toggle('on', live);
  $('pip').classList.toggle('on', live);
  $('host').textContent = status.phoneName || status.targetName || t('noPhone');

  const telemetry = $('telemetry');
  const tx = status.txCount ?? 0;
  const rx = status.rxCount ?? 0;
  if (status.running && (tx > 0 || rx > 0)) {
    const rttPart = status.lastRttMs != null ? ` · ${status.lastRttMs}ms` : '';
    telemetry.textContent = `TX ${tx} · RX ${rx}${rttPart}`;
    telemetry.classList.remove('hidden');
  } else {
    telemetry.classList.add('hidden');
  }

  const chip = $('chip');
  if (status.brand) {
    chip.textContent = BRAND_LABEL[status.brand] ?? status.brand;
    chip.classList.remove('hidden');
    chip.classList.toggle('on', live);
  } else {
    chip.classList.add('hidden');
  }

  const card = $('card');
  card.classList.remove('ledger', 'trezor', 'onekey');
  if (status.brand) {
    card.classList.add(status.brand);
  }
  card.dataset.screenStyle = screenStyleFor(status.modelId);
  $('brand').textContent = status.brand ? BRAND_LABEL[status.brand] ?? status.brand : '—';
  $('protocol').textContent = status.protocol ?? '';
  $('model').textContent = status.modelName ?? '—';
  $('hw-phone-sub').textContent = status.phoneName || status.targetName || t('subtitle');

  const appPill = $('open-app-pill');
  if (status.openAppName) {
    appPill.textContent = status.openAppName;
    appPill.classList.remove('hidden');
  } else {
    appPill.classList.add('hidden');
  }

  $('phone').textContent = status.phoneName || '—';
  $('uuid').textContent = status.serviceUUID || '—';
  $('vidpid').textContent =
    status.vendorId != null && status.productId != null
      ? `${formatHex(status.vendorId)} / ${formatHex(status.productId)}`
      : '—';
  const mtuText = status.mtu != null ? `${status.mtu}B` : '—';
  $('mtu').textContent = status.mtu != null ? String(status.mtu) : '—';
  $('mtu-inline').textContent = mtuText;
  $('hid').textContent = t(HID_COPY[status.hid] ?? 'hidIdle');

  const hidError = $('hid-error');
  if (status.hidError) {
    hidError.textContent = status.hidError;
    hidError.classList.remove('hidden');
  } else {
    hidError.classList.add('hidden');
  }
  const trezordRow = $('trezord-row');
  if (status.trezord) {
    trezordRow.classList.remove('hidden');
    $('trezord').textContent = status.trezord;
  } else {
    trezordRow.classList.add('hidden');
  }

  const phase = $('phase');
  let phaseKey = PHASE_COPY[status.phase] ?? 'idle';
  if (
    status.running &&
    !status.locked &&
    (status.phase === 'scanning' || status.phase === 'hid') &&
    !status.phoneName
  ) {
    phaseKey = 'waitingPick';
  }
  if (status.phase === 'error' && status.error) {
    phase.className = 'status error';
    setStatusContent(phase, t('error'), status.error);
  } else if (!status.nativeOk) {
    phase.className = 'status error';
    setStatusContent(phase, t('error'), t('nativeMissing'));
  } else {
    phase.className = 'status';
    setStatusContent(phase, t(phaseKey));
  }

  const pairing = $('pairing');
  const nowPairing = Boolean(status.pairing);
  pairing.classList.toggle('hidden', !nowPairing);
  pairing.hidden = !nowPairing;
  if (nowPairing && !state.wasPairing) {
    $('pairing-error')?.classList.add('hidden');
    requestAnimationFrame(() => $('code')?.focus());
  }
  state.wasPairing = nowPairing;

  renderPower();
  renderDevices(status);
  maybeRefreshLab(status);

  const countStr = String(status.logs.length);
  const hasLogs = status.logs.length > 0;
  for (const badgeId of ['log-badge', 'mobile-log-badge']) {
    const badge = $(badgeId);
    if (badge) {
      badge.textContent = countStr;
      badge.classList.toggle('hidden', !hasLogs);
    }
  }
  renderLogs();
}

function findBookmark(id) {
  return (state.settings?.bookmarks ?? []).find((item) => item.id === id);
}

function renderDevices(status) {
  const locked = Boolean(status.locked && status.targetId);
  const badge = $('devices-lock');
  badge.textContent = locked ? t('locked') : t('unlocked');
  badge.classList.toggle('on', locked);

  const hint = $('devices-hint');
  if (locked && !status.phoneName) {
    hint.textContent = status.running ? t('lockedWait') : t('savedLock');
  } else if (!locked) {
    hint.textContent = t('pickDevice');
  } else {
    hint.textContent = t('lockedWait');
  }

  const savedTarget = status.targetId ? findBookmark(status.targetId) : null;
  const targetName = savedTarget?.alias || status.targetName || status.phoneName;
  $('devices-target').textContent = targetName
    ? `${t('targetLabel')}: ${targetName}${status.targetId ? ` · ${status.targetId}` : ''}`
    : `${t('targetLabel')}: —`;

  const linked = Boolean(status.running && status.phoneName);
  $('ble-rescan').disabled = !status.running || linked;
  $('ble-unlock').disabled = !locked;
  $('ble-bookmark-save').classList.toggle('hidden', !locked);

  // Saved Bookmark Quick Chips
  const bar = $('bookmark-bar');
  const bookmarks = state.settings?.bookmarks ?? [];
  bar.replaceChildren();
  bar.classList.toggle('hidden', bookmarks.length === 0);
  for (const bm of bookmarks) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'bookmark-chip';
    chip.classList.toggle('on', locked && status.targetId === bm.id);
    chip.dataset.bleId = bm.id;
    chip.dataset.testid = `bookmark-chip-${bm.id}`;
    chip.textContent = `★ ${bm.alias}`;
    chip.addEventListener('click', () => {
      void post('/ble/select', { id: bm.id }).catch(() => undefined);
    });
    bar.append(chip);
  }

  const list = $('device-list');
  list.replaceChildren();
  const nearby = Array.isArray(status.nearby) ? status.nearby : [];
  if (!nearby.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = status.running ? t('noDevices') : t('waitingPick');
    list.append(empty);
    return;
  }
  for (const device of nearby) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'device';
    button.dataset.bleId = device.id;
    button.dataset.testid = `ble-pick-${device.id}`;
    const current = locked && device.id === status.targetId;
    button.classList.toggle('on', current);
    button.disabled = current;

    const top = document.createElement('span');
    top.className = 'device-top';
    const bm = findBookmark(device.id);
    const name = document.createElement('span');
    name.className = 'device-name';
    name.textContent = bm ? `★ ${bm.alias} (${device.name || device.id})` : device.name || device.id;
    const rssi = document.createElement('span');
    rssi.className = 'rssi-pill';
    rssi.textContent = rssiMeter(device.rssi);
    top.append(name, rssi);

    const meta = document.createElement('span');
    meta.className = 'device-meta';
    const model = device.modelName || device.modelId || '';
    meta.textContent = [
      model,
      current ? t('locked') : locked ? t('switchDevice') : t('connectDevice'),
    ]
      .filter(Boolean)
      .join(' · ');

    const id = document.createElement('span');
    id.className = 'device-id';
    id.textContent = `${t('deviceId')}: ${device.id}`;
    button.append(top, meta, id);
    item.append(button);
    list.append(item);
  }
}

function renderLogs() {
  const status = state.status;
  const logs = $('logs');
  const { matcher, searching, matched, visible } = visibleLogs(status);
  if (state.matchIndex >= visible.length) {
    state.matchIndex = 0;
  }
  $('log-count').textContent =
    matcher.error ??
    (searching ? `${matched.length ? state.matchIndex + 1 : 0}/${matched.length}` : String(visible.length));
  $('log-wrap').classList.toggle('on', state.wrap);
  $('log-follow').classList.toggle('on', state.follow);
  $('log-decode').classList.toggle('on', state.decodeLogs);
  $('log-case').classList.toggle('on', state.caseSensitive);
  $('log-regex').classList.toggle('on', state.regex);
  $('settings-font-value').textContent = `${state.fontSize}px`;
  for (const button of document.querySelectorAll('[data-filter]')) {
    button.classList.toggle('on', button.dataset.filter === state.filter);
  }
  $('log-prev').disabled = !searching || matched.length === 0;
  $('log-next').disabled = !searching || matched.length === 0;
  logs.replaceChildren();
  logs.style.fontSize = `${state.fontSize}px`;
  if (!visible.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = t('waiting');
    logs.append(empty);
    return;
  }
  const highlight = matcher.source ? new RegExp(matcher.source, matcher.flags) : null;
  visible.forEach((entry, index) => {
    const item = document.createElement('li');
    item.dataset.id = entry.id;
    if (!state.wrap) {
      item.classList.add('nowrap');
    }
    if (searching && index === state.matchIndex) {
      item.classList.add('active');
    }
    const gutter = document.createElement('span');
    gutter.className = 'gutter';
    const ts = document.createElement('span');
    ts.className = 'ts';
    ts.textContent = formatTime(entry.at);
    const channel = document.createElement('span');
    const name = inferChannel(entry);
    channel.className = `channel ${name}`;
    channel.textContent = name === 'error' ? 'ERR' : name.toUpperCase();
    gutter.append(ts, channel);
    if (typeof entry.deltaMs === 'number') {
      const delta = document.createElement('span');
      delta.className = 'delta-pill';
      delta.textContent = `+${entry.deltaMs}ms`;
      gutter.append(delta);
    }
    item.append(gutter);

    const hasDecoded = state.decodeLogs && Boolean(entry.decoded);
    if (hasDecoded) {
      const decodedEl = document.createElement('span');
      decodedEl.className = 'decoded-line';
      decodedEl.append(paint(entry.decoded, highlight));
      item.append(decodedEl);
    }
    const body = document.createElement('span');
    body.className = hasDecoded ? 'body subdued' : 'body';
    body.append(paint(entry.line, highlight));
    item.append(body);
    item.addEventListener('click', () => {
      const copyLine = entry.decoded ? `${entry.decoded} | ${entry.line}` : entry.line;
      void copyText(`${formatTime(entry.at)} ${copyLine}`);
    });
    logs.append(item);
  });
  if (searching && visible.length) {
    logs.children[state.matchIndex]?.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (state.follow) {
    logs.scrollTop = logs.scrollHeight;
  }
}

function formatLogText(entries) {
  return entries
    .map((entry) => {
      const ch = inferChannel(entry).toUpperCase();
      const dec = entry.decoded ? ` [${entry.decoded}]` : '';
      return `${formatTime(entry.at)} ${ch}${dec} ${entry.line}`;
    })
    .join('\n');
}

async function copyText(text) {
  if (!text) {
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  showToast(t('copied'));
}

function downloadText(name, text) {
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

async function post(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'X-CWS-Proxy': '1',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || response.statusText);
  }
  const type = response.headers.get('content-type') ?? '';
  if (type.includes('application/json')) {
    return response.json();
  }
  return undefined;
}

function renderPower() {
  const power = $('power');
  const running = Boolean(state.status?.running);
  power.textContent = running ? t('stop') : t('start');
  power.classList.toggle('primary', !running);
  power.classList.toggle('danger', running);
}

function bindPower() {
  const button = $('power');
  let last = 0;
  const fire = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const now = Date.now();
    if (event.type === 'click' && now - last < 300) {
      return;
    }
    last = now;
    void post(state.status?.running ? '/stop' : '/start').catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      const phase = $('phase');
      if (phase) {
        phase.className = 'status error';
        setStatusContent(phase, t('error'), message);
      }
    });
  };
  button.addEventListener('pointerdown', fire);
  button.addEventListener('click', fire);
}

async function fetchSettings() {
  try {
    const res = await fetch('/settings');
    if (!res.ok) {
      return;
    }
    const next = await res.json();
    applySettingsSnapshot(next);
  } catch {
    // ignore transient offline
  }
}

function applySettingsSnapshot(next) {
  if (!next || typeof next !== 'object') {
    return;
  }
  state.settings = next;
  if (typeof next.decodeLogs === 'boolean') {
    state.decodeLogs = next.decodeLogs;
  }
  renderSettingsControls();
  if (state.status) {
    renderDevices(state.status);
    renderLogs();
  }
}

async function updateServerSettings(patch) {
  try {
    const res = await post('/settings', patch);
    if (res?.settings) {
      applySettingsSnapshot(res.settings);
      showToast(t('settingsSaved'));
      if (state.view === 'settings') {
        void fetchDiagnostics();
      }
    }
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error));
  }
}

function renderSettingsControls() {
  const s = state.settings;
  if ($('settings-auto-start')) $('settings-auto-start').checked = Boolean(s.autoStart);
  if ($('settings-scan-ms')) $('settings-scan-ms').value = String(s.scanMs ?? 4000);
  if ($('settings-menubar')) $('settings-menubar').checked = Boolean(s.keepInMenuBar ?? true);
  if ($('settings-hid-enabled')) $('settings-hid-enabled').checked = !s.skipHid;
  if ($('settings-trezord-port')) $('settings-trezord-port').value = String(s.trezordPort ?? 21325);
  if ($('settings-log-cap')) $('settings-log-cap').value = String(s.logCap ?? 1000);
  if ($('settings-decode-toggle')) $('settings-decode-toggle').checked = Boolean(state.decodeLogs);
  if ($('settings-font-value')) $('settings-font-value').textContent = `${state.fontSize}px`;

  const list = $('settings-bookmarks-list');
  if (!list) {
    return;
  }
  list.replaceChildren();
  const bookmarks = s.bookmarks ?? [];
  if (!bookmarks.length) {
    const empty = document.createElement('li');
    empty.className = 'settings-desc';
    empty.textContent = t('noBookmarks');
    list.append(empty);
    return;
  }
  for (const bm of bookmarks) {
    const li = document.createElement('li');
    li.className = 'bookmark-manage-item';
    const meta = document.createElement('div');
    meta.className = 'bookmark-manage-meta';
    const strong = document.createElement('strong');
    strong.textContent = bm.alias;
    const sub = document.createElement('span');
    sub.textContent = `${bm.name} · ${bm.id}`;
    meta.append(strong, sub);

    const actions = document.createElement('div');
    actions.className = 'bookmark-manage-actions';
    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'log-chip';
    pickBtn.textContent = t('connectDevice');
    pickBtn.addEventListener('click', () => {
      void post('/ble/select', { id: bm.id });
      setView('workbench');
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'log-action danger';
    delBtn.dataset.testid = `bookmark-delete-${bm.id}`;
    delBtn.textContent = t('removeBookmark');
    delBtn.addEventListener('click', async () => {
      const res = await post('/ble/bookmark', { action: 'delete', id: bm.id });
      if (res?.settings) {
        applySettingsSnapshot(res.settings);
      }
    });
    actions.append(pickBtn, delBtn);
    li.append(meta, actions);
    list.append(li);
  }
}

async function fetchDiagnostics() {
  try {
    const res = await fetch('/diagnostics');
    if (!res.ok) {
      return;
    }
    state.diagnostics = await res.json();
    renderDiagnostics();
  } catch {
    // ignore
  }
}

function renderDiagnostics() {
  const list = $('doctor-list');
  if (!list) {
    return;
  }
  list.replaceChildren();
  const items = state.diagnostics?.items ?? [];
  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'doctor-item';
    const head = document.createElement('div');
    head.className = 'doctor-head';
    const label = document.createElement('strong');
    label.textContent = item.id.toUpperCase();
    const badge = document.createElement('span');
    badge.className = `doctor-badge ${item.level}`;
    badge.textContent = item.level;
    head.append(label, badge);

    const detail = document.createElement('span');
    detail.className = 'settings-desc';
    detail.textContent = item.detail;
    li.append(head, detail);

    if (item.remediation) {
      const rem = document.createElement('div');
      rem.className = 'doctor-remediation';
      rem.textContent = item.remediation;
      rem.addEventListener('click', () => void copyText(item.remediation));
      li.append(rem);
    }
    list.append(li);
  }
}

function maybeRefreshLab(status) {
  const key = `${status.brand ?? ''}:${status.phase}:${status.running}:${status.labReady ? 1 : 0}:${status.hid ?? ''}`;
  if (key === state.labKey && state.lab) {
    renderLab();
    return;
  }
  state.labKey = key;
  void fetchLabCatalog();
}

function labBrandQuery() {
  return state.status?.brand || state.labBrand || 'ledger';
}

async function fetchLabCatalog() {
  try {
    const response = await fetch(`/lab/catalog?brand=${encodeURIComponent(labBrandQuery())}`);
    if (!response.ok) {
      return;
    }
    state.lab = await response.json();
  } catch {
    return;
  }
  if (state.lab?.brand) {
    state.labBrand = state.lab.brand;
  }
  const sections = state.lab?.sections ?? [];
  if (!sections.some((section) => section.id === state.labSection)) {
    state.labSection = sections[0]?.id ?? '';
  }
  renderLab();
}

function renderLab() {
  const catalog = state.lab;
  const ready = Boolean(catalog?.ready);
  const locked = Boolean(catalog?.connectedBrand);
  const activeBrand = catalog?.brand ?? state.labBrand;
  const status = $('lab-status');
  status.className = state.labBusy ? 'status busy' : ready ? 'status' : 'status error';
  const waitCopy = state.status?.running ? 'labWaitPhone' : 'labNeedGatt';
  const statusCopy = state.labBusy ? 'labRunning' : ready ? 'labReady' : waitCopy;
  setStatusContent(status, t(statusCopy));

  const replayBtn = $('lab-replay');
  if (replayBtn) {
    replayBtn.classList.toggle('hidden', !state.lastInvocation);
    replayBtn.disabled = !ready || state.labBusy;
  }

  const brands = $('lab-brands');
  brands.replaceChildren();
  for (const brand of ['ledger', 'onekey', 'trezor']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.testid = `lab-brand-${brand}`;
    button.textContent = BRAND_LABEL[brand];
    button.classList.toggle('on', activeBrand === brand);
    button.disabled = locked && catalog?.connectedBrand !== brand;
    button.addEventListener('click', () => {
      if (locked) {
        return;
      }
      state.labBrand = brand;
      state.labSection = '';
      void fetchLabCatalog();
    });
    brands.append(button);
  }

  const sections = catalog?.sections ?? [];
  const nav = $('lab-sections');
  nav.replaceChildren();
  for (const section of sections) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.testid = `lab-section-${section.id}`;
    button.textContent = t(section.id) || section.id;
    button.classList.toggle('on', section.id === state.labSection);
    button.addEventListener('click', () => {
      state.labSection = section.id;
      renderLab();
    });
    nav.append(button);
  }

  const current = sections.find((section) => section.id === state.labSection) ?? sections[0];
  $('lab-section-title').textContent = current ? t(current.id) || current.id : '';
  const faucet = $('lab-net');
  const showFaucet = current?.id === 'near' && Boolean(catalog?.nearFaucet);
  faucet.classList.toggle('hidden', !showFaucet);
  if (showFaucet) {
    $('lab-faucet').href = catalog.nearFaucet;
  }

  const grid = $('lab-grid');
  grid.replaceChildren();
  for (const action of current?.actions ?? []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = action.id;
    button.dataset.testid = `lab-action-${action.id}`;
    button.textContent = labActionTitle(action);
    button.disabled = !ready || state.labBusy;
    button.addEventListener('click', () => {
      if (action.editor) {
        openLabEditor(action);
        return;
      }
      void runLabAction(action.id);
    });
    grid.append(button);
  }

  // Raw APDU box enabled when connected to Ledger
  const rawBox = $('raw-apdu-box');
  rawBox?.classList.toggle('hidden', activeBrand !== 'ledger');
  const rawSend = $('raw-apdu-send');
  if (rawSend) {
    rawSend.disabled = !ready || state.labBusy || activeBrand !== 'ledger';
  }

  const result = $('lab-result');
  const resultWrap = $('lab-result-wrap');
  if (state.labResult) {
    resultWrap?.classList.remove('hidden');
    result.classList.toggle('hidden', false);
    result.classList.toggle('error', state.labError);
    result.textContent = state.labResult;
    const metaEl = $('lab-result-meta');
    if (metaEl && state.labResultAt) {
      metaEl.textContent = `${state.labError ? t('error') : 'OK'} · ${formatTime(state.labResultAt)}`;
    }
    const copyBtn = $('lab-result-copy');
    if (copyBtn) {
      copyBtn.textContent = t('copyAll');
    }
  } else {
    resultWrap?.classList.add('hidden');
    result.classList.add('hidden');
  }
  renderLabEditor();
}

function openLabEditor(action) {
  state.labEditor = {
    id: action.id,
    title: labActionTitle(action),
    editor: action.editor,
  };
  $('lab-input-path').value = action.editor.path ?? '';
  $('lab-input-utf8').value = action.editor.utf8 ?? '';
  $('lab-input-hex').value = action.editor.hex ?? '';
  renderLabEditor();
}

function closeLabEditor() {
  state.labEditor = null;
  renderLabEditor();
}

function renderLabEditor() {
  const modal = $('lab-modal');
  const editor = state.labEditor;
  if (!editor) {
    modal.classList.add('hidden');
    modal.hidden = true;
    return;
  }
  modal.classList.remove('hidden');
  modal.hidden = false;
  $('lab-modal-title').textContent = editor.title;
  $('lab-field-path').classList.toggle('hidden', editor.editor.path === undefined);
  $('lab-field-utf8').classList.toggle('hidden', editor.editor.utf8 === undefined);
  $('lab-field-hex').classList.toggle('hidden', editor.editor.hex === undefined);
  const run = $('lab-run');
  run.textContent = state.labBusy ? t('labRunning') : t('labRun');
  run.disabled = state.labBusy;
  run.classList.toggle('busy', state.labBusy);
}

function extractErrorMessage(error) {
  let message = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(message);
    if (parsed && parsed.error) {
      message = parsed.error;
    }
  } catch {
    // keep raw
  }
  return message;
}

async function runLabAction(actionId, draft) {
  if (state.labBusy) {
    return;
  }
  state.lastInvocation = { kind: 'case', actionId, draft };
  state.labBusy = true;
  state.labError = false;
  state.labResult = '';
  closeLabEditor();
  renderLab();
  try {
    const body = await post('/lab/run', { actionId, draft });
    if (body && body.ok) {
      state.labResult = body.result ?? '';
      state.labError = false;
    } else {
      state.labResult = body?.error ?? 'lab failed';
      state.labError = true;
    }
  } catch (error) {
    state.labResult = extractErrorMessage(error);
    state.labError = true;
  } finally {
    state.labBusy = false;
    state.labResultAt = Date.now();
    renderLab();
  }
}

async function runRawApdu(hex) {
  const trimmed = String(hex ?? '').trim();
  if (!trimmed || state.labBusy) {
    return;
  }
  state.lastInvocation = { kind: 'apdu', hex: trimmed };
  state.labBusy = true;
  state.labError = false;
  state.labResult = '';
  renderLab();
  try {
    const body = await post('/lab/raw-apdu', { hex: trimmed });
    if (body && body.ok) {
      state.labResult = body.result ?? '';
      state.labError = false;
    } else {
      state.labResult = body?.error ?? 'APDU failed';
      state.labError = true;
    }
  } catch (error) {
    state.labResult = extractErrorMessage(error);
    state.labError = true;
  } finally {
    state.labBusy = false;
    state.labResultAt = Date.now();
    renderLab();
  }
}

function connect() {
  const source = new EventSource('/events');
  source.onopen = () => {
    state.sseDisconnected = false;
    $('sse-banner')?.classList.add('hidden');
  };
  source.onerror = () => {
    state.sseDisconnected = true;
    $('sse-banner')?.classList.remove('hidden');
  };
  source.onmessage = (event) => {
    state.sseDisconnected = false;
    $('sse-banner')?.classList.add('hidden');
    try {
      renderStatus(JSON.parse(event.data));
    } catch {
      // ignore malformed frames
    }
  };
}

if (new URLSearchParams(location.search).get('native') === '1') {
  document.documentElement.classList.add('native-shell');
}

bindPower();
$('nav-workbench').addEventListener('click', () => setView('workbench'));
$('nav-settings').addEventListener('click', () => setView('settings'));

$('tab-proxy').addEventListener('click', () => setTab('proxy'));
$('tab-lab').addEventListener('click', () => setTab('lab'));
$('tab-console').addEventListener('click', () => setTab('console'));
$('tab-settings').addEventListener('click', () => setTab('settings'));

$('ble-rescan').addEventListener('click', () => {
  void post('/ble/rescan').catch((error) => {
    $('devices-hint').textContent = extractErrorMessage(error);
  });
});
$('ble-unlock').addEventListener('click', () => {
  void post('/ble/unlock').catch((error) => {
    $('devices-hint').textContent = extractErrorMessage(error);
  });
});
$('ble-bookmark-save').addEventListener('click', async () => {
  const s = state.status;
  if (!s?.targetId) {
    return;
  }
  const existing = findBookmark(s.targetId);
  const alias = existing?.alias || s.targetName || s.phoneName || s.targetId;
  try {
    const res = await post('/ble/bookmark', {
      action: 'save',
      id: s.targetId,
      alias,
      name: s.phoneName || s.targetName || s.targetId,
      brand: s.brand,
      modelId: s.modelId,
    });
    if (res?.settings) {
      applySettingsSnapshot(res.settings);
      showToast(t('settingsSaved'));
    }
  } catch (error) {
    showToast(extractErrorMessage(error));
  }
});

$('device-list').addEventListener('click', (event) => {
  const button = event.target.closest('[data-ble-id]');
  if (!button || button.disabled) {
    return;
  }
  const id = button.dataset.bleId;
  if (!id) {
    return;
  }
  void post('/ble/select', { id }).catch((error) => {
    $('devices-hint').textContent = extractErrorMessage(error);
  });
});

$('lab-replay').addEventListener('click', () => {
  if (!state.lastInvocation) {
    return;
  }
  if (state.lastInvocation.kind === 'apdu') {
    void runRawApdu(state.lastInvocation.hex);
  } else {
    void runLabAction(state.lastInvocation.actionId, state.lastInvocation.draft);
  }
});

for (const preset of document.querySelectorAll('.preset-chip')) {
  preset.addEventListener('click', () => {
    $('raw-apdu-input').value = preset.dataset.apdu || '';
  });
}
$('raw-apdu-send').addEventListener('click', () => {
  void runRawApdu($('raw-apdu-input').value);
});
$('raw-apdu-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void runRawApdu($('raw-apdu-input').value);
  }
});

$('lab-run').addEventListener('click', () => {
  if (state.labEditor) {
    void runLabAction(state.labEditor.id, {
      path: $('lab-input-path').value,
      utf8: $('lab-input-utf8').value,
      hex: $('lab-input-hex').value,
    });
  }
});
$('lab-close').addEventListener('click', closeLabEditor);
$('lab-modal').addEventListener('click', (event) => {
  if (event.target === $('lab-modal')) {
    closeLabEditor();
  }
});

function submitPairingCode() {
  const errEl = $('pairing-error');
  errEl?.classList.add('hidden');
  void post('/pairing', { code: $('code').value }).catch((error) => {
    if (errEl) {
      errEl.textContent = extractErrorMessage(error);
      errEl.classList.remove('hidden');
    }
  });
}

$('pair').addEventListener('click', submitPairingCode);
$('code').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    submitPairingCode();
  }
});
$('lab-result-copy')?.addEventListener('click', () => {
  void copyText(state.labResult);
});

// Settings & Console bindings
$('lang-select')?.addEventListener('change', (event) => {
  const next = event.target.value;
  if (!isProxyLang(next)) {
    return;
  }
  state.lang = next;
  localStorage.setItem(LANG_KEY, next);
  renderCopy();
});

for (const button of document.querySelectorAll('[data-filter]')) {
  button.addEventListener('click', () => {
    state.filter = button.dataset.filter;
    state.matchIndex = 0;
    renderLogs();
  });
}
$('log-decode').addEventListener('click', () => {
  state.decodeLogs = !state.decodeLogs;
  void updateServerSettings({ decodeLogs: state.decodeLogs });
  renderLogs();
});
$('settings-decode-toggle').addEventListener('change', (event) => {
  state.decodeLogs = event.target.checked;
  void updateServerSettings({ decodeLogs: state.decodeLogs });
  renderLogs();
});
$('log-wrap').addEventListener('click', () => {
  state.wrap = !state.wrap;
  renderLogs();
});
$('log-follow').addEventListener('click', () => {
  state.follow = !state.follow;
  renderLogs();
});
$('log-case').addEventListener('click', () => {
  state.caseSensitive = !state.caseSensitive;
  state.matchIndex = 0;
  renderLogs();
});
$('log-regex').addEventListener('click', () => {
  state.regex = !state.regex;
  state.matchIndex = 0;
  renderLogs();
});
$('log-search').addEventListener('input', (event) => {
  state.query = event.target.value;
  state.matchIndex = 0;
  state.follow = false;
  renderLogs();
});
$('log-search').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    const { matched } = visibleLogs(state.status);
    if (!matched.length) {
      return;
    }
    state.follow = false;
    state.matchIndex = stepMatchIndex(state.matchIndex, matched.length, 1);
    renderLogs();
  }
});
$('log-prev').addEventListener('click', () => {
  const { matched } = visibleLogs(state.status);
  if (!matched.length) {
    return;
  }
  state.follow = false;
  state.matchIndex = stepMatchIndex(state.matchIndex, matched.length, -1);
  renderLogs();
});
$('log-next').addEventListener('click', () => {
  const { matched } = visibleLogs(state.status);
  if (!matched.length) {
    return;
  }
  state.follow = false;
  state.matchIndex = stepMatchIndex(state.matchIndex, matched.length, 1);
  renderLogs();
});
$('log-copy-line').addEventListener('click', () => {
  const { visible, searching } = visibleLogs(state.status);
  const entry = visible[searching ? state.matchIndex : visible.length - 1];
  void copyText(entry ? formatLogText([entry]) : '');
});
$('log-copy-match').addEventListener('click', () => {
  const { searching, matched } = visibleLogs(state.status);
  void copyText(searching ? formatLogText(matched) : '');
});
$('log-copy-all').addEventListener('click', () => {
  void copyText(formatLogText((state.status?.logs ?? []).slice().reverse()));
});
$('log-font-up').addEventListener('click', () => {
  state.fontSize = Math.min(LOG_FONT_MAX, state.fontSize + 1);
  localStorage.setItem('cws-proxy-font', String(state.fontSize));
  renderLogs();
});
$('log-font-down').addEventListener('click', () => {
  state.fontSize = Math.max(LOG_FONT_MIN, state.fontSize - 1);
  localStorage.setItem('cws-proxy-font', String(state.fontSize));
  renderLogs();
});
$('log-export').addEventListener('click', () => {
  downloadText('cws-proxy-console.txt', formatLogText((state.status?.logs ?? []).slice().reverse()));
});
$('log-clear').addEventListener('click', () => {
  void post('/logs/clear');
});
$('log-latest').addEventListener('click', () => {
  state.follow = true;
  renderLogs();
});
$('logs').addEventListener('scroll', () => {
  const logs = $('logs');
  const atBottom = logs.scrollTop + logs.clientHeight >= logs.scrollHeight - 64;
  if (!atBottom && state.follow) {
    state.follow = false;
    $('log-follow').classList.toggle('on', false);
  }
});

// Persistent server settings controls
$('settings-log-cap').addEventListener('change', (event) => {
  void updateServerSettings({ logCap: Number(event.target.value) });
});
$('settings-auto-start').addEventListener('change', (event) => {
  void updateServerSettings({ autoStart: event.target.checked });
});
$('settings-scan-ms').addEventListener('change', (event) => {
  void updateServerSettings({ scanMs: Number(event.target.value) });
});
$('settings-menubar').addEventListener('change', (event) => {
  void updateServerSettings({ keepInMenuBar: event.target.checked });
});
$('settings-hid-enabled').addEventListener('change', (event) => {
  void updateServerSettings({ skipHid: !event.target.checked });
});
$('settings-apply-port').addEventListener('click', () => {
  const port = Number($('settings-trezord-port').value);
  void updateServerSettings({ trezordPort: port });
});
$('settings-clear-lock').addEventListener('click', () => {
  void post('/ble/unlock').then(() => showToast(t('settingsSaved'))).catch(() => undefined);
});
$('doctor-refresh').addEventListener('click', () => {
  void fetchDiagnostics();
});
$('doctor-export').addEventListener('click', () => {
  const bundle = {
    exportedAt: new Date().toISOString(),
    diagnostics: state.diagnostics,
    status: {
      ...state.status,
      logs: (state.status?.logs ?? []).slice(0, 200),
    },
  };
  downloadText('cws-proxy-diagnostics.json', JSON.stringify(bundle, null, 2));
});
$('settings-reset').addEventListener('click', async () => {
  try {
    const res = await post('/settings/reset');
    if (res?.settings) {
      applySettingsSnapshot(res.settings);
      showToast(t('settingsSaved'));
      void fetchDiagnostics();
    }
  } catch (error) {
    showToast(extractErrorMessage(error));
  }
});

$('webhid-test-btn').addEventListener('click', async () => {
  const out = $('webhid-test-status');
  out.classList.remove('hidden');
  if (!navigator.hid || typeof navigator.hid.requestDevice !== 'function') {
    out.textContent = t('webhidUnavailable');
    return;
  }
  try {
    const devices = await navigator.hid.requestDevice({
      filters: [{ vendorId: 0x2c97 }, { vendorId: 0x1209 }, { vendorId: 0x534c }],
    });
    if (devices && devices.length > 0) {
      const dev = devices[0];
      out.textContent = `${t('webhidMatched')}: ${dev.productName || 'HID'} (${formatHex(dev.vendorId)}:${formatHex(dev.productId)})`;
    } else {
      out.textContent = t('webhidNone');
    }
  } catch (error) {
    out.textContent = error instanceof Error ? error.message : String(error);
  }
});

// Keyboard accessibility shortcuts
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (state.labEditor) {
      closeLabEditor();
      return;
    }
    if (state.view === 'settings') {
      setView('workbench');
    }
    return;
  }
  if (
    event.key === '/' &&
    state.view === 'workbench' &&
    !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName || '')
  ) {
    event.preventDefault();
    $('log-search')?.focus();
  }
});

setInterval(() => {
  if (state.status) {
    $('clock').textContent = formatClock(state.status.running, state.startedAt, Date.now());
  }
}, 1000);

renderCopy();
void fetchSettings();
void fetchLabCatalog();
connect();
