// --- 把 Docker 放到桌面 - 前端应用程序 ---

function getAppSessionToken() {
  return window.__FN_SESSION__ || document.querySelector('meta[name="fn-session-token"]')?.content || '';
}

// Global fetch interceptor to attach anti-bypass frontend session token
(function() {
  const originalFetch = window.fetch;
  window.fetch = function(resource, init = {}) {
    const token = getAppSessionToken();
    if (!init.headers) {
      init.headers = {};
    }
    if (init.headers instanceof Headers) {
      if (token && !init.headers.has('X-App-Session')) {
        init.headers.set('X-App-Session', token);
      }
      if (!init.headers.has('X-Requested-With')) {
        init.headers.set('X-Requested-With', 'XMLHttpRequest');
      }
    } else if (Array.isArray(init.headers)) {
      if (token) init.headers.push(['X-App-Session', token]);
      init.headers.push(['X-Requested-With', 'XMLHttpRequest']);
    } else {
      if (token) init.headers['X-App-Session'] = token;
      init.headers['X-Requested-With'] = 'XMLHttpRequest';
    }
    return originalFetch.call(this, resource, init);
  };
})();

const BASE_PATH = window.location.pathname.startsWith('/app/fn-docker-to-desktop')
  ? '/app/fn-docker-to-desktop'
  : '';

function apiUrl(path) {
  return BASE_PATH + path;
}

function getIconUrl(icon) {
  if (!icon || icon === 'default_item_icon.png' || icon === '/default_item_icon.png') {
    return apiUrl('/default_item_icon.png');
  }
  if (icon === 'icon.png' || icon === '/icon.png') {
    return apiUrl('/icon.png');
  }
  if (icon.startsWith('http://') || icon.startsWith('https://') || icon.startsWith('data:')) {
    return icon;
  }
  if (icon.startsWith('/api/')) {
    return apiUrl(icon);
  }
  const clean = icon.replace(/^\/?icons\//, '').replace(/^\/+/, '');
  if (!clean || clean === 'default_item_icon.png') {
    return apiUrl('/default_item_icon.png');
  }
  if (clean === 'icon.png') {
    return apiUrl('/icon.png');
  }
  return apiUrl(`/icons/${clean}`);
}

function normalizeHexColor(val) {
  if (!val) return null;
  val = val.trim();
  if (val.startsWith('#')) {
    val = val.slice(1);
  }
  if (/^[0-9a-fA-F]{6}$/.test(val)) {
    return '#' + val.toLowerCase();
  }
  if (/^[0-9a-fA-F]{3}$/.test(val)) {
    return '#' + (val[0] + val[0] + val[1] + val[1] + val[2] + val[2]).toLowerCase();
  }
  return null;
}

// Client-side audit & error reporting to backend logs
function reportClientLog(type, action, message, details, stack) {
  const msgStr = String(message || '');
  const actStr = String(action || '');
  if (
    msgStr.includes('ResizeObserver') ||
    actStr.includes('ResizeObserver') ||
    msgStr.includes('Script error') ||
    (!msgStr && !actStr)
  ) {
    return;
  }
  if (type === 'error') {
    onNewErrorOccurred({ action, message, details, stack });
  }
  try {
    const payload = JSON.stringify({
      level: type === 'error' ? 'error' : 'info',
      type: type || 'action',
      action: action || '',
      message: message || '',
      details: details || {},
      stack: stack || ''
    });
    if (navigator.sendBeacon) {
      const blob = new Blob([payload], { type: 'application/json' });
      const token = getAppSessionToken();
      const beaconUrl = token ? apiUrl(`/api/logs/client?session=${encodeURIComponent(token)}`) : apiUrl('/api/logs/client');
      navigator.sendBeacon(beaconUrl, blob);
    } else {
      fetch(apiUrl('/api/logs/client'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true
      }).catch(() => {});
    }
  } catch (e) {
    console.warn('Failed to send client log:', e);
  }
}

// Automatically report runtime JS errors to backend logs
window.addEventListener('error', function (event) {
  const msg = event.message || '';
  if (
    msg.includes('ResizeObserver') ||
    msg.includes('Script error') ||
    msg === ''
  ) {
    return;
  }
  reportClientLog(
    'error',
    'WindowError',
    msg,
    { filename: event.filename, lineno: event.lineno, colno: event.colno },
    event.error ? event.error.stack : ''
  );
});

// Automatically report unhandled Promise rejections to backend logs
window.addEventListener('unhandledrejection', function (event) {
  const reason = event.reason;
  const msg = reason ? (reason.message || String(reason)) : '';
  if (
    msg.includes('ResizeObserver') ||
    msg.includes('Script error') ||
    msg === ''
  ) {
    return;
  }
  reportClientLog(
    'error',
    'UnhandledPromiseRejection',
    msg || '未处理的Promise拒绝',
    {},
    reason && reason.stack ? reason.stack : ''
  );
});

// --- New Error Tracking & GitHub Issue Reporting ---
function onNewErrorOccurred(errorInfo) {
  if (!errorInfo) return;
  const msg = String(errorInfo.message || '');
  const action = String(errorInfo.action || '');
  if (
    msg.includes('ResizeObserver') ||
    action.includes('ResizeObserver') ||
    msg.includes('Script error')
  ) {
    return;
  }
  state.latestNewError = {
    action: errorInfo.action || 'Runtime Error',
    message: errorInfo.message || '未知异常',
    stack: errorInfo.stack || '',
    details: errorInfo.details || {},
    time: new Date().toISOString()
  };

  if (state.currentTab !== 'logs') {
    state.hasUnreadError = true;
    const dot = document.getElementById('log-error-dot');
    if (dot) dot.style.display = 'inline-block';
  } else {
    updateGitHubIssueButton();
  }
}

function updateGitHubIssueButton() {
  const btn = document.getElementById('btn-submit-github-issue');
  if (!btn) return;
  if (state.latestNewError) {
    btn.style.display = 'inline-flex';
  } else {
    btn.style.display = 'none';
  }
}

function openSubmitGitHubIssue() {
  const err = state.latestNewError;
  if (!err) {
    showToast('当前暂无捕获到的新报错', 'info');
    return;
  }

  const ver = state.settings?.version || '1.1.89';
  const actionPrefix = err.action ? `[${err.action}] ` : '';
  const issueTitle = `[Bug 报错] ${actionPrefix}${err.message}`.slice(0, 100);

  const recentErrors = (state.allFetchedLogs || [])
    .filter(l => (l.level || '').toLowerCase() === 'error')
    .slice(-6)
    .map(l => `[${l.timestamp}] [${(l.level || 'ERROR').toUpperCase()}] ${l.raw || l.message}`)
    .join('\n');

  let detailsStr = '';
  if (err.details && Object.keys(err.details).length > 0) {
    try {
      detailsStr = JSON.stringify(err.details, null, 2);
    } catch (_) {
      detailsStr = String(err.details);
    }
  }

  const stackOrDetails = err.stack || detailsStr || err.message;

  const issueBody = `### 🐛 错误概要 (Error Summary)
- **错误类型**: \`${err.action || 'WindowError'}\`
- **错误信息**: \`${err.message}\`
- **发生时间**: ${new Date(err.time || Date.now()).toLocaleString()}
- **应用版本**: \`v${ver}\`
- **浏览器环境**: \`${navigator.userAgent}\`

### 📋 堆栈信息 (Stack Trace)
\`\`\`
${stackOrDetails}
\`\`\`

${recentErrors ? `### 📜 关联最近错误日志 (Recent Error Logs)\n\`\`\`\n${recentErrors}\n\`\`\`\n` : ''}
---
*本 Issue 由「把 Docker 放到桌面」Web 端报错提交按钮自动生成*`;

  const issueUrl = `https://github.com/67373net/fn-docker-to-desktop/issues/new?title=${encodeURIComponent(issueTitle)}&body=${encodeURIComponent(issueBody)}`;
  window.open(issueUrl, '_blank', 'noopener,noreferrer');
}

let state = {
  currentTab: 'ports',
  currentHostId: 'localhost',
  hosts: [],
  lanHosts: [],
  lanScanning: false,
  localPorts: [],
  ports: [],
  hostPortsCache: {}, // [hostId]: { ports: Array, timestamp: number }
  hasUnreadError: false,
  latestNewError: null,
  desktopItems: [],
  desktopItemsLoaded: false,
  watchcowItems: [],
  watchcowItemsLoaded: false,
  processes: [],
  system: null,
  host: null,
  portFilterSource: 'docker', // 'all' | 'docker' | 'host' (默认: Docker 容器)
  portFilterProto: 'all',     // 'all' | 'tcp' | 'udp' (默认: 全部)
  portSearch: '',
  desktopSearch: '',
  procSearch: '',
  procSort: 'cpu',
  procSortDir: 'desc',
  activeIconTab: 'text',
  currentTextIconDataUrl: null,
  desktopItemFormSnapshot: null,
  autoFilledProxyPort: null,
  originalSettings: null,
  isSettingsDirty: false,
  eventSource: null,
  activeMode: 'local',
  logSource: 'ALL',
  logLevel: 'ALL',
  logSearch: '',
  logPage: 1,
  logPageSize: 200,
  logs: [],
  appNameDirty: false,
  appShortId: '',
  iconLibrary: [],
  iconLibraryLoaded: false,
  initialModalIcon: null,
  initialSettingIcon: null,
};

// --- Utilities ---
function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function formatRate(bytesSec) {
  if (!bytesSec || bytesSec < 0.1) return '0 B/s';
  return formatBytes(bytesSec) + '/s';
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getHostTargetUrl(port, protocol = 'http', path = '/') {
  let hostname = window.location.hostname;
  if (!hostname || hostname === '0.0.0.0') hostname = '127.0.0.1';
  if (hostname.includes(':') && !hostname.startsWith('[')) hostname = `[${hostname}]`;
  if (!path.startsWith('/')) path = '/' + path;
  return `${protocol}://${hostname}:${port}${path}`;
}

function getHostDisplayName(val) {
  const hostVal = val || state.currentHostId || 'localhost';
  if (hostVal === 'localhost') return '本机 (127.0.0.1)';
  if (hostVal.startsWith('lan:')) return hostVal.slice(4);
  const h = (state.hosts || []).find(x => x.id === hostVal);
  if (h) {
    return h.name ? `${h.name} (${h.host})` : h.host;
  }
  return hostVal;
}

// Parse target_url to extract exact hostname and port number
function parseUrlHostAndPort(targetUrl) {
  if (!targetUrl) return null;
  try {
    const urlStr = targetUrl.includes('://') ? targetUrl : 'http://' + targetUrl;
    const parsed = new URL(urlStr);
    const host = parsed.hostname;
    let port = parsed.port ? parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
    return { host, port };
  } catch (_) {
    return null;
  }
}

// Accurately find desktop items matching a given port based on the active host context
function getMatchingDesktopItems(portNumber) {
  const currentVal = state.currentHostId || 'localhost';
  const allItems = state.desktopItems || [];

  if (currentVal === 'localhost') {
    return allItems.filter(item => {
      // Local mode item matching local port
      if (item.mode === 'local' && item.port === portNumber) return true;
      // Or proxy mode listening on this local port
      if (item.mode === 'proxy' && item.port === portNumber) return true;
      return false;
    });
  }

  // Remote host: match proxy or shortcut items targeting this remote host IP/hostname & port
  let hostAddr = '';
  if (currentVal.startsWith('lan:')) {
    hostAddr = currentVal.slice(4);
  } else {
    const h = (state.hosts || []).find(x => x.id === currentVal);
    if (h) hostAddr = h.host;
  }
  if (!hostAddr) return [];

  return allItems.filter(item => {
    if (!item.target_url) return false;
    const target = parseUrlHostAndPort(item.target_url);
    if (!target) return false;
    return (target.host === hostAddr || target.host.toLowerCase() === hostAddr.toLowerCase()) && target.port === portNumber;
  });
}

// Pre-indexes all matching desktop items by port for the current host for O(1) row rendering
function getDesktopItemsMapForCurrentHost() {
  const currentVal = state.currentHostId || 'localhost';
  const allItems = state.desktopItems || [];
  const map = new Map();

  if (currentVal === 'localhost') {
    for (const item of allItems) {
      if (item.port > 0 && (item.mode === 'local' || item.mode === 'proxy')) {
        if (!map.has(item.port)) map.set(item.port, []);
        map.get(item.port).push(item);
      }
    }
    return map;
  }

  let hostAddr = '';
  if (currentVal.startsWith('lan:')) {
    hostAddr = currentVal.slice(4);
  } else {
    const h = (state.hosts || []).find(x => x.id === currentVal);
    if (h) hostAddr = h.host;
  }
  if (!hostAddr) return map;

  const hostLower = hostAddr.toLowerCase();
  for (const item of allItems) {
    if (!item.target_url) continue;
    const target = parseUrlHostAndPort(item.target_url);
    if (target && target.port > 0 && target.host.toLowerCase() === hostLower) {
      if (!map.has(target.port)) map.set(target.port, []);
      map.get(target.port).push(item);
    }
  }
  return map;
}

// --- Host Dropdown Menu Controls ---
function positionHostMenu() {
  const menu = document.getElementById('nav-host-menu');
  const tabHost = document.getElementById('tab-nav-ports');
  if (!menu || !tabHost) return;

  const rect = tabHost.getBoundingClientRect();
  const menuWidth = Math.min(320, Math.max(250, rect.width));
  let left = rect.left;
  if (left + menuWidth > window.innerWidth - 12) {
    left = Math.max(12, window.innerWidth - menuWidth - 12);
  }

  menu.style.position = 'fixed';
  menu.style.top = Math.round(rect.bottom + 4) + 'px';
  menu.style.left = Math.round(left) + 'px';
  menu.style.zIndex = '9999';
  const availableHeight = Math.max(120, window.innerHeight - Math.round(rect.bottom + 16));
  menu.style.maxHeight = availableHeight + 'px';
}

function openHostMenu() {
  const menu = document.getElementById('nav-host-menu');
  const tabHost = document.getElementById('tab-nav-ports');
  if (menu && tabHost) {
    closeAllFilterDropdowns();
    updateHostSelectDropdown();
    positionHostMenu();
    menu.style.display = 'block';
    tabHost.classList.add('menu-open');
  }
}

function closeHostMenu() {
  const menu = document.getElementById('nav-host-menu');
  const tabHost = document.getElementById('tab-nav-ports');
  if (menu && tabHost) {
    menu.style.display = 'none';
    tabHost.classList.remove('menu-open');
  }
}

function toggleHostMenu() {
  const menu = document.getElementById('nav-host-menu');
  if (menu && menu.style.display === 'block') {
    closeHostMenu();
  } else {
    openHostMenu();
  }
}

// --- Custom Filter Dropdowns Controls ---
function closeAllFilterDropdowns() {
  document.querySelectorAll('.custom-dropdown').forEach(dropdown => {
    dropdown.classList.remove('open');
    const menu = dropdown.querySelector('.custom-dropdown-menu');
    if (menu) menu.style.display = 'none';
    const btn = dropdown.querySelector('.custom-dropdown-btn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  });
}

function toggleFilterDropdown(dropdownId) {
  const dropdown = document.getElementById(dropdownId);
  if (!dropdown) return;
  const menu = dropdown.querySelector('.custom-dropdown-menu');
  const btn = dropdown.querySelector('.custom-dropdown-btn');
  const isOpen = dropdown.classList.contains('open');

  // Close all other menus first
  closeAllFilterDropdowns();
  closeHostMenu();

  if (!isOpen) {
    dropdown.classList.add('open');
    if (menu) menu.style.display = 'block';
    if (btn) btn.setAttribute('aria-expanded', 'true');
  }
}

function setPortFilterSource(val) {
  state.portFilterSource = val;
  const menu = document.getElementById('menu-port-source');
  const label = document.getElementById('label-port-source');
  if (menu) {
    menu.querySelectorAll('.custom-dropdown-item').forEach(item => {
      const match = item.dataset.value === val;
      item.classList.toggle('active', match);
      if (match && label) label.textContent = item.textContent.trim();
    });
  }
  renderPortsTable();
}

function setPortFilterProto(val) {
  state.portFilterProto = val;
  const menu = document.getElementById('menu-port-proto');
  const label = document.getElementById('label-port-proto');
  if (menu) {
    menu.querySelectorAll('.custom-dropdown-item').forEach(item => {
      const match = item.dataset.value === val;
      item.classList.toggle('active', match);
      if (match && label) label.textContent = item.textContent.trim();
    });
  }
  renderPortsTable();
}

function initFilterDropdowns() {
  // Source dropdown
  const sourceBtn = document.getElementById('btn-dropdown-port-source');
  const sourceMenu = document.getElementById('menu-port-source');
  if (sourceBtn) {
    sourceBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFilterDropdown('dropdown-port-source');
    });
  }
  if (sourceMenu) {
    sourceMenu.querySelectorAll('.custom-dropdown-item').forEach(item => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        setPortFilterSource(item.dataset.value);
        closeAllFilterDropdowns();
      });
    });
  }

  // Proto dropdown
  const protoBtn = document.getElementById('btn-dropdown-port-proto');
  const protoMenu = document.getElementById('menu-port-proto');
  if (protoBtn) {
    protoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFilterDropdown('dropdown-port-proto');
    });
  }
  if (protoMenu) {
    protoMenu.querySelectorAll('.custom-dropdown-item').forEach(item => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        setPortFilterProto(item.dataset.value);
        closeAllFilterDropdowns();
      });
    });
  }

  // Initial UI sync
  setPortFilterSource(state.portFilterSource || 'docker');
  setPortFilterProto(state.portFilterProto || 'all');
}

// --- Tab Navigation ---
function initNavigation() {
  document.querySelectorAll('.nav-tab').forEach(btn => {
    btn.addEventListener('click', (e) => {
      // 1. Click inside the open host dropdown menu: don't bubble
      if (e.target.closest('#nav-host-menu')) {
        return;
      }

      const tab = btn.dataset.tab;

      // 3. Special handling for ports tab (contains host selector)
      if (tab === 'ports') {
        if (state.currentTab !== 'ports') {
          // If currently NOT on ports tab, switch to ports tab ONLY.
          // Do NOT open the host dropdown menu (Requirement 4)
          closeHostMenu();
          switchTab('ports');
        } else {
          // If ALREADY on ports tab, clicking toggles the host dropdown menu
          toggleHostMenu();
        }
        return;
      }

      // Other tabs: close host menu and switch tab
      closeHostMenu();
      if (tab) switchTab(tab);
    });
  });

  // Global click outside to close host dropdown menu & custom filter dropdowns
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#tab-nav-ports') && !e.target.closest('#nav-host-menu')) {
      closeHostMenu();
    }
    if (!e.target.closest('.custom-dropdown')) {
      closeAllFilterDropdowns();
    }
  });

  // Global keydown Escape to close open popovers
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeHostMenu();
      closeAllFilterDropdowns();
    }
  });

  // Keep host menu aligned on window resize or scroll
  window.addEventListener('resize', () => {
    const menu = document.getElementById('nav-host-menu');
    if (menu && menu.style.display === 'block') {
      positionHostMenu();
    }
  });
  window.addEventListener('scroll', () => {
    const menu = document.getElementById('nav-host-menu');
    if (menu && menu.style.display === 'block') {
      positionHostMenu();
    }
  }, { passive: true });
}

function switchTab(tab) {
  if (state.currentTab === 'settings' && tab !== 'settings' && state.isSettingsDirty) {
    if (!confirm('设置有未保存的修改，离开将丢失未保存的设置，确定要切换标签页吗？')) {
      return;
    }
    updateSettingsForm();
  }

  state.currentTab = tab;
  document.querySelectorAll('.nav-tab').forEach(b => {
    const isActive = b.dataset.tab === tab;
    b.classList.toggle('active', isActive);
    if (isActive && typeof b.scrollIntoView === 'function') {
      b.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
  });
  document.querySelectorAll('.tab-pane').forEach(p => {
    p.classList.toggle('active', p.id === `pane-${tab}`);
  });

  if (tab === 'ports') {
    if (!state.portSearch) {
      const ps = document.getElementById('port-search');
      if (ps && ps.value !== '') ps.value = '';
    }
    loadHostPorts(state.currentHostId || 'localhost', { force: false, silent: false });
  } else if (tab === 'desktop') {
    fetchDesktopItems();
  } else if (tab === 'processes') {
    fetchProcesses();
  } else if (tab === 'logs') {
    state.hasUnreadError = false;
    const dot = document.getElementById('log-error-dot');
    if (dot) dot.style.display = 'none';
    updateGitHubIssueButton();
    fetchLogs();
  } else if (tab === 'settings') {
    fetchSettings();
    fetchHost();
  } else if (tab === 'about') {
    checkAppUpdate(false);
  }

  requestAnimationFrame(adjustAllTableWrapping);
}

// --- Data Fetching ---
async function loadHostPorts(targetHostId, options = {}) {
  let hostId = targetHostId || state.currentHostId || 'localhost';
  if (hostId.startsWith('lan:')) {
    const ip = hostId.slice(4).trim().toLowerCase();
    const existing = (state.hosts || []).find(h => {
      const hAddr = (h.host || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').trim().toLowerCase();
      return hAddr === ip;
    });
    if (existing && existing.id) {
      hostId = existing.id;
    }
  }
  state.currentHostId = hostId;
  const force = options.force || false;
  let silent = options.silent || false;

  // Track request sequence to prevent stale network responses from overwriting newer selections
  state.portsRequestId = (state.portsRequestId || 0) + 1;
  const reqId = state.portsRequestId;

  // 1. Immediately update host dropdown & header name (0ms feedback)
  updateHostSelectDropdown();

  // 2. If target host has no SSH credentials configured or is a LAN IP, ensure Docker-only filter doesn't hide non-container ports
  const targetHostConfig = (state.hosts || []).find(h => h.id === hostId);
  const isUnconfiguredOrLan = hostId.startsWith('lan:') ||
    (targetHostConfig && (targetHostConfig.status === 'unconfigured' || (!targetHostConfig.password && !targetHostConfig.private_key)));
  if (isUnconfiguredOrLan && state.portFilterSource === 'docker') {
    setPortFilterSource('all');
  }

  const tbody = document.getElementById('ports-tbody');
  const badge = document.getElementById('port-count-badge');
  const cached = state.hostPortsCache[hostId];

  // 3. Cache Hit (0ms instant render)
  if (cached && Array.isArray(cached.ports) && !force) {
    state.ports = cached.ports;
    if (hostId === 'localhost') {
      state.localPorts = cached.ports;
    }

    // Auto-adjust filter if current filter is 'docker' but host has 0 docker ports while having other ports
    if (state.portFilterSource === 'docker' && state.ports.length > 0 && !state.ports.some(p => p.docker && p.docker.is_docker)) {
      setPortFilterSource('all');
    }

    renderPortsTable();
    updatePortCountBadge();

    // Revalidate in background if cache is >15s old
    const cacheAge = Date.now() - (cached.timestamp || 0);
    if (cacheAge < 15000) {
      return;
    }
    silent = true;
  } else {
    // 4. Cache Miss or Forced Refresh: IMMEDIATELY clear previous host data (0ms)
    state.ports = [];
    if (badge) badge.textContent = '...';
    if (tbody && !silent) {
      const displayName = getHostDisplayName(hostId);
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state"><span class="spinner-small" style="margin-right: 8px;"></span>正在连接【${escapeHtml(displayName)}】并读取端口与进程...</td></tr>`;
    }
  }

  // 5. Network fetch
  try {
    const url = (hostId === 'localhost')
      ? apiUrl('/api/ports')
      : apiUrl(`/api/remote/hosts/${encodeURIComponent(hostId)}/ports`);

    const res = await fetch(url);

    // If another request started while this one was running, discard response!
    if (reqId !== state.portsRequestId || state.currentHostId !== hostId) {
      return;
    }

    if (res.status === 401) {
      return showAuthModal();
    }

    if (res.status === 404 && hostId !== 'localhost') {
      delete state.hostPortsCache[hostId];
      showToast('远程主机不存在或已被删除', 'warn');
      return selectHost('localhost');
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const data = await res.json();
    const freshPorts = Array.isArray(data) ? data : (Array.isArray(data.ports) ? data.ports : []);

    if (data && data.status && hostId !== 'localhost') {
      const h = (state.hosts || []).find(x => x.id === hostId);
      if (h && h.status !== data.status) {
        h.status = data.status;
        updateHostSelectDropdown();
      }
    }

    // Protection against silent degradation:
    // If background silent revalidation returns 0 ports while we already have cached ports,
    // preserve existing cached ports to prevent ports from disappearing on transient glitches.
    if (silent && freshPorts.length === 0 && cached && Array.isArray(cached.ports) && cached.ports.length > 0) {
      return;
    }

    state.hostPortsCache[hostId] = {
      ports: freshPorts,
      timestamp: Date.now()
    };

    if (reqId !== state.portsRequestId || state.currentHostId !== hostId) {
      return;
    }

    state.ports = freshPorts;
    if (hostId === 'localhost') {
      state.localPorts = freshPorts;
    }

    if (state.portFilterSource === 'docker' && state.ports.length > 0 && !state.ports.some(p => p.docker && p.docker.is_docker)) {
      setPortFilterSource('all');
    }

    renderPortsTable();
    updatePortCountBadge();
  } catch (err) {
    if (reqId !== state.portsRequestId || state.currentHostId !== hostId) {
      return;
    }
    console.error(`Failed to load ports for host ${hostId}:`, err);
    if (badge) badge.textContent = state.ports.length || '0';
    if (tbody && state.ports.length === 0) {
      const displayName = getHostDisplayName(hostId);
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state" style="color: var(--error);">获取主机【${escapeHtml(displayName)}】端口失败: ${escapeHtml(err.message || '网络连接超时')}</td></tr>`;
    }
  }
}

async function fetchPorts(options = {}) {
  return loadHostPorts(state.currentHostId || 'localhost', options);
}

let watchcowFetchSeq = 0;

function scheduleReconcilePolling() {
  if (state.reconcilePollTimer) {
    clearTimeout(state.reconcilePollTimer);
    state.reconcilePollTimer = null;
  }
  const hasDesktopActive = (state.desktopItems || []).some(item => item && (item.reconciling || item._updating));
  const hasWatchcowActive = (state.watchcowItems || []).some(item => item && (item.reconciling || item._updating));
  if (hasDesktopActive || hasWatchcowActive) {
    state.reconcilePollTimer = setTimeout(() => {
      if (hasDesktopActive) fetchDesktopItems();
      if (hasWatchcowActive) fetchWatchcowItems();
    }, 2000);
  }
}

async function fetchWatchcowItems() {
  const fetchStart = Date.now();
  const seq = ++watchcowFetchSeq;
  try {
    let res = await fetch(apiUrl('/api/desktop/docklabel'));
    if (!res.ok && res.status !== 401) {
      res = await fetch(apiUrl('/api/desktop/watchcow'));
    }
    if (res.status === 401) return;
    if (seq < watchcowFetchSeq) {
      // Discard outdated response
      return;
    }
    if (res.ok) {
      const serverItems = await res.json();
      const pendingMap = new Map();
      (state.watchcowItems || []).forEach(item => {
        if (item && (item._updating || item._error)) {
          pendingMap.set(item.id, item);
        }
      });
      state.watchcowItems = serverItems.map(item => {
        const pending = pendingMap.get(item.id);
        if (pending && pending._updating) {
          return {
            ...item,
            _updating: true,
            _statusText: pending._statusText || (item.enabled ? '停用中...' : '启用中...')
          };
        }
        return item;
      });
      state.watchcowItemsLoaded = true;
      renderDesktopTable();
      updateDesktopCountBadge();
      scheduleReconcilePolling();
    } else {
      state.watchcowItemsLoaded = true;
      renderDesktopTable();
    }
  } catch (err) {
    console.error('Fetch docklabel items error:', err);
    state.watchcowItemsLoaded = true;
    renderDesktopTable();
  } finally {
    const dur = Date.now() - fetchStart;
    if (dur > 1500) {
      console.warn(`[PERF] fetchWatchcowItems 扫描耗时过长: ${dur}ms`);
      reportClientLog('warn', 'fetchWatchcowItems 扫描耗时过长', `${dur}ms`);
    }
  }
}

async function fetchDesktopItems() {
  const fetchStart = Date.now();
  fetchWatchcowItems();
  try {
    const res = await fetch(apiUrl('/api/desktop/items'));
    if (res.status === 401) return showAuthModal();
    if (res.ok) {
      const serverItems = await res.json();

      // Collect existing pending / in-flight items
      const pendingMap = new Map();
      (state.desktopItems || []).forEach(item => {
        if (item && (item._updating || item._error)) {
          pendingMap.set(item.id, item);
        }
      });

      const merged = [];
      const seenIds = new Set();

      // 1. Preserve any newly added items still in progress that server has not yet returned
      pendingMap.forEach((pendingItem, id) => {
        const onServer = serverItems.find(s => s.id === id);
        if (!onServer && pendingItem._statusText !== '正在移出中...') {
          merged.push(pendingItem);
          seenIds.add(id);
        }
      });

      // 2. Merge server items with any active in-flight status
      serverItems.forEach(serverItem => {
        const pendingItem = pendingMap.get(serverItem.id);
        if (pendingItem) {
          if (pendingItem._statusText === '正在移出中...') {
            merged.push({
              ...serverItem,
              _updating: true,
              _statusText: pendingItem._statusText,
              _error: pendingItem._error,
            });
          } else {
            merged.push({
              ...serverItem,
              ...pendingItem,
              _updating: pendingItem._updating,
              _statusText: pendingItem._statusText,
              _error: pendingItem._error,
            });
          }
        } else {
          merged.push(serverItem);
        }
        seenIds.add(serverItem.id);
      });

      state.desktopItems = merged;
      state.desktopItemsLoaded = true;
      renderDesktopTable();
      updateDesktopCountBadge();
      scheduleReconcilePolling();
    } else {
      state.desktopItemsLoaded = true;
      renderDesktopTable();
    }
  } catch (err) {
    console.error('Fetch desktop items error:', err);
    state.desktopItemsLoaded = true;
    renderDesktopTable();
  } finally {
    const dur = Date.now() - fetchStart;
    if (dur > 1000) {
      console.warn(`[PERF] fetchDesktopItems 响应耗时过长: ${dur}ms`);
      reportClientLog('warn', 'fetchDesktopItems 响应耗时过长', `${dur}ms`);
    }
  }
}

async function handleExportDesktopItems() {
  const items = state.desktopItems || [];
  if (items.length === 0) {
    showToast('当前没有可导出的桌面图标', 'info');
    return;
  }
  try {
    showToast('正在生成包含图标与配置的备份压缩包...', 'info');
    const headers = {};
    if (state.sessionToken) {
      headers['X-App-Session'] = state.sessionToken;
    }
    const res = await fetch(apiUrl('/api/desktop/export'), { headers });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const d = new Date();
    const dateStr = d.getFullYear() +
      String(d.getMonth() + 1).padStart(2, '0') +
      String(d.getDate()).padStart(2, '0') + '-' +
      String(d.getHours()).padStart(2, '0') +
      String(d.getMinutes()).padStart(2, '0') +
      String(d.getSeconds()).padStart(2, '0');
    const filename = `fn-desktop-icons-${dateStr}.zip`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`已成功导出 ${items.length} 个桌面图标及图片资源压缩包 (.zip)`, 'success');
    reportClientLog('action', '用户导出桌面图标ZIP备份', `导出数量: ${items.length}, 文件名: ${filename}`);
  } catch (err) {
    console.error('Export error:', err);
    showToast('导出桌面图标失败: ' + err.message, 'error');
  }
}

async function fetchProcesses() {
  try {
    const res = await fetch(apiUrl('/api/processes'));
    if (res.status === 401) return showAuthModal();
    if (res.ok) {
      state.processes = await res.json();
      renderProcessesTable();
    }
  } catch (err) {
    console.error('Fetch processes error:', err);
  }
}

async function fetchSystem() {
  try {
    const res = await fetch(apiUrl('/api/system'));
    if (res.status === 401) return showAuthModal();
    if (res.ok) {
      state.system = await res.json();
      updateSystemMetrics(state.system);
    }
  } catch (err) {
    console.error('Fetch system error:', err);
  }
}

async function fetchHost() {
  try {
    const res = await fetch(apiUrl('/api/host'));
    if (res.ok) {
      state.host = await res.json();
      renderHostInfo(state.host);
    }
  } catch (err) {
    console.error('Fetch host error:', err);
  }
}

async function fetchSettings() {
  try {
    const res = await fetch(apiUrl('/api/settings'));
    if (res.status === 401) return showAuthModal();
    if (res.ok) {
      const settings = await res.json();
      state.settings = settings;
      state.originalSettings = {
        portal_name: settings.portal_name || '把 Docker 放到桌面',
        portal_all_users: settings.portal_all_users === true,
        portal_icon: settings.portal_icon || 'icon.png',
        portal_icon_type: settings.portal_icon_type || 'upload',
        portal_icon_text: settings.portal_icon_text || '',
        portal_icon_text_color: settings.portal_icon_text_color || '#ffffff',
        portal_icon_bg_color: settings.portal_icon_bg_color || '#1e293b',
      };
      state.isSettingsDirty = false;
      updateSettingsForm();
    }
  } catch (err) {
    console.error('Fetch settings error:', err);
  }
}

function formatRelativeTime(dateInput) {
  if (!dateInput) return '';
  const date = new Date(dateInput);
  if (isNaN(date.getTime())) return '';
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec < 0) return '刚刚';
  if (diffSec < 60) return `${Math.max(1, diffSec)}秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay}天前`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}个月前`;
  const diffYear = Math.floor(diffDay / 365);
  return `${Math.max(1, diffYear)}年前`;
}

let isCheckingUpdate = false;
let updateCheckResult = null;

async function checkAppUpdate(force = false, triggerDownload = false) {
  if (isCheckingUpdate) return;
  const btn = document.getElementById('btn-check-update');
  const badge = document.getElementById('version-status-badge');
  const dot = document.getElementById('about-update-dot');
  const card = document.getElementById('update-notice-card');

  isCheckingUpdate = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = triggerDownload ? '正在获取下载链接...' : '正在检查...';
  }
  if (badge) {
    badge.style.display = 'inline-flex';
    badge.className = 'version-status-badge';
    badge.textContent = '正在检查更新...';
  }

  try {
    const res = await fetch(apiUrl('/api/system/version-check' + (force ? '?force=true' : '')));
    if (res.ok) {
      const data = await res.json();
      updateCheckResult = data;
      if (data.has_update) {
        if (dot) dot.style.display = 'inline-block';
        const relTime = formatRelativeTime(data.published_at);
        if (badge) {
          badge.style.display = 'inline-flex';
          badge.className = 'version-status-badge has-update';
          badge.textContent = relTime ? `${relTime}｜有新版本 v${data.latest_version}` : `有新版本 v${data.latest_version}`;
          badge.title = '点击重新检查是否有更高版本';
        }
        if (card) {
          card.style.display = 'block';
          const changelogEl = document.getElementById('update-changelog-body');
          if (changelogEl) {
            changelogEl.textContent = (data.release_notes || '').trim() || '暂无更新日志说明';
          }
        }

        if (btn) {
          btn.textContent = '一键更新';
          btn.classList.remove('btn-secondary');
          btn.classList.add('btn-primary');
          btn.disabled = false;
        }
        const offlineDlBtn = document.getElementById('btn-download-update-fpk');
        if (offlineDlBtn && data.download_url) {
          offlineDlBtn.href = data.download_url;
        }

        if (triggerDownload) {
          startSelfUpdate();
        } else if (force) {
          showToast(`已检查更新：最新版本为 v${data.latest_version}`, 'info');
        }
      } else {
        if (dot) dot.style.display = 'none';
        if (card) card.style.display = 'none';
        if (btn) {
          btn.textContent = '检查更新';
          btn.classList.remove('btn-primary');
          btn.classList.add('btn-secondary');
          btn.disabled = false;
        }
        if (badge) {
          badge.style.display = 'inline-flex';
          if (data.error) {
            badge.className = 'version-status-badge';
            badge.textContent = data.error;
            badge.title = '点击重新检查更新';
          } else {
            badge.className = 'version-status-badge up-to-date';
            badge.textContent = '已是最新版';
            badge.title = '点击重新检查更新';
          }
        }
        if (triggerDownload) {
          showToast('已是最新版，无需更新', 'info');
        } else if (force) {
          if (data.error) {
            showToast(data.error, 'warn');
          } else {
            showToast('当前已是最新版', 'success');
          }
        }
      }
    } else {
      if (badge) {
        badge.style.display = 'inline-flex';
        badge.className = 'version-status-badge';
        badge.textContent = '检查更新失败';
        badge.title = '点击重新检查更新';
      }
      if (triggerDownload) {
        showToast('获取更新下载链接失败', 'error');
      } else if (force) {
        showToast('检查更新失败', 'error');
      }
    }
  } catch (err) {
    console.error('Check update error:', err);
    if (badge) {
      badge.className = 'version-status-badge';
      badge.textContent = '网络连接异常';
      badge.title = '点击重新检查更新';
    }
    if (triggerDownload) {
      showToast('网络连接异常，无法获取下载链接', 'error');
    } else if (force) {
      showToast('网络连接异常', 'error');
    }
  } finally {
    isCheckingUpdate = false;
    if (btn) {
      btn.disabled = false;
      if (updateCheckResult && updateCheckResult.has_update) {
        btn.textContent = '一键更新';
        btn.classList.remove('btn-secondary');
        btn.classList.add('btn-primary');
      } else {
        btn.textContent = '检查更新';
        btn.classList.remove('btn-primary');
        btn.classList.add('btn-secondary');
      }
    }
  }
}

// --- Self Update State and Functions ---
let selfUpdatePollTimer = null;
let isUpdating = false;
let isStartingSelfUpdate = false;
let lastSelfUpdateState = 'idle';

function triggerOfflinePackageDownload(url) {
  if (!url) {
    showToast('未找到安装包下载链接', 'warn');
    return;
  }
  const dlLink = document.createElement('a');
  dlLink.href = url;
  dlLink.target = '_blank';
  dlLink.rel = 'noopener noreferrer';
  document.body.appendChild(dlLink);
  dlLink.click();
  dlLink.remove();
}

async function startSelfUpdate() {
  if (isStartingSelfUpdate) return;
  if (isUpdating && lastSelfUpdateState !== 'error') {
    openModal('modal-self-update');
    return;
  }
  if (!updateCheckResult || !updateCheckResult.has_update) {
    showToast('暂无可用新版本', 'info');
    return;
  }

  const dlUrl = updateCheckResult.download_url || '';
  const targetVer = updateCheckResult.latest_version || '';
  const curVer = updateCheckResult.current_version || state.settings?.version || '1.1.89';

  // If current backend explicitly reports self-update is unsupported, fallback to offline download
  if (updateCheckResult.self_update_supported === false) {
    triggerOfflinePackageDownload(dlUrl);
    return;
  }

  const badgeEl = document.getElementById('self-update-target-badge');
  const fillEl = document.getElementById('self-update-progress-fill');
  const statusEl = document.getElementById('self-update-status-text');
  const metricsEl = document.getElementById('self-update-metrics-text');
  const errorBox = document.getElementById('self-update-error-box');
  const cancelBtn = document.getElementById('btn-self-update-cancel');
  const offlineDlBtn = document.getElementById('btn-self-update-offline-dl');
  const retryBtn = document.getElementById('btn-self-update-retry');
  const closeBtn = document.getElementById('btn-self-update-close');
  const closeX = document.getElementById('btn-close-self-update-x');

  if (badgeEl) badgeEl.textContent = `v${curVer} -> v${targetVer}`;
  if (fillEl) fillEl.style.width = '0%';
  if (statusEl) statusEl.textContent = '正在连接服务器准备更新...';
  if (metricsEl) metricsEl.textContent = '0 B/s · 0%';
  if (errorBox) errorBox.style.display = 'none';
  if (cancelBtn) {
    cancelBtn.style.display = 'inline-block';
    cancelBtn.disabled = false;
  }
  if (offlineDlBtn) {
    if (dlUrl) {
      offlineDlBtn.href = dlUrl;
      offlineDlBtn.style.display = 'inline-flex';
    } else {
      offlineDlBtn.style.display = 'none';
    }
  }
  if (retryBtn) retryBtn.style.display = 'none';
  if (closeBtn) closeBtn.style.display = 'none';
  if (closeX) closeX.style.display = 'inline-flex';

  openModal('modal-self-update');
  isUpdating = true;
  isStartingSelfUpdate = true;
  lastSelfUpdateState = 'downloading';

  try {
    const res = await fetch(apiUrl('/api/system/self-update'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ download_url: dlUrl, version: targetVer }),
    });
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      // Running backend version does not support in-app self-update: fallback to offline download
      isUpdating = false;
      closeModal('modal-self-update');
      triggerOfflinePackageDownload(dlUrl);
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const errMsg = data.error || '启动更新任务失败';
      // If backend says task is already running, attach to status polling instead of failing
      if (!errMsg.includes('已在进行中')) {
        throw new Error(errMsg);
      }
    }
  } catch (err) {
    isUpdating = false;
    lastSelfUpdateState = 'error';
    if (statusEl) statusEl.textContent = '更新任务启动失败';
    if (errorBox) {
      errorBox.style.display = 'block';
      const errText = document.getElementById('self-update-error-text');
      if (errText) errText.textContent = err.message || '启动更新失败';
      const manualLink = document.getElementById('self-update-manual-link');
      if (manualLink && dlUrl) manualLink.href = dlUrl;
    }
    if (cancelBtn) cancelBtn.style.display = 'none';
    if (retryBtn) retryBtn.style.display = 'inline-block';
    if (closeBtn) closeBtn.style.display = 'inline-block';
    return;
  } finally {
    isStartingSelfUpdate = false;
  }

  if (selfUpdatePollTimer) clearInterval(selfUpdatePollTimer);
  let disconnectCount = 0;

  selfUpdatePollTimer = setInterval(async () => {
    try {
      const sRes = await fetch(apiUrl('/api/system/self-update/status?t=' + Date.now()), { cache: 'no-store' });
      if (sRes.ok) {
        disconnectCount = 0;
        const st = await sRes.json();
        lastSelfUpdateState = st.state;

        if (st.state === 'downloading') {
          const prog = Math.min(100, Math.max(0, st.progress || 0));
          if (fillEl) fillEl.style.width = prog + '%';
          if (statusEl) statusEl.textContent = st.message || '正在下载安装包...';
          if (metricsEl) metricsEl.textContent = `${st.speed || '0 B/s'} · ${Math.round(prog)}%`;
        } else if (st.state === 'installing') {
          if (fillEl) fillEl.style.width = '100%';
          if (statusEl) statusEl.textContent = st.message || '下载完成，正在执行飞牛应用中心安装...';
          if (metricsEl) metricsEl.textContent = '正在安装...';
          if (cancelBtn) cancelBtn.disabled = true;
          if (closeX) closeX.style.display = 'none';
        } else if (st.state === 'restarting') {
          if (fillEl) fillEl.style.width = '100%';
          if (statusEl) statusEl.textContent = '安装完成，服务正在重启并重新连接...';
          if (metricsEl) metricsEl.textContent = '重启中...';
          if (cancelBtn) cancelBtn.disabled = true;
          if (closeX) closeX.style.display = 'none';
          clearInterval(selfUpdatePollTimer);
          selfUpdatePollTimer = null;
          pollReconnectAndReload(targetVer);
        } else if (st.state === 'success') {
          if (fillEl) fillEl.style.width = '100%';
          if (statusEl) statusEl.textContent = '更新成功！正在刷新页面...';
          if (metricsEl) metricsEl.textContent = '100%';
          clearInterval(selfUpdatePollTimer);
          selfUpdatePollTimer = null;
          isUpdating = false;
          setTimeout(() => location.reload(), 1200);
        } else if (st.state === 'error') {
          clearInterval(selfUpdatePollTimer);
          selfUpdatePollTimer = null;
          isUpdating = false;
          if (statusEl) statusEl.textContent = '更新过程出现异常';
          if (errorBox) {
            errorBox.style.display = 'block';
            const errText = document.getElementById('self-update-error-text');
            if (errText) errText.textContent = st.error || st.message || '安装更新失败';
            const manualLink = document.getElementById('self-update-manual-link');
            if (manualLink && dlUrl) manualLink.href = dlUrl;
          }
          if (cancelBtn) cancelBtn.style.display = 'none';
          if (retryBtn) retryBtn.style.display = 'inline-block';
          if (closeBtn) closeBtn.style.display = 'inline-block';
          if (closeX) closeX.style.display = 'inline-flex';
        } else if (st.state === 'cancelled') {
          clearInterval(selfUpdatePollTimer);
          selfUpdatePollTimer = null;
          isUpdating = false;
          closeModal('modal-self-update');
          showToast('已取消更新', 'info');
        }
      }
    } catch (e) {
      disconnectCount++;
      if (lastSelfUpdateState === 'installing' || lastSelfUpdateState === 'restarting' || disconnectCount >= 3) {
        if (statusEl) statusEl.textContent = '服务正在重启，正在重新连接...';
        if (metricsEl) metricsEl.textContent = '连接中...';
        if (cancelBtn) cancelBtn.disabled = true;
        if (closeX) closeX.style.display = 'none';
        clearInterval(selfUpdatePollTimer);
        selfUpdatePollTimer = null;
        pollReconnectAndReload(targetVer);
      }
    }
  }, 500);
}

function pollReconnectAndReload(targetVer) {
  const statusEl = document.getElementById('self-update-status-text');
  const metricsEl = document.getElementById('self-update-metrics-text');
  const closeBtn = document.getElementById('btn-self-update-close');
  const startTime = Date.now();

  const timer = setInterval(async () => {
    try {
      const res = await fetch(apiUrl('/api/system/version-check?t=' + Date.now()), { cache: 'no-store' });
      if (res.ok) {
        clearInterval(timer);
        isUpdating = false;
        if (statusEl) statusEl.textContent = '更新完成，正在进入新版本...';
        if (metricsEl) metricsEl.textContent = '100%';
        setTimeout(() => {
          location.reload();
        }, 1000);
        return;
      }
    } catch (e) {
      // Server still restarting, keep waiting
    }

    if (Date.now() - startTime > 90000) {
      clearInterval(timer);
      isUpdating = false;
      if (statusEl) statusEl.textContent = '服务重启等待超时，请稍后手动刷新网页';
      if (closeBtn) closeBtn.style.display = 'inline-block';
    }
  }, 1500);
}

async function cancelSelfUpdate() {
  const cancelBtn = document.getElementById('btn-self-update-cancel');
  if (cancelBtn) cancelBtn.disabled = true;
  try {
    await fetch(apiUrl('/api/system/self-update/cancel'), { method: 'POST' });
  } catch (e) {
    // ignore
  }
  if (selfUpdatePollTimer) {
    clearInterval(selfUpdatePollTimer);
    selfUpdatePollTimer = null;
  }
  isUpdating = false;
  closeModal('modal-self-update');
  showToast('已取消更新', 'info');
}

function updateSettingsForm() {
  const portalName = '把 Docker 放到桌面';
  const elName = document.getElementById('setting-portal-name');
  if (elName) elName.value = portalName;

  const ver = state.settings?.version || '1.1.89';
  const titleEl = document.getElementById('settings-card-title');
  if (titleEl) {
    titleEl.textContent = `v${ver} - 系统设置`;
  }
  const aboutVerEl = document.getElementById('about-app-version');
  if (aboutVerEl) {
    aboutVerEl.textContent = `v${ver}`;
  }
  document.title = `${portalName} - 容器与端口管理`;

  const allUsers = state.originalSettings?.portal_all_users ? 'true' : 'false';
  const rAll = document.querySelector(`input[name="setting-portal-all-users"][value="${allUsers}"]`);
  if (rAll) rAll.checked = true;

  const pwdEl = document.getElementById('setting-portal-password');
  const pwdConfirmEl = document.getElementById('setting-portal-password-confirm');
  if (pwdEl) pwdEl.value = '';
  if (pwdConfirmEl) pwdConfirmEl.value = '';
  const tipEl = document.getElementById('password-match-tip');
  if (tipEl) tipEl.textContent = '';
  const statusEl = document.getElementById('settings-status');
  if (statusEl) statusEl.textContent = '';

  // Update setting icon editor form fields and preview
  let iconType = state.originalSettings?.portal_icon_type;
  if (!iconType || iconType === 'upload') {
    iconType = 'lib';
  }
  const icon = state.originalSettings?.portal_icon || 'icon.png';
  const iconText = state.originalSettings?.portal_icon_text || '';
  const iconTextColor = state.originalSettings?.portal_icon_text_color || '#ffffff';
  const iconBgColor = state.originalSettings?.portal_icon_bg_color || '#1e293b';

  const elSettingIcon = document.getElementById('setting-portal-icon');
  if (elSettingIcon) elSettingIcon.value = icon;

  const elSettingTextInput = document.getElementById('setting-icon-text-input');
  if (elSettingTextInput) elSettingTextInput.value = iconText;

  updateSettingTextColorUI(iconTextColor);
  updateSettingBgColorUI(iconBgColor);

  const elSettingUrlInput = document.getElementById('setting-icon-url-input');
  if (elSettingUrlInput) {
    elSettingUrlInput.value = (iconType === 'url') ? icon : '';
  }

  const previewImg = document.getElementById('setting-icon-preview-img');
  if (iconType === 'text' && iconText) {
    setSettingIconTab('text');
    renderSettingTextIconCanvas();
  } else if (iconType === 'url' && icon) {
    setSettingIconTab('url');
    if (previewImg) previewImg.src = icon;
  } else {
    setSettingIconTab('lib');
    if (previewImg) previewImg.src = getIconUrl(icon);
  }

  collapseIconPicker('setting');
  saveIconSnapshot('setting');
  state.isSettingsDirty = false;
}

function checkSettingsDirty() {
  if (!state.originalSettings) return;
  const rAll = document.querySelector('input[name="setting-portal-all-users"]:checked');
  const curAll = rAll ? rAll.value === 'true' : false;
  const curPwd = document.getElementById('setting-portal-password')?.value || '';
  const curPwdConfirm = document.getElementById('setting-portal-password-confirm')?.value || '';

  const allUsersChanged = curAll !== state.originalSettings.portal_all_users;
  const pwdChanged = curPwd !== '' || curPwdConfirm !== '';
  const iconChanged = isIconModified('setting');

  state.isSettingsDirty = allUsersChanged || pwdChanged || iconChanged;

  const statusEl = document.getElementById('settings-status');
  if (statusEl) {
    if (state.isSettingsDirty) {
      statusEl.textContent = '有未保存的修改';
      statusEl.style.color = 'var(--text-muted)';
    } else {
      statusEl.textContent = '';
    }
  }

  const btnSave = document.getElementById('btn-save-settings');
  const btnCancel = document.getElementById('btn-cancel-settings');
  if (btnSave) btnSave.disabled = !state.isSettingsDirty;
  if (btnCancel) btnCancel.disabled = !state.isSettingsDirty;
}

// --- SSE Real-time Updates ---
function initEventSource() {
  if (state.eventSource) {
    state.eventSource.close();
  }
  const token = getAppSessionToken();
  const eventUrl = token ? apiUrl(`/api/events?session=${encodeURIComponent(token)}`) : apiUrl('/api/events');
  state.eventSource = new EventSource(eventUrl);
  state.eventSource.onmessage = (e) => {
    try {
      if (!e.data || typeof e.data !== 'string') return;
      let jsonStr = e.data.trim();
      if (jsonStr.startsWith('event:')) {
        const dataIdx = jsonStr.indexOf('data:');
        if (dataIdx !== -1) {
          jsonStr = jsonStr.slice(dataIdx + 5).trim();
        }
      }
      const parsed = JSON.parse(jsonStr);
      const data = (parsed && typeof parsed === 'object' && parsed.data) ? parsed.data : parsed;
      if (data.system) {
        state.system = data.system;
        updateSystemMetrics(data.system);
      } else if (data.cpu_percent !== undefined) {
        state.system = data;
        updateSystemMetrics(data);
      }
      if (data.snapshot) {
        state.localPorts = data.snapshot;
        if (!state.currentHostId || state.currentHostId === 'localhost') {
          state.ports = data.snapshot;
          if (state.currentTab === 'ports') {
            renderPortsTable();
          }
          updatePortCountBadge();
        }
      }
      if (data && data.type === 'docklabel_update') {
        fetchDesktopItems();
        fetchWatchcowItems();
      }
      if (data && data.type === 'log_error') {
        onNewErrorOccurred(data);
      }
    } catch (err) {
      console.error('SSE parse error:', err);
    }
  };
  state.eventSource.addEventListener('docklabel_update', () => {
    fetchDesktopItems();
    fetchWatchcowItems();
  });
  state.eventSource.addEventListener('log_error', (e) => {
    try {
      const data = JSON.parse(e.data);
      onNewErrorOccurred(data);
    } catch (_) {}
  });
  state.eventSource.onerror = () => {
    // Retry on failure
  };
}

function updatePortCountBadge() {
  const badge = document.getElementById('port-count-badge');
  if (badge) badge.textContent = state.ports.length;
}

function updateDesktopCountBadge() {
  const badge = document.getElementById('desktop-count-badge');
  if (badge) badge.textContent = (state.desktopItems ? state.desktopItems.length : 0) + (state.watchcowItems ? state.watchcowItems.length : 0);
}

function updateDesktopBadge() {
  updateDesktopCountBadge();
}

function updateSystemMetrics(sys) {
  if (!sys) return;
  const cpuPct = Math.round(sys.cpu_percent || 0);
  const memPct = Math.round(sys.mem_percent || 0);



  // System pane
  const cardCpu = document.getElementById('card-cpu');
  const fillCpu = document.getElementById('fill-cpu');
  if (cardCpu) cardCpu.textContent = `${cpuPct}%`;
  if (fillCpu) fillCpu.style.width = `${Math.min(100, cpuPct)}%`;

  const cardMem = document.getElementById('card-mem');
  const fillMem = document.getElementById('fill-mem');
  if (cardMem) {
    const usedGB = (sys.mem_used_bytes / (1024 ** 3)).toFixed(1);
    const totalGB = (sys.mem_total_bytes / (1024 ** 3)).toFixed(1);
    cardMem.textContent = `${usedGB} / ${totalGB} GB (${memPct}%)`;
  }
  if (fillMem) fillMem.style.width = `${Math.min(100, memPct)}%`;

  const cardDisk = document.getElementById('card-disk');
  const fillDisk = document.getElementById('fill-disk');
  if (cardDisk) {
    const usedGB = (sys.disk_used_bytes / (1024 ** 3)).toFixed(1);
    const totalGB = (sys.disk_total_bytes / (1024 ** 3)).toFixed(1);
    const diskPct = Math.round(sys.disk_percent || 0);
    cardDisk.textContent = `${usedGB} / ${totalGB} GB (${diskPct}%)`;
    if (fillDisk) fillDisk.style.width = `${Math.min(100, diskPct)}%`;
  }

  const cardNet = document.getElementById('card-net');
  if (cardNet) {
    cardNet.textContent = `↓ ${formatRate(sys.net_rx_bytes_sec)}  ↑ ${formatRate(sys.net_tx_bytes_sec)}`;
  }
}

function renderHostInfo(host) {
  if (!host) return;
  document.getElementById('host-name').textContent = host.hostname || '';
  document.getElementById('host-os').textContent = host.os_pretty || host.os_name || '';
  document.getElementById('host-kernel').textContent = host.kernel || '';
  document.getElementById('host-arch').textContent = host.arch || '';
  document.getElementById('host-ip').textContent = host.primary_ip || '';

  if (host.uptime_seconds) {
    const days = Math.floor(host.uptime_seconds / 86400);
    const hours = Math.floor((host.uptime_seconds % 86400) / 3600);
    document.getElementById('host-uptime').textContent = `${days} 天 ${hours} 小时`;
  }

  const ifaceTbody = document.getElementById('iface-tbody');
  if (!ifaceTbody) return;
  if (!host.interfaces || host.interfaces.length === 0) {
    ifaceTbody.innerHTML = '<tr><td colspan="6" class="empty-state">未获取到网络接口</td></tr>';
    return;
  }

  let html = '';
  for (const iface of host.interfaces) {
    const ips = (iface.ipv4 || []).join(', ') || '';
    const status = iface.is_up ? '<span class="status-badge active">活跃</span>' : '<span class="status-badge paused">未激活</span>';
    html += `<tr>
      <td><code>${escapeHtml(iface.name)}</code></td>
      <td>${escapeHtml(iface.type_label || iface.type)}</td>
      <td>${iface.mac ? `<code>${escapeHtml(iface.mac)}</code>` : ''}</td>
      <td>${ips ? `<code>${escapeHtml(ips)}</code>` : ''}</td>
      <td>${status}</td>
      <td class="filler-col"></td>
    </tr>`;
  }
  ifaceTbody.innerHTML = html;
}

// --- Sink Rules Management ---
const DEFAULT_SINK_RULES = [
  'zerotier',
  'tailscale',
  'cloudflared',
  'frpc',
  'frps',
  'wireguard',
  'wg-easy',
  'easytier',
  'headscale',
  'nps',
  'npc'
];

function getSinkRules() {
  const stored = localStorage.getItem('fn_docker_sink_rules');
  if (stored !== null) {
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) {
        return parsed.map(s => String(s).trim().toLowerCase()).filter(Boolean);
      }
    } catch (_) {}
  }
  return [...DEFAULT_SINK_RULES];
}

function saveSinkRules(rules) {
  localStorage.setItem('fn_docker_sink_rules', JSON.stringify(rules));
}

function matchSinkRule(targetStr, rule) {
  if (!targetStr || !rule) return false;
  // If rule is short (<= 4 chars, e.g. nps, npc, frpc), require word/punctuation boundary
  // so that "synps", "jsonps", etc. won't be falsely matched
  if (rule.length <= 4) {
    const escaped = rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
    return regex.test(targetStr);
  }
  // For longer distinctive names (>= 5 chars, e.g. tailscale, zerotier, cloudflared), substring match is safe
  return targetStr.includes(rule);
}

function renderPortRowHtml(p, matchingItems) {
  const isRemote = state.currentHostId && state.currentHostId !== 'localhost';
  let portUrl = '';
  if (isRemote) {
    let hostAddr = '';
    if (state.currentHostId.startsWith('lan:')) {
      hostAddr = state.currentHostId.slice(4);
    } else {
      const h = (state.hosts || []).find(x => x.id === state.currentHostId);
      if (h) hostAddr = h.host;
    }
    portUrl = `http://${hostAddr || 'localhost'}:${p.local_port}/`;
  } else {
    portUrl = getHostTargetUrl(p.local_port, 'http', '/');
  }
  const isNeedsSSH = !!p.needs_ssh;
  const isDocker = !isNeedsSSH && p.docker && p.docker.is_docker;
  const procDisplayName = isNeedsSSH
    ? `端口-${p.local_port}`
    : (isDocker ? p.docker.container_name : (p.process_name || '系统服务'));
  const procTag = isNeedsSSH
    ? `<span class="link-needs-ssh" title="未配置或无法连接 SSH，点击配置 SSH 凭据以读取容器与进程详情">需配置ssh</span>`
    : (isDocker
      ? `<span class="proc-tag tag-docker" title="Docker 容器: ${escapeHtml(p.docker.image || procDisplayName)}">${escapeHtml(procDisplayName)}</span>`
      : `<span class="proc-tag tag-host" title="系统进程: ${escapeHtml(p.exe || procDisplayName)}">${escapeHtml(procDisplayName)}</span>`);

  const matching = Array.isArray(matchingItems) ? matchingItems : getMatchingDesktopItems(p.local_port);
  const count = matching.length || (state.desktopItemsLoaded ? 0 : (p.desktop_count || (p.has_desktop ? 1 : 0)));

  let desktopCell = '';
  if (count > 0) {
    desktopCell = `
      <div class="desktop-btn-group">
        <button class="btn btn-sm btn-success btn-manage-desktop-port" data-port="${p.local_port}" data-count="${count}" title="点击查看或编辑已创建的桌面图标">
          <span class="btn-text">已配置</span><span class="btn-badge">${count}</span>
        </button>
        <button class="btn btn-sm btn-outline-primary btn-add-another-desktop" data-port="${p.local_port}" data-name="${escapeHtml(procDisplayName)}" data-container="${escapeHtml(isDocker ? p.docker.container_name : '')}" data-image="${escapeHtml(isDocker && p.docker.image ? p.docker.image : '')}" title="为此端口添加另一个不同路径或名称的桌面图标">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        </button>
      </div>`;
  } else {
    desktopCell = `
      <button class="btn btn-sm btn-primary btn-add-port-to-desktop" data-port="${p.local_port}" data-name="${escapeHtml(procDisplayName)}" data-container="${escapeHtml(isDocker ? p.docker.container_name : '')}" data-image="${escapeHtml(isDocker && p.docker.image ? p.docker.image : '')}">
        <span>放到桌面</span>
      </button>`;
  }

  let resText = '';
  if (!isNeedsSSH) {
    const cpuText = p.cpu_percent > 0.1 ? `${p.cpu_percent.toFixed(1)}%` : '';
    const rssText = p.mem_rss_bytes > 0 ? formatBytes(p.mem_rss_bytes) : '';
    if (cpuText && rssText) {
      resText = `${cpuText} / ${rssText}`;
    } else if (cpuText) {
      resText = cpuText;
    } else if (rssText) {
      resText = rssText;
    }
  }

  const protoUpper = (p.protocol || 'TCP').toUpperCase();
  const isPureUdp = protoUpper === 'UDP';
  const protoClass = isPureUdp ? 'text-proto-udp' : 'text-proto-tcp';
  const portClass = isPureUdp ? 'port-link-udp' : 'port-link-tcp';

  let protoPrefix = protoUpper;
  if (protoUpper.includes('TCP') && protoUpper.includes('UDP')) {
    protoPrefix = 'TCP/UDP';
  } else if (protoUpper.includes('UDP')) {
    protoPrefix = 'UDP';
  } else {
    protoPrefix = 'TCP';
  }
  const portTitle = `（${protoPrefix}）在浏览器新窗口打开 ${portUrl}`;

  return `<tr>
    <td>
      <a href="${portUrl}" target="_blank" rel="noopener noreferrer" class="port-link ${portClass}" title="${portTitle}">
        <span>${p.local_port}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
      </a>
    </td>
    <td class="col-hide-minimal">
      <span class="${protoClass}">${escapeHtml(p.protocol)}</span>
    </td>
    <td class="col-hide-minimal"><code>${escapeHtml(p.local_ip || '0.0.0.0')}</code></td>
    <td>${procTag}</td>
    <td class="col-hide-minimal" style="font-variant-numeric: tabular-nums;">${resText}</td>
    <td>${desktopCell}</td>
    <td>
      <div class="table-actions">
        <button class="btn btn-sm btn-secondary btn-view-port-detail" data-port="${p.local_port}">
          <span>详情</span>
        </button>
      </div>
    </td>
    <td class="filler-col"></td>
  </tr>`;
}

// --- Table Layout Auto-Wrapping ---
function adjustTableWrapping(table) {
  if (!table) return;
  const container = table.closest('.table-container');
  if (!container || container.clientWidth <= 0) return;

  const shouldWrap = table.scrollWidth > container.clientWidth;
  if (table.classList.contains('table-wrap') !== shouldWrap) {
    table.classList.toggle('table-wrap', shouldWrap);
  }
}

function adjustAllTableWrapping() {
  document.querySelectorAll('.table-container table.data-table').forEach(table => {
    adjustTableWrapping(table);
  });
}

function initTableAutoWrapObservers() {
  if (typeof ResizeObserver === 'undefined') {
    window.addEventListener('resize', adjustAllTableWrapping);
    return;
  }
  const ro = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const table = entry.target.querySelector('table.data-table');
      if (table) {
        adjustTableWrapping(table);
      }
    }
  });
  document.querySelectorAll('.table-container').forEach(container => {
    ro.observe(container);
  });
  window.addEventListener('resize', adjustAllTableWrapping);
}

// --- Render Ports Table ---
function renderPortsTable() {
  const tbody = document.getElementById('ports-tbody');
  if (!tbody) return;

  const query = state.portSearch.trim().toLowerCase();

  const filtered = state.ports.filter(p => {
    // Search matching
    if (query) {
      const matchPort = String(p.local_port).includes(query);
      const matchProc = (p.process_name || '').toLowerCase().includes(query);
      const matchDocker = (p.docker && p.docker.container_name || '').toLowerCase().includes(query);
      const matchExe = (p.exe || '').toLowerCase().includes(query);
      if (!matchPort && !matchProc && !matchDocker && !matchExe) return false;
    }

    // Dropdown 1: Source filter ('all' | 'docker' | 'host')
    const isNeedsSSH = !!p.needs_ssh;
    const isDocker = !isNeedsSSH && p.docker && p.docker.is_docker;
    if (state.portFilterSource === 'docker' && !isDocker) return false;
    if (state.portFilterSource === 'host' && (isDocker || isNeedsSSH)) return false;

    // Dropdown 2: Protocol filter ('all' | 'tcp' | 'udp')
    const protoStr = (p.protocol || '').toLowerCase();
    const isTcp = (p.protocols || []).some(x => x.toLowerCase().includes('tcp')) || protoStr.includes('tcp');
    const isUdp = (p.protocols || []).some(x => x.toLowerCase().includes('udp')) || protoStr.includes('udp');
    if (state.portFilterProto === 'tcp' && !isTcp) return false;
    if (state.portFilterProto === 'udp' && !isUdp) return false;

    return true;
  });

  if (filtered.length === 0) {
    const isUnconfiguredRemote = state.currentHostId && (
      state.currentHostId.startsWith('lan:') ||
      (state.hosts || []).some(h => h.id === state.currentHostId && (h.status === 'unconfigured' || (!h.password && !h.private_key)))
    );

    if (isUnconfiguredRemote) {
      const tipText = state.portFilterSource === 'docker'
        ? '没有符合条件的 Docker 容器端口，<span class="link-config-ssh-inline" style="color: #2563eb; cursor: pointer; text-decoration: underline;">设置SSH</span>后可识别容器与更多详情'
        : '没有符合条件的端口，<span class="link-config-ssh-inline" style="color: #2563eb; cursor: pointer; text-decoration: underline;">设置SSH</span>后可显示更多详情';
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state">${tipText}</td></tr>`;
      tbody.querySelector('.link-config-ssh-inline')?.addEventListener('click', (e) => {
        e.preventDefault();
        openHostSettingsModal();
      });
    } else {
      tbody.innerHTML = '<tr><td colspan="8" class="empty-state">没有符合条件的端口</td></tr>';
    }
    return;
  }

  // Split into normal items and sink items
  const sinkRules = getSinkRules();
  const isSinkItem = (p) => {
    if (!sinkRules || !sinkRules.length) return false;
    const containerName = (p.docker && p.docker.container_name ? p.docker.container_name : '').toLowerCase();
    const imageName = (p.docker && p.docker.image ? p.docker.image : '').toLowerCase();
    const procName = (p.process_name || '').toLowerCase();
    const exeName = (p.exe || '').toLowerCase();
    return sinkRules.some(r =>
      matchSinkRule(containerName, r) ||
      matchSinkRule(imageName, r) ||
      matchSinkRule(procName, r) ||
      matchSinkRule(exeName, r)
    );
  };

  const normalItems = [];
  const sinkItems = [];
  for (const p of filtered) {
    if (isSinkItem(p)) {
      sinkItems.push(p);
    } else {
      normalItems.push(p);
    }
  }

  const desktopMap = getDesktopItemsMapForCurrentHost();
  let html = '';
  for (const p of normalItems) {
    html += renderPortRowHtml(p, desktopMap.get(p.local_port));
  }

  if (sinkItems.length > 0) {
    if (normalItems.length > 0) {
      html += `
        <tr class="table-sink-divider-row" aria-hidden="true">
          <td colspan="8" class="table-sink-divider-cell">
            <span class="table-sink-title">置底</span>
          </td>
        </tr>`;
    }
    for (const p of sinkItems) {
      html += renderPortRowHtml(p, desktopMap.get(p.local_port));
    }
  }

  tbody.innerHTML = html;

  // Bind actions
  tbody.querySelectorAll('.btn-add-port-to-desktop').forEach(btn => {
    btn.addEventListener('click', () => {
      const port = parseInt(btn.dataset.port, 10);
      const name = btn.dataset.name || `端口-${port}`;
      const container = btn.dataset.container || '';
      const image = btn.dataset.image || '';
      openCreateDesktopModalWithPort(port, name, container, image);
    });
  });

  tbody.querySelectorAll('.btn-manage-desktop-port').forEach(btn => {
    btn.addEventListener('click', () => {
      const port = parseInt(btn.dataset.port, 10);
      const matching = getMatchingDesktopItems(port);
      if (matching.length === 1) {
        openEditDesktopModal(matching[0].id);
      } else if (matching.length > 1) {
        const portObj = state.ports.find(x => x.local_port === port);
        const name = portObj && portObj.docker && portObj.docker.is_docker
          ? portObj.docker.container_name
          : (portObj && portObj.process_name ? portObj.process_name : `端口-${port}`);
        openPortDesktopListModal(port, name, matching);
      } else {
        openCreateDesktopModalWithPort(port, `端口-${port}`);
      }
    });
  });

  tbody.querySelectorAll('.btn-add-another-desktop').forEach(btn => {
    btn.addEventListener('click', () => {
      const port = parseInt(btn.dataset.port, 10);
      const name = btn.dataset.name || `端口-${port}`;
      const container = btn.dataset.container || '';
      const image = btn.dataset.image || '';
      openCreateDesktopModalWithPort(port, name, container, image);
    });
  });

  tbody.querySelectorAll('.btn-view-port-detail').forEach(btn => {
    btn.addEventListener('click', () => {
      const port = parseInt(btn.dataset.port, 10);
      openPortDetailModal(port);
    });
  });

  tbody.querySelectorAll('.link-needs-ssh').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openHostSettingsModal();
    });
  });

  adjustTableWrapping(document.getElementById('ports-table'));
}

// --- Render Desktop Items Table ---
function renderDesktopTable() {
  const tbody = document.getElementById('desktop-tbody');
  if (!tbody) return;

  if (!state.desktopItemsLoaded && !state.watchcowItemsLoaded) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state"><span class="spinner-small" style="margin-right: 8px;"></span>正在载入桌面图标...</td></tr>';
    return;
  }

  const query = state.desktopSearch.trim().toLowerCase();
  const filtered = state.desktopItems.filter(item => {
    if (!query) return true;
    return (item.name || '').toLowerCase().includes(query) ||
      (item.target_url || '').toLowerCase().includes(query) ||
      (item.container_name || '').toLowerCase().includes(query) ||
      String(item.port || '').includes(query);
  });

  const filteredWatchcow = (state.watchcowItems || []).filter(item => {
    if (!query) return true;
    return (item.name || '').toLowerCase().includes(query) ||
      (item.container_name || '').toLowerCase().includes(query) ||
      String(item.port || '').includes(query);
  });

  let html = '';

  if (!state.desktopItemsLoaded) {
    html += '<tr><td colspan="7" class="empty-state" style="padding: 1.5rem 1rem; color: var(--text-muted);"><span class="spinner-small" style="margin-right: 8px;"></span>正在载入手动桌面图标...</td></tr>';
  } else if (filtered.length === 0) {
    if (state.watchcowItemsLoaded && filteredWatchcow.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-state">' + (query ? '未找到匹配的桌面图标' : '暂无已创建的桌面图标') + '</td></tr>';
      return;
    }
    html += '<tr><td colspan="7" class="empty-state" style="padding: 1.5rem 1rem;">暂无手动添加的桌面图标</td></tr>';
  } else {
    for (const item of filtered) {
      const pathSuffix = (item.path && item.path !== '/') ? item.path : '';
      let modeText = '本机端口';
      let targetText = `:${item.port}${pathSuffix}`;
      if (item.mode === 'proxy') {
        modeText = '端口映射';
        targetText = `${item.target_url}${pathSuffix} ➔ :${item.port}`;
      } else if (item.mode === 'shortcut') {
        modeText = '网页链接';
        targetText = item.target_url;
      }

      const openModeText = item.ui_type === 'iframe' ? '内部弹窗' : '新标签页';
      const openModeClass = item.ui_type === 'iframe' ? 'type-sub-iframe' : 'type-sub-tab';
      const typeColHtml = `
        <div>
          <div style="font-size: 0.85rem; color: var(--text-main); font-weight: 500;">${escapeHtml(modeText)}</div>
          <div class="${openModeClass}" style="font-size: 0.85rem; margin-top: 2px;">${escapeHtml(openModeText)}</div>
        </div>`;

      const hasIcon = !item.no_display;
      const hasContextMenu = Array.isArray(item.file_types) && item.file_types.length > 0;
      let entryText = '图标';
      if (hasIcon && hasContextMenu) {
        entryText = '图标/右键';
      } else if (hasIcon && !hasContextMenu) {
        entryText = '图标';
      } else if (!hasIcon && hasContextMenu) {
        entryText = '右键';
      } else {
        entryText = '';
      }
      const permText = item.all_users ? '所有用户' : '仅管理员';
      const permClass = item.all_users ? 'perm-sub-all' : 'perm-sub-admin';
      const entryColHtml = `
        <div>
          <div style="font-size: 0.85rem; color: var(--text-main); font-weight: 500;">${entryText}</div>
          <div class="${permClass}" style="font-size: 0.85rem; margin-top: 2px;">${permText}</div>
        </div>`;

      const toggleHtml = `
        <div class="status-toggle-wrapper">
          <label class="toggle-switch" title="${item.enabled ? '点击停用' : '点击启用'}">
            <input type="checkbox" class="desktop-toggle-checkbox" data-id="${item.id}" ${item.enabled ? 'checked' : ''}>
            <span class="toggle-slider"></span>
          </label>
        </div>`;

      const iconSrc = getIconUrl(item.icon);

      let statusColHtml = toggleHtml;
      const isReconciling = !!item.reconciling;
      if (isReconciling || item._updating) {
        const statusText = item._statusText || item.status_text || (isReconciling ? '恢复中...' : '更新中...');
        statusColHtml = `
          <div class="status-updating-badge">
            <span class="spinner-small"></span>
            <span>${escapeHtml(statusText)}</span>
          </div>`;
      } else if (item._error) {
        statusColHtml = `
          <div class="status-error-badge" style="display: inline-flex; align-items: center; gap: 4px; color: #ef4444; font-size: 0.82rem; font-weight: 500;" title="${escapeHtml(item._statusText || '')}">
            <span>⚠️</span>
            <span>${escapeHtml(item._statusText || '操作失败')}</span>
          </div>`;
      }

      const isUpdating = !!item._updating || isReconciling;

      const containerHint = item.container_name
        ? `<div style="font-size: 0.76rem; color: var(--text-muted); font-weight: normal; margin-top: 2px;">${escapeHtml(item.container_name)}</div>`
        : '';

      html += `
        <tr data-id="${item.id}" class="${isUpdating ? 'row-updating' : ''}">
          <td>
            <div class="name-with-icon">
              <img class="icon-cell-img" src="${iconSrc}" onerror="this.src='${apiUrl('/default_item_icon.png')}'" alt="图标">
              <div class="name-with-icon-text">
                <div style="font-weight: 600; color: var(--text-main); font-size: 0.92rem;">
                  ${escapeHtml(item.name)}
                </div>
                ${containerHint}
              </div>
            </div>
          </td>
          <td>${typeColHtml}</td>
          <td>${entryColHtml}</td>
          <td><code>${escapeHtml(targetText)}</code></td>
          <td>${statusColHtml}</td>
          <td>
            <div class="table-actions">
              <button class="btn btn-sm btn-secondary btn-edit-desktop" data-id="${item.id}" ${isUpdating ? 'disabled' : ''}>
                <span>编辑</span>
              </button>
            </div>
          </td>
          <td class="filler-col"></td>
        </tr>`;
    }
  }

  if (!state.watchcowItemsLoaded) {
    html += `
      <tr class="table-sink-divider-row" aria-hidden="true">
        <td colspan="7" class="table-sink-divider-cell">
          <span class="table-sink-title">以下图标读取自 Compose 中的 Watchcow 标签；如需修改，请编辑 Compose 配置后刷新</span>
        </td>
      </tr>
      <tr>
        <td colspan="7" class="empty-state" style="padding: 1.5rem 1rem; color: var(--text-muted);">
          <span class="spinner-small" style="margin-right: 8px;"></span>正在扫描 Watchcow 标签条目...
        </td>
      </tr>`;
  } else if (filteredWatchcow.length > 0) {
    html += `
      <tr class="table-sink-divider-row" aria-hidden="true">
        <td colspan="7" class="table-sink-divider-cell">
          <span class="table-sink-title">以下图标读取自 Compose 中的 Watchcow 标签；如需修改，请编辑 Compose 配置后刷新</span>
        </td>
      </tr>`;

    for (const item of filteredWatchcow) {
      const iconSrc = getIconUrl(item.display_icon || item.icon);
      let modeText = '本机端口';
      let targetText = `:${item.port}${item.path && item.path !== '/' ? item.path : ''}`;
      if (item.mode === 'shortcut') {
        modeText = '网页链接';
        targetText = item.target_url || item.redirect || `:${item.port}`;
      } else if (item.mode === 'proxy') {
        modeText = '端口映射';
        targetText = `${item.target_url} ➔ :${item.port}`;
      }

      const openModeText = item.ui_type === 'iframe' ? '内部弹窗' : '新标签页';
      const openModeClass = item.ui_type === 'iframe' ? 'type-sub-iframe' : 'type-sub-tab';
      const typeColHtml = `
        <div>
          <div style="font-size: 0.85rem; color: var(--text-main); font-weight: 500;">${escapeHtml(modeText)}</div>
          <div class="${openModeClass}" style="font-size: 0.85rem; margin-top: 2px;">${escapeHtml(openModeText)}</div>
        </div>`;

      const hasIcon = !item.no_display;
      const hasContextMenu = Array.isArray(item.file_types) && item.file_types.length > 0;
      let entryText = '图标';
      if (hasIcon && hasContextMenu) {
        entryText = '图标/右键';
      } else if (hasIcon && !hasContextMenu) {
        entryText = '图标';
      } else if (!hasIcon && hasContextMenu) {
        entryText = '右键';
      } else {
        entryText = '';
      }
      const permText = item.all_users ? '所有用户' : '仅管理员';
      const permClass = item.all_users ? 'perm-sub-all' : 'perm-sub-admin';
      const entryColHtml = `
        <div>
          <div style="font-size: 0.85rem; color: var(--text-main); font-weight: 500;">${entryText}</div>
          <div class="${permClass}" style="font-size: 0.85rem; margin-top: 2px;">${permText}</div>
        </div>`;

      const containerHint = item.container_name
        ? `<div style="font-size: 0.76rem; color: var(--text-muted); font-weight: normal; margin-top: 2px;">${escapeHtml(item.container_name)}</div>`
        : '';

      const toggleHtml = `
        <div class="status-toggle-wrapper">
          <label class="toggle-switch" title="${item.enabled ? '点击停用' : '点击启用'}">
            <input type="checkbox" class="watchcow-toggle-checkbox" data-id="${escapeHtml(item.id)}" ${item.enabled ? 'checked' : ''}>
            <span class="toggle-slider"></span>
          </label>
        </div>`;

      let statusColHtml = toggleHtml;
      const isReconciling = !!item.reconciling;
      if (isReconciling || item._updating) {
        const statusText = item._statusText || item.status_text || (isReconciling ? '恢复中...' : '更新中...');
        statusColHtml = `
          <div class="status-updating-badge">
            <span class="spinner-small"></span>
            <span>${escapeHtml(statusText)}</span>
          </div>`;
      } else if (item._error) {
        statusColHtml = `
          <div class="status-error-badge" style="display: inline-flex; align-items: center; gap: 4px; color: #ef4444; font-size: 0.82rem; font-weight: 500;" title="${escapeHtml(item._statusText || '')}">
            <span>⚠️</span>
            <span>${escapeHtml(item._statusText || '操作失败')}</span>
          </div>`;
      }

      const isUpdating = !!item._updating || isReconciling;

      html += `<tr class="${isUpdating ? 'row-updating' : ''}">
        <td>
          <div class="name-with-icon">
            <img class="icon-cell-img" src="${iconSrc}" onerror="this.src='${apiUrl('/default_item_icon.png')}'" alt="图标">
            <div class="name-with-icon-text">
              <strong>${escapeHtml(item.name)}</strong>
              ${containerHint}
            </div>
          </div>
        </td>
        <td>${typeColHtml}</td>
        <td>${entryColHtml}</td>
        <td><code>${escapeHtml(targetText)}</code></td>
        <td>${statusColHtml}</td>
        <td>
          <div class="table-actions">
            <button class="btn btn-sm btn-secondary btn-copy-watchcow" data-id="${escapeHtml(item.id)}" title="基于此配置新建桌面图标">
              <span>复制</span>
            </button>
          </div>
        </td>
        <td class="filler-col"></td>
      </tr>`;
    }
  }

  tbody.innerHTML = html;

  tbody.querySelectorAll('.desktop-toggle-checkbox').forEach(chk => {
    chk.addEventListener('change', async () => {
      const id = chk.dataset.id;
      if (chk.disabled) return;

      const item = state.desktopItems.find(i => i.id === id);
      if (item) {
        item._updating = true;
        item._statusText = chk.checked ? '启用中...' : '停用中...';
        item._error = false;
        renderDesktopTable();
      }

      reportClientLog('action', '用户切换桌面图标状态', `ID: ${id}, 目标状态: ${chk.checked ? '启用' : '停用'}`, { id, checked: chk.checked });

      try {
        const res = await fetch(apiUrl(`/api/desktop/items/${id}/toggle`), { method: 'POST' });
        if (res.ok) {
          const updated = await res.json();
          const targetItem = state.desktopItems.find(i => i.id === id);
          if (targetItem) {
            targetItem.enabled = updated.enabled;
            targetItem._updating = false;
            targetItem._statusText = null;
          }
          showToast(`已成功${updated.enabled ? '启用' : '停用'}桌面图标`, 'success');
          renderDesktopTable();
          fetchPorts();
        } else {
          const errData = await res.json().catch(() => ({}));
          const errMsg = errData.error || res.statusText;
          showToast('切换状态失败: ' + errMsg, 'error', 5000);
          const targetItem = state.desktopItems.find(i => i.id === id);
          if (targetItem) {
            targetItem._updating = false;
            targetItem._error = true;
            targetItem._statusText = errMsg;
          }
          renderDesktopTable();
        }
      } catch (e) {
        showToast('网络请求异常: ' + e.message, 'error', 5000);
        const targetItem = state.desktopItems.find(i => i.id === id);
        if (targetItem) {
          targetItem._updating = false;
          targetItem._error = true;
          targetItem._statusText = e.message;
        }
        renderDesktopTable();
      }
    });
  });

  tbody.querySelectorAll('.watchcow-toggle-checkbox').forEach(chk => {
    chk.addEventListener('change', async () => {
      const id = chk.dataset.id;
      if (chk.disabled) return;

      const item = (state.watchcowItems || []).find(i => i.id === id);
      if (item) {
        item._updating = true;
        item._statusText = chk.checked ? '启用中...' : '停用中...';
        item._error = false;
        renderDesktopTable();
      }

      reportClientLog('action', '用户切换容器标签条目状态', `ID: ${id}, 目标状态: ${chk.checked ? '启用' : '停用'}`, { id, checked: chk.checked });

      try {
        const res = await fetch(apiUrl(`/api/desktop/docklabel/${encodeURIComponent(id)}/toggle`), { method: 'POST' });
        if (res.ok) {
          const updated = await res.json();
          const targetItem = (state.watchcowItems || []).find(i => i.id === id);
          if (targetItem) {
            targetItem.enabled = updated.enabled;
            targetItem._updating = false;
            targetItem.reconciling = false;
            targetItem.status_text = null;
            targetItem._statusText = null;
          }
          showToast(`已成功${updated.enabled ? '启用' : '停用'}桌面图标`, 'success');
          renderDesktopTable();
          fetchPorts();
          await fetchWatchcowItems();
          scheduleReconcilePolling();
        } else {
          const errData = await res.json().catch(() => ({}));
          const errMsg = errData.error || res.statusText;
          showToast('切换状态失败: ' + errMsg, 'error', 5000);
          const targetItem = (state.watchcowItems || []).find(i => i.id === id);
          if (targetItem) {
            targetItem._updating = false;
            targetItem.reconciling = false;
            targetItem._error = true;
            targetItem._statusText = errMsg;
          }
          renderDesktopTable();
        }
      } catch (e) {
        showToast('网络请求异常: ' + e.message, 'error', 5000);
        const targetItem = (state.watchcowItems || []).find(i => i.id === id);
        if (targetItem) {
          targetItem._updating = false;
          targetItem.reconciling = false;
          targetItem._error = true;
          targetItem._statusText = e.message;
        }
        renderDesktopTable();
      }
    });
  });

  tbody.querySelectorAll('.btn-edit-desktop').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      openEditDesktopModal(id);
    });
  });

  tbody.querySelectorAll('.btn-copy-watchcow').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      openCreateDesktopModalFromWatchcow(id);
    });
  });

  adjustTableWrapping(document.getElementById('desktop-table'));
}

// --- Render Processes Table ---
function renderProcessesTable() {
  const tbody = document.getElementById('proc-tbody');
  if (!tbody) return;

  const query = state.procSearch.trim().toLowerCase();
  let list = [...state.processes];

  if (query) {
    list = list.filter(p => {
      return String(p.pid).includes(query) ||
        p.name.toLowerCase().includes(query) ||
        p.user.toLowerCase().includes(query);
    });
  }

  // Update header indicators
  document.querySelectorAll('#proc-table thead .sortable-th').forEach(th => {
    const isCur = th.dataset.sort === state.procSort;
    th.classList.toggle('sort-active', isCur);
    const icon = th.querySelector('.sort-icon');
    if (icon) {
      icon.textContent = isCur ? (state.procSortDir === 'asc' ? ' ▲' : ' ▼') : '';
    }
  });

  list.sort((a, b) => {
    let cmp = 0;
    switch (state.procSort) {
      case 'pid':
        cmp = a.pid - b.pid;
        break;
      case 'name':
        cmp = (a.name || '').localeCompare(b.name || '');
        break;
      case 'user':
        cmp = (a.user || '').localeCompare(b.user || '');
        break;
      case 'state':
        cmp = (a.state || '').localeCompare(b.state || '');
        break;
      case 'cpu':
        cmp = a.cpu_percent - b.cpu_percent;
        break;
      case 'mem':
        cmp = a.mem_rss_bytes - b.mem_rss_bytes;
        break;
      case 'io':
        cmp = (a.io_read_rate + a.io_write_rate) - (b.io_read_rate + b.io_write_rate);
        break;
      case 'net':
        cmp = ((a.net_rx_rate || 0) + (a.net_tx_rate || 0)) - ((b.net_rx_rate || 0) + (b.net_tx_rate || 0));
        break;
      case 'docker': {
        const d1 = (a.docker && a.docker.container_name) || '';
        const d2 = (b.docker && b.docker.container_name) || '';
        cmp = d1.localeCompare(d2);
        break;
      }
      default:
        cmp = a.cpu_percent - b.cpu_percent;
    }
    return state.procSortDir === 'desc' ? -cmp : cmp;
  });

  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="10" class="empty-state">没有符合条件的进程</td></tr>';
    return;
  }

  let html = '';
  for (const p of list.slice(0, 150)) { // Limit to top 150 for peak DOM performance
    const hasDocker = !!(p.docker && p.docker.is_docker && p.docker.container_name);
    const dockerTag = hasDocker
      ? `<span class="proc-container-name" title="Docker 容器: ${escapeHtml(p.docker.image || p.docker.container_name)}">${escapeHtml(p.docker.container_name)}</span>`
      : '';
    html += `<tr>
      <td><code>${p.pid}</code></td>
      <td><strong>${escapeHtml(p.name)}</strong></td>
      <td>${escapeHtml(p.user || 'root')}</td>
      <td>${escapeHtml(p.state)}</td>
      <td style="font-variant-numeric: tabular-nums;">${p.cpu_percent.toFixed(1)}%</td>
      <td style="font-variant-numeric: tabular-nums;">${formatBytes(p.mem_rss_bytes)}</td>
      <td style="font-variant-numeric: tabular-nums;">${formatRate(p.io_read_rate + p.io_write_rate)}</td>
      <td style="font-variant-numeric: tabular-nums; white-space: nowrap;">
        <span title="下载网速">↓ ${formatRate(p.net_rx_rate || 0)}</span>
        <span title="上传网速" style="margin-left: 6px;">↑ ${formatRate(p.net_tx_rate || 0)}</span>
      </td>
      <td>${dockerTag}</td>
      <td class="filler-col"></td>
    </tr>`;
  }
  tbody.innerHTML = html;
  adjustTableWrapping(document.getElementById('proc-table'));
}

function initProcTableSort() {
  document.querySelectorAll('#proc-table thead .sortable-th').forEach(th => {
    th.addEventListener('click', () => {
      const field = th.dataset.sort;
      if (state.procSort === field) {
        state.procSortDir = state.procSortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.procSort = field;
        state.procSortDir = (field === 'pid' || field === 'name' || field === 'user' || field === 'state' || field === 'docker') ? 'asc' : 'desc';
      }
      renderProcessesTable();
    });
  });
}

// --- Modals & Desktop Item Forms ---
function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('active');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('active');
}

function setProxyTargetUrlFields(urlStr) {
  const elProto = document.getElementById('item-proxy-protocol');
  const elHost = document.getElementById('item-proxy-host');
  const elPort = document.getElementById('item-proxy-target-port');
  const elPath = document.getElementById('item-proxy-path');
  const elTarget = document.getElementById('item-target-url');

  if (elTarget) elTarget.value = urlStr || '';

  if (!urlStr) {
    if (elProto) elProto.value = 'http';
    if (elHost) elHost.value = '';
    if (elPort) elPort.value = '';
    if (elPath) elPath.value = '';
    return;
  }

  urlStr = urlStr.trim();
  let proto = 'http';
  let host = '';
  let port = '';
  let path = '';

  if (/^https?:\/\//i.test(urlStr)) {
    try {
      const u = new URL(urlStr);
      proto = (u.protocol || 'http').replace(':', '').toLowerCase();
      host = u.hostname || '';
      port = u.port || '';
      path = (u.pathname && u.pathname !== '/') ? u.pathname : '';
      if (u.search) path += u.search;
    } catch (_) {
      const m = urlStr.match(/^(https?):\/\/([^:/]+)(?::(\d+))?(\/.*)?$/i);
      if (m) {
        proto = (m[1] || 'http').toLowerCase();
        host = m[2] || '';
        port = m[3] || '';
        path = m[4] || '';
      }
    }
  } else {
    const m = urlStr.match(/^([^:/]+)(?::(\d+))?(\/.*)?$/);
    if (m) {
      host = m[1] || '';
      port = m[2] || '';
      path = m[3] || '';
    } else {
      host = urlStr;
    }
  }

  if (path === '/') path = '';
  if (path.startsWith('/')) path = path.slice(1);

  if (elProto) elProto.value = proto === 'https' ? 'https' : 'http';
  if (elHost) elHost.value = host;
  if (elPort) elPort.value = port;
  if (elPath) elPath.value = path;
}

function getProxyTargetUrlFromFields() {
  const proto = document.getElementById('item-proxy-protocol')?.value || 'http';
  let host = (document.getElementById('item-proxy-host')?.value || '').trim();
  let port = (document.getElementById('item-proxy-target-port')?.value || '').trim();
  let path = (document.getElementById('item-proxy-path')?.value || '').trim();

  if (!host) return '';

  if (/^https?:\/\//i.test(host)) {
    try {
      const u = new URL(host);
      host = u.hostname;
      if (!port && u.port) port = u.port;
      if (!path && u.pathname && u.pathname !== '/') path = u.pathname.slice(1);
    } catch (_) {
      host = host.replace(/^https?:\/\//i, '');
    }
  }

  let url = `${proto}://${host}`;
  if (port) {
    url += `:${port}`;
  }
  if (path && path !== '/') {
    url += path.startsWith('/') ? path : '/' + path;
  }
  return url;
}

function getDesktopItemFormSnapshot() {
  return JSON.stringify({
    mode: document.getElementById('item-mode')?.value || '',
    name: document.getElementById('item-name')?.value || '',
    appName: document.getElementById('item-app-name')?.value || '',
    containerName: document.getElementById('item-container-name')?.value || '',
    localPort: document.getElementById('item-local-port')?.value || '',
    protocol: document.getElementById('item-protocol')?.value || 'http',
    path: document.getElementById('item-path')?.value || '',
    proxyProto: document.getElementById('item-proxy-protocol')?.value || 'http',
    proxyHost: document.getElementById('item-proxy-host')?.value || '',
    proxyTargetPort: document.getElementById('item-proxy-target-port')?.value || '',
    proxyPath: document.getElementById('item-proxy-path')?.value || '',
    targetUrl: getProxyTargetUrlFromFields(),
    proxyPort: document.getElementById('item-proxy-port')?.value || '',
    skipTls: !!document.getElementById('item-skip-tls')?.checked,
    shortcutUrl: document.getElementById('item-shortcut-url')?.value || '',
    uiType: document.getElementById('item-ui-type')?.value || 'url',
    allUsers: document.getElementById('item-all-users')?.value || 'false',
    noticeContent: document.getElementById('item-notice-content')?.value || '',
    fileTypes: document.getElementById('item-file-types')?.value || '',
    noDisplay: !!document.getElementById('item-no-display')?.checked,
    iconVal: document.getElementById('item-icon')?.value || ''
  });
}

function saveDesktopItemFormSnapshot() {
  state.desktopItemFormSnapshot = getDesktopItemFormSnapshot();
}

function isDesktopItemFormDirty() {
  const modal = document.getElementById('modal-desktop-item');
  if (!modal || !modal.classList.contains('active')) return false;

  const isIconPickerOpen = document.getElementById('modal-icon-picker-expanded')?.style.display !== 'none';
  if (isIconPickerOpen && isIconModified('modal')) {
    console.log('[DIRTY-CHECK] Icon modified in expanded picker');
    return true;
  }

  if (!state.desktopItemFormSnapshot) return false;
  let snap = {};
  let cur = {};
  try {
    snap = JSON.parse(state.desktopItemFormSnapshot || '{}');
    cur = JSON.parse(getDesktopItemFormSnapshot() || '{}');
  } catch (_) {
    return false;
  }

  // Check common fields against snapshot
  if ((cur.name || '').trim() !== (snap.name || '').trim()) {
    console.log('[DIRTY-CHECK] name modified:', snap.name, '->', cur.name);
    return true;
  }
  if ((cur.appName || '').trim() !== (snap.appName || '').trim()) {
    console.log('[DIRTY-CHECK] appName modified:', snap.appName, '->', cur.appName);
    return true;
  }
  if ((cur.containerName || '').trim() !== (snap.containerName || '').trim()) {
    console.log('[DIRTY-CHECK] containerName modified:', snap.containerName, '->', cur.containerName);
    return true;
  }
  if (String(cur.allUsers) !== String(snap.allUsers)) {
    console.log('[DIRTY-CHECK] allUsers modified:', snap.allUsers, '->', cur.allUsers);
    return true;
  }
  if ((cur.noticeContent || '').trim() !== (snap.noticeContent || '').trim()) {
    console.log('[DIRTY-CHECK] noticeContent modified:', snap.noticeContent, '->', cur.noticeContent);
    return true;
  }
  if (!!cur.noDisplay !== !!snap.noDisplay) {
    console.log('[DIRTY-CHECK] noDisplay modified:', snap.noDisplay, '->', cur.noDisplay);
    return true;
  }
  if ((cur.iconVal || '').trim() !== (snap.iconVal || '').trim()) {
    console.log('[DIRTY-CHECK] iconVal modified:', snap.iconVal, '->', cur.iconVal);
    return true;
  }

  // Mode check:
  if (cur.mode !== snap.mode) {
    // User switched mode tab. Check if user actually entered/modified content for the new mode!
    if (cur.mode === 'local') {
      const p = (cur.localPort || '').trim();
      if (p && p !== (snap.localPort || '').trim()) {
        console.log('[DIRTY-CHECK] localPort dirty in switched mode:', snap.localPort, '->', p);
        return true;
      }
    } else if (cur.mode === 'proxy') {
      const u = (cur.targetUrl || '').trim();
      const p = (cur.proxyPort || '').trim();
      if (u && u !== (snap.targetUrl || '').trim()) {
        console.log('[DIRTY-CHECK] targetUrl dirty in switched mode:', snap.targetUrl, '->', u);
        return true;
      }
      const isAutoPort = state.autoFilledProxyPort && p === String(state.autoFilledProxyPort) && !(snap.proxyPort || '').trim();
      if (!isAutoPort && p && p !== (snap.proxyPort || '').trim()) {
        console.log('[DIRTY-CHECK] proxyPort dirty in switched mode:', snap.proxyPort, '->', p);
        return true;
      }
    } else if (cur.mode === 'shortcut') {
      const s = (cur.shortcutUrl || '').trim();
      if (s && s !== (snap.shortcutUrl || '').trim()) {
        console.log('[DIRTY-CHECK] shortcutUrl dirty in switched mode:', snap.shortcutUrl, '->', s);
        return true;
      }
    }
    // If no meaningful content entered for new mode, switching mode tab was just navigation!
    return false;
  }

  // cur.mode === snap.mode: check mode-specific fields
  if (cur.mode === 'local') {
    if ((cur.localPort || '').trim() !== (snap.localPort || '').trim()) {
      console.log('[DIRTY-CHECK] localPort modified:', snap.localPort, '->', cur.localPort);
      return true;
    }
    if (cur.protocol !== snap.protocol) {
      console.log('[DIRTY-CHECK] protocol modified:', snap.protocol, '->', cur.protocol);
      return true;
    }
    if ((cur.path || '').trim() !== (snap.path || '').trim()) {
      console.log('[DIRTY-CHECK] path modified:', snap.path, '->', cur.path);
      return true;
    }
    if (cur.uiType !== snap.uiType) {
      console.log('[DIRTY-CHECK] uiType modified:', snap.uiType, '->', cur.uiType);
      return true;
    }
    if ((cur.fileTypes || '').trim() !== (snap.fileTypes || '').trim()) {
      console.log('[DIRTY-CHECK] fileTypes modified:', snap.fileTypes, '->', cur.fileTypes);
      return true;
    }
  } else if (cur.mode === 'proxy') {
    if ((cur.targetUrl || '').trim() !== (snap.targetUrl || '').trim()) {
      console.log('[DIRTY-CHECK] targetUrl modified:', snap.targetUrl, '->', cur.targetUrl);
      return true;
    }
    const isAutoPort = state.autoFilledProxyPort && (cur.proxyPort || '').trim() === String(state.autoFilledProxyPort) && !(snap.proxyPort || '').trim();
    if (!isAutoPort && (cur.proxyPort || '').trim() !== (snap.proxyPort || '').trim()) {
      console.log('[DIRTY-CHECK] proxyPort modified:', snap.proxyPort, '->', cur.proxyPort);
      return true;
    }
    if (!!cur.skipTls !== !!snap.skipTls) {
      console.log('[DIRTY-CHECK] skipTls modified:', snap.skipTls, '->', cur.skipTls);
      return true;
    }
    if (cur.uiType !== snap.uiType) {
      console.log('[DIRTY-CHECK] uiType modified:', snap.uiType, '->', cur.uiType);
      return true;
    }
    if ((cur.fileTypes || '').trim() !== (snap.fileTypes || '').trim()) {
      console.log('[DIRTY-CHECK] fileTypes modified:', snap.fileTypes, '->', cur.fileTypes);
      return true;
    }
  } else if (cur.mode === 'shortcut') {
    if ((cur.shortcutUrl || '').trim() !== (snap.shortcutUrl || '').trim()) {
      console.log('[DIRTY-CHECK] shortcutUrl modified:', snap.shortcutUrl, '->', cur.shortcutUrl);
      return true;
    }
  }

  return false;
}

function tryCloseDesktopItemModal() {
  if (isDesktopItemFormDirty()) {
    const isIconPickerOpen = document.getElementById('modal-icon-picker-expanded')?.style.display !== 'none';
    const msg = (isIconPickerOpen && isIconModified('modal'))
      ? '当前图标已修改但尚未保存，确定要放弃修改并退出吗？'
      : '当前内容已修改但尚未保存，确定要放弃修改并退出吗？';
    if (!confirm(msg)) {
      return;
    }
  }
  state.desktopItemFormSnapshot = null;
  state.initialModalIcon = null;
  collapseIconPicker('modal');
  closeModal('modal-desktop-item');
}

function initModals() {
  document.querySelectorAll('.modal-close').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const target = btn.dataset.close;
      if (target === 'modal-desktop-item') {
        e.preventDefault();
        tryCloseDesktopItemModal();
      } else if (target) {
        closeModal(target);
      }
    });
  });

  // Modal backdrop click outside dialog
  const modalDesktop = document.getElementById('modal-desktop-item');
  if (modalDesktop) {
    modalDesktop.addEventListener('click', (e) => {
      if (e.target === modalDesktop) {
        tryCloseDesktopItemModal();
      }
    });
  }

  // Global ESC key to close modal with dirty check
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const elDesktop = document.getElementById('modal-desktop-item');
      if (elDesktop && elDesktop.classList.contains('active')) {
        tryCloseDesktopItemModal();
        return;
      }
      const elSink = document.getElementById('modal-sink-settings');
      if (elSink && elSink.classList.contains('active')) {
        const btnCancelSink = document.getElementById('btn-cancel-sink-modal');
        if (btnCancelSink) {
          btnCancelSink.click();
        } else {
          closeModal('modal-sink-settings');
        }
        return;
      }
    }
  });

  // File types help toggle
  const btnFileTypesHelp = document.getElementById('btn-file-types-help');
  const helpFileTypes = document.getElementById('item-file-types-help');
  if (btnFileTypesHelp && helpFileTypes) {
    btnFileTypesHelp.addEventListener('click', () => {
      helpFileTypes.style.display = helpFileTypes.style.display === 'none' ? 'block' : 'none';
    });
  }

  // Smart paste on proxy host input to auto-split full URL
  const elProxyHostInput = document.getElementById('item-proxy-host');
  if (elProxyHostInput) {
    elProxyHostInput.addEventListener('paste', (e) => {
      const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
      if (/^https?:\/\//i.test(text.trim())) {
        e.preventDefault();
        setProxyTargetUrlFields(text.trim());
      }
    });
  }

  // Proxy port input listener to reset auto-filled flag when user manually changes port
  const elProxyPortInput = document.getElementById('item-proxy-port');
  if (elProxyPortInput) {
    elProxyPortInput.addEventListener('input', () => {
      if (state.autoFilledProxyPort && elProxyPortInput.value.trim() !== state.autoFilledProxyPort) {
        state.autoFilledProxyPort = null;
      }
    });
  }

  // Mode tabs in Desktop Item Modal
  document.querySelectorAll('.mode-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      setDesktopModalMode(btn.dataset.mode);
    });
  });

  // Open modal button
  const btnAdd = document.getElementById('btn-open-create-modal');
  if (btnAdd) {
    btnAdd.addEventListener('click', () => {
      resetDesktopForm();
      openModal('modal-desktop-item');
      saveDesktopItemFormSnapshot();
    });
  }

  const btnQuickAdd = document.getElementById('btn-quick-add-desktop');
  if (btnQuickAdd) {
    btnQuickAdd.addEventListener('click', () => {
      resetDesktopForm();
      openModal('modal-desktop-item');
      saveDesktopItemFormSnapshot();
    });
  }

  // Form submit
  const formItem = document.getElementById('form-desktop-item');
  if (formItem) {
    formItem.addEventListener('submit', handleSaveDesktopItem);
  }

  const itemNameInput = document.getElementById('item-name');
  if (itemNameInput) {
    itemNameInput.addEventListener('input', () => {
      const containerName = document.getElementById('item-container-name')?.value || '';
      const formEl = document.getElementById('form-desktop-item');
      const image = formEl && formEl.dataset.image ? formEl.dataset.image : '';
      updatePanelAppAlert(itemNameInput.value, containerName, image);
      triggerIconSuggestions();
    });
  }

  ['item-proxy-host', 'item-proxy-port', 'item-proxy-path', 'item-url', 'item-shortcut-url'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', () => triggerIconSuggestions());
  });

  // Save as new button in edit modal
  const btnSaveAsNew = document.getElementById('btn-save-as-new');
  if (btnSaveAsNew) {
    btnSaveAsNew.addEventListener('click', () => {
      // Clear ID so handleSaveDesktopItem treats it as a brand new item
      document.getElementById('item-id').value = '';
      if (formItem) {
        if (formItem.requestSubmit) {
          formItem.requestSubmit();
        } else {
          formItem.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        }
      }
    });
  }

  // Test target button
  const btnTest = document.getElementById('btn-test-target');
  if (btnTest) {
    btnTest.addEventListener('click', handleTestTarget);
  }

  // Recommend port button
  const btnRec = document.getElementById('btn-recommend-port');
  if (btnRec) {
    btnRec.addEventListener('click', handleRecommendPort);
  }

  // Dynamic package name synchronization with item name
  const elItemName = document.getElementById('item-name');
  if (elItemName) {
    elItemName.addEventListener('input', () => {
      if (!state.appNameDirty) {
        const val = elItemName.value.trim();
        const baseCandidate = (val || 'app').toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 14);
        const elAppName = document.getElementById('item-app-name');
        if (elAppName) {
          const shortId = state.appShortId || Math.floor(100000 + Math.random() * 900000).toString();
          state.appShortId = shortId;
          elAppName.value = ('fndocker.' + (baseCandidate || 'app') + '-' + shortId).slice(0, 32);
          checkAppNameDuplicate();
        }
      }
    });
  }

  const elAppName = document.getElementById('item-app-name');
  if (elAppName) {
    elAppName.addEventListener('input', () => {
      state.appNameDirty = true;
      checkAppNameDuplicate();
    });
  }

  // Settings listeners (dirty tracking and manual Save/Cancel)
  const elPortalName = document.getElementById('setting-portal-name');
  if (elPortalName) {
    elPortalName.addEventListener('input', checkSettingsDirty);
  }
  document.querySelectorAll('input[name="setting-portal-all-users"]').forEach(r => {
    r.addEventListener('change', checkSettingsDirty);
  });
  const elPwd = document.getElementById('setting-portal-password');
  const elPwdConfirm = document.getElementById('setting-portal-password-confirm');
  if (elPwd) {
    elPwd.addEventListener('input', checkSettingsDirty);
  }
  if (elPwdConfirm) {
    elPwdConfirm.addEventListener('input', checkSettingsDirty);
  }

  const btnCancelSettings = document.getElementById('btn-cancel-settings');
  if (btnCancelSettings) {
    btnCancelSettings.addEventListener('click', handleCancelSettings);
  }

  const btnSaveSettings = document.getElementById('btn-save-settings');
  if (btnSaveSettings) {
    btnSaveSettings.addEventListener('click', handleSaveSettingsManual);
  }

  // Icon 3-Tab Editor Initialization
  initIconEditor();
  initSettingIconEditor();

  // Auth form
  const formAuth = document.getElementById('form-auth');
  if (formAuth) {
    formAuth.addEventListener('submit', handleAuthLogin);
  }
}

function checkAppNameDuplicate() {
  const elAppName = document.getElementById('item-app-name');
  const tipEl = document.getElementById('item-app-name-duplicate-tip');
  if (!elAppName || !tipEl) return null;

  const currentId = (document.getElementById('item-id') ? document.getElementById('item-id').value.trim() : '');
  const val = elAppName.value.trim();
  if (!val) {
    tipEl.style.display = 'none';
    tipEl.textContent = '';
    elAppName.style.borderColor = '';
    return null;
  }

  const conflict = (state.desktopItems || []).find(item => item.id !== currentId && item.app_name === val);
  if (conflict) {
    tipEl.style.display = 'block';
    tipEl.textContent = `⚠️ 该应用包名已被桌面图标「${conflict.name}」占用，保存时将产生冲突，请修改！`;
    elAppName.style.borderColor = 'var(--danger, #ef4444)';
    return conflict;
  } else {
    tipEl.style.display = 'none';
    tipEl.textContent = '';
    elAppName.style.borderColor = '';
    return null;
  }
}

function setDesktopModalMode(mode) {
  state.activeMode = mode;
  document.getElementById('item-mode').value = mode;

  document.querySelectorAll('.mode-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });

  document.getElementById('fields-local').style.display = mode === 'local' ? 'block' : 'none';
  document.getElementById('fields-proxy').style.display = mode === 'proxy' ? 'block' : 'none';
  document.getElementById('fields-shortcut').style.display = mode === 'shortcut' ? 'block' : 'none';


  const groupUiType = document.getElementById('group-ui-type');
  if (groupUiType) {
    groupUiType.style.display = mode === 'shortcut' ? 'none' : 'block';
  }
  const groupFileTypes = document.getElementById('form-group-file-types');
  if (groupFileTypes) {
    groupFileTypes.style.display = mode === 'shortcut' ? 'none' : 'block';
  }

  if (mode === 'proxy') {
    autoFillRecommendedProxyPort();
  }
}

async function autoFillRecommendedProxyPort() {
  const elProxyPort = document.getElementById('item-proxy-port');
  if (!elProxyPort || elProxyPort.value.trim()) return;
  try {
    const res = await fetch(apiUrl('/api/ports/available?start=18000'));
    if (res.ok) {
      const data = await res.json();
      const port = data.recommended_port || data.port;
      if (port && !elProxyPort.value.trim()) {
        elProxyPort.value = port;
        state.autoFilledProxyPort = String(port);
      }
    }
  } catch (err) {
    console.error('Auto recommend port error:', err);
  }
}

// --- Network Icon Suggestions & Auto Recommendation ---
let iconSuggestDebounceTimer = null;
let currentIconSuggestAbort = null;

function triggerIconSuggestions(delay = 350) {
  if (iconSuggestDebounceTimer) clearTimeout(iconSuggestDebounceTimer);
  iconSuggestDebounceTimer = setTimeout(() => {
    fetchAndRenderIconSuggestions();
  }, delay);
}

function getDesktopModalTargetUrl() {
  const mode = document.getElementById('item-mode')?.value || state.activeMode || 'local';
  if (mode === 'local') {
    const proto = document.getElementById('item-protocol')?.value || 'http';
    const port = document.getElementById('item-local-port')?.value?.trim() || '';
    const path = document.getElementById('item-path')?.value?.trim() || '';
    if (!port) return '';
    let cleanPath = path;
    if (cleanPath && !cleanPath.startsWith('/')) cleanPath = '/' + cleanPath;
    return `${proto}://127.0.0.1:${port}${cleanPath}`;
  } else if (mode === 'proxy') {
    const proto = document.getElementById('item-proxy-protocol')?.value || 'http';
    const host = document.getElementById('item-proxy-host')?.value?.trim() || '';
    const port = document.getElementById('item-proxy-target-port')?.value?.trim() || '';
    const path = document.getElementById('item-proxy-path')?.value?.trim() || '';
    if (!host) return '';
    let cleanPath = path;
    if (cleanPath && !cleanPath.startsWith('/')) cleanPath = '/' + cleanPath;
    return `${proto}://${host}${port ? ':' + port : ''}${cleanPath}`;
  } else if (mode === 'shortcut') {
    let url = document.getElementById('item-shortcut-url')?.value?.trim() || '';
    if (url && !url.startsWith('http://') && !url.startsWith('https://')) {
      url = 'https://' + url;
    }
    return url;
  }
  return '';
}

async function fetchAndRenderIconSuggestions(customKeyword = '') {
  const nameInput = document.getElementById('item-name');
  const name = (customKeyword || (nameInput ? nameInput.value : '')).trim();
  const url = getDesktopModalTargetUrl();
  const formEl = document.getElementById('form-desktop-item');
  const image = (formEl && formEl.dataset.image) ? formEl.dataset.image : (state.currentItem?.image || '');

  const box = document.getElementById('modal-icon-suggestions-box');
  const statusEl = document.getElementById('modal-icon-suggestions-status');
  const listEl = document.getElementById('modal-icon-suggestions-list');
  const gridEl = document.getElementById('modal-icon-recommend-grid');

  if (!name && !url && !image) {
    if (box) box.style.display = 'none';
    if (gridEl) gridEl.innerHTML = '<div class="icon-recommend-empty">输入服务名称或上方搜索即可匹配网络图标</div>';
    return;
  }

  if (box) box.style.display = 'block';
  if (statusEl) statusEl.textContent = '正在检索匹配图标...';
  if (listEl) listEl.innerHTML = '<span style="font-size: 11px; color: var(--text-muted); padding: 4px;">正在通过网络检索推荐图标...</span>';
  if (gridEl) gridEl.innerHTML = '<div class="icon-recommend-empty">正在检索网络图标...</div>';

  if (currentIconSuggestAbort) {
    currentIconSuggestAbort.abort();
  }
  currentIconSuggestAbort = new AbortController();

  try {
    const params = new URLSearchParams();
    if (name) params.set('name', name);
    if (image) params.set('image', image);
    if (url) params.set('url', url);

    const res = await fetch(apiUrl('/api/icons/suggest?' + params.toString()), {
      signal: currentIconSuggestAbort.signal
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const suggestions = data.suggestions || [];

    if (suggestions.length === 0) {
      if (statusEl) statusEl.textContent = '未检索到匹配的官方图标';
      if (listEl) listEl.innerHTML = '<span style="font-size: 11px; color: var(--text-muted); padding: 4px;">未找到匹配的官方图标，可点击“编辑”自定义文字或上传本地图标</span>';
      if (gridEl) gridEl.innerHTML = '<div class="icon-recommend-empty">未找到匹配的官方图标，可尝试输入英文原名搜索</div>';
      return;
    }

    if (statusEl) statusEl.textContent = `找到 ${suggestions.length} 个候选图标，点击即可选用`;
    if (listEl) listEl.innerHTML = '';
    if (gridEl) gridEl.innerHTML = '';

    const currentIconVal = document.getElementById('item-icon')?.value || '';

    suggestions.forEach((sug, idx) => {
      const card = createSuggestionCard(sug, currentIconVal, (selectedSug) => {
        applySuggestedIcon(selectedSug);
      });
      listEl.appendChild(card);

      if (gridEl) {
        const gridCard = createSuggestionCard(sug, currentIconVal, (selectedSug) => {
          applySuggestedIcon(selectedSug);
        });
        gridEl.appendChild(gridCard);
      }

      // Auto-select first match only when it's high-confidence (site favicon or exact official match)
      const isHighConfidence = sug.source === 'favicon' || (sug.source === 'homarr' && sug.exact === true);
      if (idx === 0 && isHighConfidence && (!currentIconVal || currentIconVal === 'default_item_icon.png' || currentIconVal === 'icon.png')) {
        applySuggestedIcon(sug, true);
      }
    });

  } catch (err) {
    if (err.name === 'AbortError') return;
    console.error('Fetch icon suggestions failed:', err);
    if (statusEl) statusEl.textContent = '检索网络图标失败';
  }
}

function createSuggestionCard(sug, currentIconVal, onSelect) {
  const card = document.createElement('div');
  card.className = 'icon-sug-card';
  if (currentIconVal === sug.url) {
    card.classList.add('selected');
  }
  card.title = `${sug.title} (${sug.badge})`;

  const badge = document.createElement('span');
  badge.className = 'icon-sug-badge';
  badge.textContent = sug.badge;

  const img = document.createElement('img');
  img.src = sug.url;
  img.alt = sug.title;
  img.loading = 'lazy';
  img.onerror = () => {
    card.remove();
  };

  const title = document.createElement('span');
  title.className = 'icon-sug-title';
  title.textContent = sug.title;

  card.appendChild(badge);
  card.appendChild(img);
  card.appendChild(title);

  card.addEventListener('click', () => {
    onSelect(sug);
  });

  return card;
}

function applySuggestedIcon(sug, isAuto = false) {
  const elIcon = document.getElementById('item-icon');
  if (elIcon) elIcon.value = sug.url;

  const previewImg = document.getElementById('icon-preview-img');
  if (previewImg) {
    previewImg.src = sug.url;
    previewImg.onerror = () => {
      previewImg.src = apiUrl('/default_item_icon.png');
    };
  }

  // Update selected class across both lists
  document.querySelectorAll('.icon-sug-card').forEach(c => {
    const titleEl = c.querySelector('.icon-sug-title');
    c.classList.toggle('selected', titleEl && titleEl.textContent === sug.title);
  });

  const statusEl = document.getElementById('modal-icon-suggestions-status');
  if (statusEl && !isAuto) {
    statusEl.textContent = `已选用: ${sug.title}`;
  }

  const urlInput = document.getElementById('icon-url-input');
  if (urlInput && sug.url.startsWith('http')) {
    urlInput.value = sug.url;
  }

  // When user explicitly picks a suggested icon while on the text tab without text, switch active tab to 'recommend'
  if (!isAuto && state.activeIconTab === 'text') {
    const textVal = (document.getElementById('icon-text-input')?.value || '').trim();
    if (!textVal) {
      state.activeIconTab = 'recommend';
      document.querySelectorAll('#modal-icon-tabs .icon-tab').forEach(b => {
        b.classList.toggle('active', b.dataset.iconTab === 'recommend');
      });
      document.querySelectorAll('#modal-desktop-item .icon-tab-pane').forEach(p => {
        p.classList.toggle('active', p.id === 'icon-pane-recommend');
      });
    }
  }
}

// Convert non-PNG/JPEG data URIs (such as SVG, WebP, or ICO) to a 256x256 PNG data URI via canvas
// so the Go backend and fnOS app packaging can always decode and resize it reliably.
async function rasterizeDataUriToPngIfNeeded(dataUrl) {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return dataUrl;
  if (dataUrl.startsWith('data:image/png;') || dataUrl.startsWith('data:image/jpeg;')) {
    return dataUrl;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, size, size);
        const w = img.naturalWidth || img.width || size;
        const h = img.naturalHeight || img.height || size;
        const scale = Math.min(size / w, size / h);
        const dw = w * scale;
        const dh = h * scale;
        ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
        resolve(canvas.toDataURL('image/png'));
      } catch (_) {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

// --- Icon 4-Tab Editor ---
function setIconModalTab(tabName) {
  state.activeIconTab = tabName;
  document.querySelectorAll('#modal-icon-tabs .icon-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.iconTab === tabName);
  });
  document.querySelectorAll('#modal-desktop-item .icon-tab-pane').forEach(p => {
    p.classList.toggle('active', p.id === `icon-pane-${tabName}`);
  });

  if (tabName === 'lib' || tabName === 'upload') {
    renderIconLibraryGrid('modal');
  } else if (tabName === 'recommend') {
    const kw = document.getElementById('icon-recommend-search-input')?.value?.trim();
    fetchAndRenderIconSuggestions(kw);
  }
}

function renderTextIconCanvas() {
  const textInput = document.getElementById('icon-text-input');
  const text = (textInput ? textInput.value : '').trim();
  const textColor = document.getElementById('icon-text-color')?.value || '#ffffff';
  const bgColor = document.getElementById('icon-bg-color')?.value || '#1e293b';
  const previewImg = document.getElementById('icon-preview-img');

  if (!text) {
    if (previewImg) previewImg.src = apiUrl('/default_item_icon.png');
    state.currentTextIconDataUrl = null;
    return;
  }

  let canvas = document.getElementById('icon-text-canvas');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'icon-text-canvas';
    canvas.width = 256;
    canvas.height = 256;
    canvas.style.display = 'none';
    document.body.appendChild(canvas);
  }

  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);

  // Background squircle
  ctx.fillStyle = bgColor;
  const r = 50;
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(0, 0, 256, 256, r);
  } else {
    ctx.moveTo(r, 0);
    ctx.lineTo(256 - r, 0);
    ctx.quadraticCurveTo(256, 0, 256, r);
    ctx.lineTo(256, 256 - r);
    ctx.quadraticCurveTo(256, 256, 256 - r, 256);
    ctx.lineTo(r, 256);
    ctx.quadraticCurveTo(0, 256, 0, 256 - r);
    ctx.lineTo(0, r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.closePath();
  }
  ctx.fill();

  // Multi-line adaptive font sizing
  const rawLines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  const lines = rawLines.length > 0 ? rawLines : [text];

  const maxW = 200; // Padded inner width
  const maxH = 200; // Padded inner height

  let fontSize = 140;
  const fontFam = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

  while (fontSize > 16) {
    ctx.font = `bold ${fontSize}px ${fontFam}`;
    const lineHeight = fontSize * 1.16;
    const totalH = (lines.length - 1) * lineHeight + fontSize;
    if (totalH <= maxH) {
      let allFit = true;
      for (const line of lines) {
        if (ctx.measureText(line).width > maxW) {
          allFit = false;
          break;
        }
      }
      if (allFit) break;
    }
    fontSize -= 2;
  }

  ctx.font = `bold ${fontSize}px ${fontFam}`;
  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const lineHeight = fontSize * 1.16;
  const totalH = (lines.length - 1) * lineHeight;
  const startY = 128 - totalH / 2;

  lines.forEach((line, idx) => {
    ctx.fillText(line, 128, startY + idx * lineHeight);
  });

  const dataUrl = canvas.toDataURL('image/png');
  state.currentTextIconDataUrl = dataUrl;
  if (previewImg) previewImg.src = dataUrl;
}

async function uploadTextIconBlob() {
  const canvas = document.getElementById('icon-text-canvas');
  if (!canvas) return null;
  return new Promise((resolve) => {
    canvas.toBlob(async (blob) => {
      if (!blob) return resolve(null);
      try {
        const formData = new FormData();
        formData.append('icon', blob, `text-icon-${Date.now()}.png`);
        const res = await fetch(apiUrl('/api/icons/upload'), {
          method: 'POST',
          body: formData,
        });
        const data = await res.json();
        if (res.ok && data.url) {
          resolve(data.url);
        } else {
          resolve(null);
        }
      } catch (err) {
        console.error('Upload text icon error:', err);
        resolve(null);
      }
    }, 'image/png');
  });
}

// --- Color Math & Spectrum Picker Helpers ---
function hexToRgb(hex) {
  const norm = normalizeHexColor(hex);
  if (!norm) return [255, 255, 255];
  const num = parseInt(norm.slice(1), 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r, g, b) {
  const toHex = (c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0');
  return '#' + toHex(r) + toHex(g) + toHex(b);
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  const s = max === 0 ? 0 : d / max;
  const v = max;

  if (max !== min) {
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h *= 60;
  }
  return [h, s, v];
}

function hsvToRgb(h, s, v) {
  h = (h % 360 + 360) % 360;
  let r, g, b;
  const i = Math.floor(h / 60);
  const f = (h / 60) - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);

  switch (i) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    default: r = v; g = p; b = q; break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function drawColorSpectrum(canvas, hue) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;

  const horizGrad = ctx.createLinearGradient(0, 0, w, 0);
  horizGrad.addColorStop(0, '#ffffff');
  horizGrad.addColorStop(1, `hsl(${hue}, 100%, 50%)`);
  ctx.fillStyle = horizGrad;
  ctx.fillRect(0, 0, w, h);

  const vertGrad = ctx.createLinearGradient(0, 0, 0, h);
  vertGrad.addColorStop(0, 'rgba(0,0,0,0)');
  vertGrad.addColorStop(1, '#000000');
  ctx.fillStyle = vertGrad;
  ctx.fillRect(0, 0, w, h);
}

const spectrumPickers = {
  text: { hue: 0, s: 0, v: 1, isDragging: false },
  bg: { hue: 215, s: 0.44, v: 0.23, isDragging: false },
  'setting-text': { hue: 0, s: 0, v: 1, isDragging: false },
  'setting-bg': { hue: 215, s: 0.44, v: 0.23, isDragging: false },
};

function setupSpectrumPicker(type) {
  const canvas = document.getElementById(`spectrum-canvas-${type}`);
  const cursor = document.getElementById(`spectrum-cursor-${type}`);
  const hueSlider = document.getElementById(`hue-slider-${type}`);
  const wrap = document.getElementById(`spectrum-wrap-${type}`);
  if (!canvas || !cursor || !hueSlider || !wrap) return;

  const spState = spectrumPickers[type];

  function redraw() {
    drawColorSpectrum(canvas, spState.hue);
    cursor.style.left = (spState.s * 100) + '%';
    cursor.style.top = ((1 - spState.v) * 100) + '%';
  }

  function pickFromCoords(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
    spState.s = x / rect.width;
    spState.v = 1 - (y / rect.height);
    cursor.style.left = x + 'px';
    cursor.style.top = y + 'px';

    const rgb = hsvToRgb(spState.hue, spState.s, spState.v);
    const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
    if (type === 'text') {
      updateTextColorUI(hex, false);
      renderTextIconCanvas();
    } else if (type === 'bg') {
      updateBgColorUI(hex, false);
      renderTextIconCanvas();
    } else if (type === 'setting-text') {
      updateSettingTextColorUI(hex, false);
      renderSettingTextIconCanvas();
      checkSettingsDirty();
    } else if (type === 'setting-bg') {
      updateSettingBgColorUI(hex, false);
      renderSettingTextIconCanvas();
      checkSettingsDirty();
    }
  }

  wrap.addEventListener('mousedown', (e) => {
    spState.isDragging = true;
    pickFromCoords(e.clientX, e.clientY);
  });

  document.addEventListener('mousemove', (e) => {
    if (spState.isDragging) {
      pickFromCoords(e.clientX, e.clientY);
    }
  });

  document.addEventListener('mouseup', () => {
    spState.isDragging = false;
  });

  wrap.addEventListener('touchstart', (e) => {
    if (e.touches && e.touches[0]) {
      spState.isDragging = true;
      pickFromCoords(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (spState.isDragging && e.touches && e.touches[0]) {
      pickFromCoords(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: true });

  document.addEventListener('touchend', () => {
    spState.isDragging = false;
  });

  hueSlider.addEventListener('input', () => {
    spState.hue = parseFloat(hueSlider.value);
    drawColorSpectrum(canvas, spState.hue);
    const rgb = hsvToRgb(spState.hue, spState.s, spState.v);
    const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
    if (type === 'text') {
      updateTextColorUI(hex, false);
      renderTextIconCanvas();
    } else if (type === 'bg') {
      updateBgColorUI(hex, false);
      renderTextIconCanvas();
    } else if (type === 'setting-text') {
      updateSettingTextColorUI(hex, false);
      renderSettingTextIconCanvas();
      checkSettingsDirty();
    } else if (type === 'setting-bg') {
      updateSettingBgColorUI(hex, false);
      renderSettingTextIconCanvas();
      checkSettingsDirty();
    }
  });

  redraw();
}

function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(100, s)) / 100;
  l = Math.max(0, Math.min(100, l)) / 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function getRelativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function getContrastRatio(hex1, hex2) {
  const l1 = getRelativeLuminance(hex1);
  const l2 = getRelativeLuminance(hex2);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

// Generate a random, aesthetically harmonious and WCAG-readable (text, bg) color pair
function generateHarmoniousColorPair(prevBgHex = '') {
  let prevHue = -1;
  if (prevBgHex && /^#[0-9a-fA-F]{6}$/.test(prevBgHex)) {
    const [r, g, b] = hexToRgb(prevBgHex);
    const [h] = rgbToHsv(r, g, b);
    prevHue = h;
  }

  // Pick a fresh hue at least 35 degrees away from the previous background hue
  let h = Math.floor(Math.random() * 360);
  if (prevHue >= 0) {
    for (let i = 0; i < 10; i++) {
      const diff = Math.min(Math.abs(h - prevHue), 360 - Math.abs(h - prevHue));
      if (diff >= 35) break;
      h = Math.floor(Math.random() * 360);
    }
  }

  const randRange = (min, max) => min + Math.random() * (max - min);
  const roll = Math.random();
  let bgColor = '#1e293b';
  let textColor = '#ffffff';

  if (roll < 0.48) {
    // Scheme 1: Deep Jewel / Dark Rich Tone + Crisp Tinted Light Text
    const bgS = randRange(44, 78);
    const bgL = randRange(18, 32);
    bgColor = hslToHex(h, bgS, bgL);
    const textH = h + randRange(-18, 18);
    const textS = randRange(18, 55);
    const textL = randRange(93, 98);
    textColor = hslToHex(textH, textS, textL);
  } else if (roll < 0.80) {
    // Scheme 2: Vibrant Brand Mid-tone + Pure Crisp White
    const bgS = randRange(65, 86);
    // Keep yellow-green hues slightly deeper so white text remains crisp
    const maxL = (h >= 45 && h <= 165) ? 40 : 47;
    const bgL = randRange(34, maxL);
    bgColor = hslToHex(h, bgS, bgL);
    textColor = '#ffffff';
  } else {
    // Scheme 3: Soft Pastel Card + Deep Analogous Ink
    const bgS = randRange(58, 84);
    const bgL = randRange(86, 92);
    bgColor = hslToHex(h, bgS, bgL);
    const textH = h + randRange(-15, 15);
    const textS = randRange(65, 88);
    const textL = randRange(20, 29);
    textColor = hslToHex(textH, textS, textL);
  }

  // Enforce WCAG AA readability (>= 4.8:1)
  if (getContrastRatio(textColor, bgColor) < 4.8) {
    const whiteContrast = getContrastRatio('#ffffff', bgColor);
    const darkContrast = getContrastRatio('#0f172a', bgColor);
    textColor = whiteContrast >= darkContrast ? '#ffffff' : '#0f172a';
  }

  return { textColor, bgColor };
}

function randomizeModalTextIconColors(renderIfTextPresent = true) {
  const prevBg = document.getElementById('icon-bg-color')?.value || '';
  const { textColor, bgColor } = generateHarmoniousColorPair(prevBg);
  updateTextColorUI(textColor);
  updateBgColorUI(bgColor);
  if (renderIfTextPresent) {
    const textVal = (document.getElementById('icon-text-input')?.value || '').trim();
    if (textVal) {
      renderTextIconCanvas();
    }
  }
}

function randomizeSettingTextIconColors() {
  const prevBg = document.getElementById('setting-icon-bg-color')?.value || '';
  const { textColor, bgColor } = generateHarmoniousColorPair(prevBg);
  updateSettingTextColorUI(textColor);
  updateSettingBgColorUI(bgColor);
  const textVal = (document.getElementById('setting-icon-text-input')?.value || '').trim();
  if (textVal && typeof renderSettingTextIconCanvas === 'function') {
    renderSettingTextIconCanvas();
  }
  if (typeof checkSettingsDirty === 'function') {
    checkSettingsDirty();
  }
}

function updateTextColorUI(val, updateSpectrum = true) {
  if (!val) return;
  const hex = normalizeHexColor(val) || val;
  const picker = document.getElementById('icon-text-color');
  const input = document.getElementById('icon-text-color-hex');
  const preview = document.getElementById('preview-text-color-block');
  const display = document.getElementById('display-text-color-hex');
  if (picker) picker.value = hex;
  if (input) input.value = hex;
  if (preview) preview.style.backgroundColor = hex;
  if (display) display.textContent = hex;
  document.querySelectorAll('#text-color-swatches .color-swatch').forEach(s => {
    s.classList.toggle('active', s.dataset.color.toLowerCase() === hex.toLowerCase());
  });

  if (updateSpectrum) {
    const [r, g, b] = hexToRgb(hex);
    const [h, s, v] = rgbToHsv(r, g, b);
    const sp = spectrumPickers.text;
    sp.hue = h; sp.s = s; sp.v = v;
    const hueSlider = document.getElementById('hue-slider-text');
    if (hueSlider) hueSlider.value = Math.round(h);
    const canvas = document.getElementById('spectrum-canvas-text');
    const cursor = document.getElementById('spectrum-cursor-text');
    if (canvas) drawColorSpectrum(canvas, h);
    if (cursor) {
      cursor.style.left = (s * 100) + '%';
      cursor.style.top = ((1 - v) * 100) + '%';
    }
  }
}

function updateBgColorUI(val, updateSpectrum = true) {
  if (!val) return;
  const hex = normalizeHexColor(val) || val;
  const picker = document.getElementById('icon-bg-color');
  const input = document.getElementById('icon-bg-color-hex');
  const preview = document.getElementById('preview-bg-color-block');
  const display = document.getElementById('display-bg-color-hex');
  if (picker) picker.value = hex;
  if (input) input.value = hex;
  if (preview) preview.style.backgroundColor = hex;
  if (display) display.textContent = hex;
  document.querySelectorAll('#bg-color-swatches .color-swatch').forEach(s => {
    s.classList.toggle('active', s.dataset.color.toLowerCase() === hex.toLowerCase());
  });

  if (updateSpectrum) {
    const [r, g, b] = hexToRgb(hex);
    const [h, s, v] = rgbToHsv(r, g, b);
    const sp = spectrumPickers.bg;
    sp.hue = h; sp.s = s; sp.v = v;
    const hueSlider = document.getElementById('hue-slider-bg');
    if (hueSlider) hueSlider.value = Math.round(h);
    const canvas = document.getElementById('spectrum-canvas-bg');
    const cursor = document.getElementById('spectrum-cursor-bg');
    if (canvas) drawColorSpectrum(canvas, h);
    if (cursor) {
      cursor.style.left = (s * 100) + '%';
      cursor.style.top = ((1 - v) * 100) + '%';
    }
  }
}

function closeColorPopovers() {
  const popText = document.getElementById('popover-text-color');
  const popBg = document.getElementById('popover-bg-color');
  if (popText) popText.style.display = 'none';
  if (popBg) popBg.style.display = 'none';
}

// --- Unified Icon Picker Core Helpers ---

async function fetchIconLibrary(force = false) {
  if (state.iconLibraryLoaded && !force && state.iconLibrary.length > 0) {
    return state.iconLibrary;
  }
  try {
    const res = await fetch(apiUrl('/api/icons'));
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        state.iconLibrary = data;
        state.iconLibraryLoaded = true;
      }
    }
  } catch (err) {
    console.error('Failed to fetch icon library:', err);
  }
  return state.iconLibrary;
}

async function renderIconLibraryGrid(scope) {
  const gridId = scope === 'setting' ? 'setting-icon-library-grid' : 'modal-icon-library-grid';
  const grid = document.getElementById(gridId);
  if (!grid) return;

  await fetchIconLibrary();

  // Keep only the first child (the upload card)
  const uploadCard = grid.querySelector('.icon-lib-upload-card');
  grid.querySelectorAll('.icon-lib-card:not(.icon-lib-upload-card)').forEach(el => el.remove());

  const curVal = (scope === 'setting'
    ? (document.getElementById('setting-portal-icon')?.value || '')
    : (document.getElementById('item-icon')?.value || '')
  ).trim();

  // 1. Prepend built-in app icons (default container icon and product icon)
  const builtInIcons = [
    { name: '默认图标', url: 'default_item_icon.png', title: '系统默认图标', in_use: true, isBuiltIn: true },
    { name: '产品图标', url: 'icon.png', title: '把 Docker 放到桌面 产品图标', in_use: true, isBuiltIn: true },
  ];

  const allIcons = [...builtInIcons, ...state.iconLibrary];

  allIcons.forEach(icon => {
    const card = document.createElement('div');
    card.className = 'icon-lib-card';
    card.dataset.url = icon.url;
    card.title = icon.title || icon.name;

    let isSelected = false;
    if (icon.url === 'default_item_icon.png') {
      if (scope === 'modal') {
        isSelected = !curVal || curVal === 'default_item_icon.png' || curVal === '/default_item_icon.png';
      } else {
        isSelected = curVal === 'default_item_icon.png' || curVal === '/default_item_icon.png';
      }
    } else if (icon.url === 'icon.png') {
      if (scope === 'setting') {
        isSelected = !curVal || curVal === 'icon.png' || curVal === '/icon.png';
      } else {
        isSelected = curVal === 'icon.png' || curVal === '/icon.png';
      }
    } else if (curVal) {
      isSelected = curVal === icon.url || curVal === icon.name || curVal === `/icons/${icon.name}` || icon.url === `/icons/${curVal}` ||
        (icon.title && (curVal === icon.title || curVal === `/icons/${icon.title}`));
    }

    if (isSelected) {
      card.classList.add('selected');
    }

    const img = document.createElement('img');
    img.src = getIconUrl(icon.url);
    img.alt = icon.title || icon.name;
    img.loading = 'lazy';
    card.appendChild(img);

    const isBuiltIn = !!icon.isBuiltIn || icon.url === 'default_item_icon.png' || icon.url === 'icon.png';
    const isInUse = isBuiltIn || !!icon.in_use;

    if (isInUse) {
      const badge = document.createElement('span');
      badge.className = 'icon-card-badge badge-in-use';
      badge.textContent = '使用中';
      card.appendChild(badge);
    } else {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-card-badge btn-delete-icon';
      delBtn.textContent = '删除';
      delBtn.title = '删除此图标';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        e.preventDefault();
        const displayName = icon.title || icon.name;
        if (!confirm(`确定要删除图标 "${displayName}" 吗？`)) return;

        // Extract real filename: prefer URL basename, then name
        let targetFilename = '';
        if (icon.url) {
          targetFilename = icon.url.replace(/^\/?icons\//, '').split('?')[0].split('#')[0];
        }
        if (!targetFilename) {
          targetFilename = icon.name;
        }

        try {
          const res = await fetch(apiUrl('/api/icons/' + encodeURIComponent(targetFilename)), {
            method: 'DELETE'
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            showToast('图标已删除', 'success');
            // If the deleted icon was selected, reset preview/inputs to default
            const targetUrl = icon.url;
            if (scope === 'modal') {
              const itemIconInput = document.getElementById('item-icon');
              if (itemIconInput && (itemIconInput.value === targetUrl || itemIconInput.value === targetFilename || itemIconInput.value === displayName)) {
                itemIconInput.value = 'default_item_icon.png';
                const previewImg = document.getElementById('icon-preview-img');
                if (previewImg) previewImg.src = apiUrl('/default_item_icon.png');
              }
            } else if (scope === 'setting') {
              const setInput = document.getElementById('setting-portal-icon');
              if (setInput && (setInput.value === targetUrl || setInput.value === targetFilename || setInput.value === displayName)) {
                setInput.value = 'icon.png';
                const previewImg = document.getElementById('setting-icon-preview-img');
                if (previewImg) previewImg.src = apiUrl('/icon.png');
              }
            }
            await fetchIconLibrary(true);
            await renderIconLibraryGrid('modal');
            await renderIconLibraryGrid('setting');
          } else {
            showToast(data.error || '删除图标失败', 'error');
          }
        } catch (err) {
          showToast('删除请求失败: ' + err.message, 'error');
        }
      });
      card.appendChild(delBtn);
    }

    card.addEventListener('click', () => {
      selectLibraryIcon(scope, icon.url, card);
    });

    grid.appendChild(card);
  });
}

function selectLibraryIcon(scope, url, cardEl) {
  const gridId = scope === 'setting' ? 'setting-icon-library-grid' : 'modal-icon-library-grid';
  const grid = document.getElementById(gridId);
  if (grid) {
    grid.querySelectorAll('.icon-lib-card').forEach(c => c.classList.remove('selected'));
  }
  if (cardEl) {
    cardEl.classList.add('selected');
  }

  let saveVal = url;
  if (url === '/default_item_icon.png' || url === 'default_item_icon.png') {
    saveVal = 'default_item_icon.png';
  } else if (url === '/icon.png' || url === 'icon.png') {
    saveVal = 'icon.png';
  }

  if (scope === 'setting') {
    const elIcon = document.getElementById('setting-portal-icon');
    if (elIcon) elIcon.value = saveVal;
    const imgEl = document.getElementById('setting-icon-preview-img');
    if (imgEl) imgEl.src = getIconUrl(saveVal);
    checkSettingsDirty();
  } else {
    const elIcon = document.getElementById('item-icon');
    if (elIcon) elIcon.value = saveVal;
    const imgEl = document.getElementById('icon-preview-img');
    if (imgEl) imgEl.src = getIconUrl(saveVal);
  }
}

async function handleUploadLibraryIcon(scope, fileInput) {
  const originalFile = fileInput.files[0];
  if (!originalFile) return;

  if (originalFile.size > 10 * 1024 * 1024) {
    showToast('上传图标文件不能超过 10MB', 'error');
    fileInput.value = '';
    return;
  }

  let file = originalFile;
  try {
    file = await compressIconFile(originalFile, 256);
  } catch (err) {
    showToast(err.message || '图标压缩失败', 'error');
    fileInput.value = '';
    return;
  }

  const formData = new FormData();
  formData.append('icon', file);

  try {
    const res = await fetch(apiUrl('/api/icons/upload'), {
      method: 'POST',
      body: formData,
    });
    const data = await res.json();
    if (res.ok && data.url) {
      if (scope === 'setting') {
        const elIcon = document.getElementById('setting-portal-icon');
        if (elIcon) elIcon.value = data.url;
        const imgEl = document.getElementById('setting-icon-preview-img');
        if (imgEl) imgEl.src = apiUrl(data.url);
        checkSettingsDirty();
      } else {
        const elIcon = document.getElementById('item-icon');
        if (elIcon) elIcon.value = data.url;
        const imgEl = document.getElementById('icon-preview-img');
        if (imgEl) imgEl.src = apiUrl(data.url);
      }

      await fetchIconLibrary(true);
      await renderIconLibraryGrid('modal');
      await renderIconLibraryGrid('setting');

      showToast(`图标「${file.name}」上传成功并已选择`, 'success');
    } else {
      showToast(data.error || '上传图标失败', 'error');
    }
  } catch (err) {
    showToast('上传图标网络异常: ' + err.message, 'error');
  } finally {
    fileInput.value = '';
  }
}

function expandIconPicker(scope) {
  const prefix = scope === 'setting' ? 'setting-' : 'modal-';
  const collapsed = document.getElementById(`${prefix}icon-picker-collapsed`);
  const expanded = document.getElementById(`${prefix}icon-picker-expanded`);
  if (collapsed) collapsed.style.display = 'none';
  if (expanded) expanded.style.display = 'block';

  renderIconLibraryGrid(scope);

  if (scope === 'setting') {
    if (spectrumPickers['setting-text']) drawColorSpectrum(document.getElementById('spectrum-canvas-setting-text'), spectrumPickers['setting-text'].hue);
    if (spectrumPickers['setting-bg']) drawColorSpectrum(document.getElementById('spectrum-canvas-setting-bg'), spectrumPickers['setting-bg'].hue);
  } else {
    if (spectrumPickers['text']) drawColorSpectrum(document.getElementById('spectrum-canvas-text'), spectrumPickers['text'].hue);
    if (spectrumPickers['bg']) drawColorSpectrum(document.getElementById('spectrum-canvas-bg'), spectrumPickers['bg'].hue);
  }
}

function collapseIconPicker(scope) {
  const prefix = scope === 'setting' ? 'setting-' : 'modal-';
  const collapsed = document.getElementById(`${prefix}icon-picker-collapsed`);
  const expanded = document.getElementById(`${prefix}icon-picker-expanded`);
  if (expanded) expanded.style.display = 'none';
  if (collapsed) collapsed.style.display = 'flex';
}

function handleCollapseClick(scope) {
  if (isIconModified(scope)) {
    if (!confirm('已修改图标，确定要放弃本次修改并收起吗？')) {
      return;
    }
    revertIcon(scope);
  }
  collapseIconPicker(scope);
}

function saveIconSnapshot(scope) {
  if (scope === 'setting') {
    const tab = state.activeSettingIconTab || 'lib';
    const text = (document.getElementById('setting-icon-text-input')?.value || '').trim();
    const textColor = (document.getElementById('setting-icon-text-color-hex')?.value || '#ffffff').trim().toLowerCase();
    const bgColor = (document.getElementById('setting-icon-bg-color-hex')?.value || '#1e293b').trim().toLowerCase();
    const url = (document.getElementById('setting-icon-url-input')?.value || '').trim();
    const iconVal = (document.getElementById('setting-portal-icon')?.value || '').trim();
    const previewImg = document.getElementById('setting-icon-preview-img');
    const previewSrc = previewImg ? previewImg.src : '';
    state.initialSettingIcon = { tab, text, textColor, bgColor, url, iconVal, previewSrc };
  } else {
    const tab = state.activeIconTab || 'text';
    const text = (document.getElementById('icon-text-input')?.value || '').trim();
    const textColor = (document.getElementById('icon-text-color-hex')?.value || '#ffffff').trim().toLowerCase();
    const bgColor = (document.getElementById('icon-bg-color-hex')?.value || '#1e293b').trim().toLowerCase();
    const url = (document.getElementById('icon-url-input')?.value || '').trim();
    const iconVal = (document.getElementById('item-icon')?.value || '').trim();
    const previewImg = document.getElementById('icon-preview-img');
    const previewSrc = previewImg ? previewImg.src : '';
    state.initialModalIcon = { tab, text, textColor, bgColor, url, iconVal, previewSrc };
  }
}

function isIconModified(scope) {
  const snap = scope === 'setting' ? state.initialSettingIcon : state.initialModalIcon;
  if (!snap) return false;

  const isSetting = scope === 'setting';
  const curTab = isSetting ? (state.activeSettingIconTab || 'lib') : (state.activeIconTab || 'text');

  if (curTab === 'text') {
    const textInputId = isSetting ? 'setting-icon-text-input' : 'icon-text-input';
    const textColorId = isSetting ? 'setting-icon-text-color-hex' : 'icon-text-color-hex';
    const bgColorId = isSetting ? 'setting-icon-bg-color-hex' : 'icon-bg-color-hex';
    const curText = (document.getElementById(textInputId)?.value || '').trim();
    const curTextColor = (document.getElementById(textColorId)?.value || '#ffffff').trim().toLowerCase();
    const curBgColor = (document.getElementById(bgColorId)?.value || '#1e293b').trim().toLowerCase();

    if (curText) {
      if (curText !== (snap.text || '') || curTextColor !== (snap.textColor || '#ffffff') || curBgColor !== (snap.bgColor || '#1e293b')) {
        return true;
      }
    } else {
      if (snap.tab === 'text' && snap.text) {
        return true;
      }
    }
    return false;
  }

  if (curTab === 'url') {
    const urlInputId = isSetting ? 'setting-icon-url-input' : 'icon-url-input';
    const curUrl = (document.getElementById(urlInputId)?.value || '').trim();
    if (curUrl) {
      if (curUrl !== (snap.url || '')) return true;
    } else {
      if (snap.tab === 'url' && snap.url) {
        return true;
      }
    }
    return false;
  }

  if (curTab === 'lib' || curTab === 'upload') {
    const iconInputId = isSetting ? 'setting-portal-icon' : 'item-icon';
    const curIcon = (document.getElementById(iconInputId)?.value || '').trim();
    if (curIcon !== (snap.iconVal || '')) return true;
    return false;
  }

  return false;
}

function revertIcon(scope) {
  const snap = scope === 'setting' ? state.initialSettingIcon : state.initialModalIcon;
  if (!snap) return;

  if (scope === 'setting') {
    const textInput = document.getElementById('setting-icon-text-input');
    if (textInput) textInput.value = snap.text;
    updateSettingTextColorUI(snap.textColor);
    updateSettingBgColorUI(snap.bgColor);
    const urlInput = document.getElementById('setting-icon-url-input');
    if (urlInput) urlInput.value = snap.url;
    const elIcon = document.getElementById('setting-portal-icon');
    if (elIcon) elIcon.value = snap.iconVal;
    setSettingIconTab(snap.tab);
    const previewImg = document.getElementById('setting-icon-preview-img');
    if (previewImg && snap.previewSrc) previewImg.src = snap.previewSrc;
    renderIconLibraryGrid('setting');
    checkSettingsDirty();
  } else {
    const textInput = document.getElementById('icon-text-input');
    if (textInput) textInput.value = snap.text;
    updateTextColorUI(snap.textColor);
    updateBgColorUI(snap.bgColor);
    const urlInput = document.getElementById('icon-url-input');
    if (urlInput) urlInput.value = snap.url;
    const elIcon = document.getElementById('item-icon');
    if (elIcon) elIcon.value = snap.iconVal;
    setIconModalTab(snap.tab);
    const previewImg = document.getElementById('icon-preview-img');
    if (previewImg && snap.previewSrc) previewImg.src = snap.previewSrc;
    renderIconLibraryGrid('modal');
  }
}

function initIconEditor() {
  document.querySelectorAll('#modal-icon-tabs .icon-tab').forEach(tab => {
    tab.addEventListener('click', () => setIconModalTab(tab.dataset.iconTab));
  });

  const btnToggle = document.getElementById('modal-btn-toggle-icon-edit');
  if (btnToggle) {
    btnToggle.addEventListener('click', () => expandIconPicker('modal'));
  }

  const btnCollapse = document.getElementById('modal-btn-collapse-icon');
  if (btnCollapse) {
    btnCollapse.addEventListener('click', () => handleCollapseClick('modal'));
  }

  const fileInput = document.getElementById('icon-file-input');
  if (fileInput) {
    fileInput.addEventListener('change', () => handleUploadLibraryIcon('modal', fileInput));
  }

  const btnRecSearch = document.getElementById('btn-icon-recommend-search');
  if (btnRecSearch) {
    btnRecSearch.addEventListener('click', () => {
      const kw = document.getElementById('icon-recommend-search-input')?.value?.trim();
      fetchAndRenderIconSuggestions(kw);
    });
  }

  const inputRecSearch = document.getElementById('icon-recommend-search-input');
  if (inputRecSearch) {
    inputRecSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        fetchAndRenderIconSuggestions(inputRecSearch.value.trim());
      }
    });
  }

  const textInput = document.getElementById('icon-text-input');
  if (textInput) {
    textInput.addEventListener('input', renderTextIconCanvas);
  }

  // Initialize 2D spectrum pickers for text and bg
  setupSpectrumPicker('text');
  setupSpectrumPicker('bg');

  // Popover toggle buttons
  const btnRefreshPalette = document.getElementById('btn-refresh-text-colors');
  if (btnRefreshPalette) {
    btnRefreshPalette.addEventListener('click', () => {
      randomizeModalTextIconColors(true);
    });
  }

  const btnTextTrigger = document.getElementById('btn-text-color-trigger');
  const popoverText = document.getElementById('popover-text-color');
  if (btnTextTrigger && popoverText) {
    btnTextTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const isVisible = popoverText.style.display === 'block';
      closeColorPopovers();
      if (!isVisible) {
        popoverText.style.display = 'block';
        const canvas = document.getElementById('spectrum-canvas-text');
        if (canvas) drawColorSpectrum(canvas, spectrumPickers.text.hue);
      }
    });
    popoverText.addEventListener('click', (e) => e.stopPropagation());
  }

  const btnBgTrigger = document.getElementById('btn-bg-color-trigger');
  const popoverBg = document.getElementById('popover-bg-color');
  if (btnBgTrigger && popoverBg) {
    btnBgTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const isVisible = popoverBg.style.display === 'block';
      closeColorPopovers();
      if (!isVisible) {
        popoverBg.style.display = 'block';
        const canvas = document.getElementById('spectrum-canvas-bg');
        if (canvas) drawColorSpectrum(canvas, spectrumPickers.bg.hue);
      }
    });
    popoverBg.addEventListener('click', (e) => e.stopPropagation());
  }

  document.addEventListener('click', () => {
    closeColorPopovers();
  });

  const textColorInput = document.getElementById('icon-text-color');
  const textColorHex = document.getElementById('icon-text-color-hex');
  if (textColorInput) {
    textColorInput.addEventListener('input', () => {
      updateTextColorUI(textColorInput.value);
      renderTextIconCanvas();
    });
  }
  if (textColorHex) {
    textColorHex.addEventListener('input', () => {
      const hex = normalizeHexColor(textColorHex.value);
      if (hex) {
        updateTextColorUI(hex);
        renderTextIconCanvas();
      }
    });
    textColorHex.addEventListener('blur', () => {
      const hex = normalizeHexColor(textColorHex.value);
      updateTextColorUI(hex || '#ffffff');
    });
  }

  const bgColorInput = document.getElementById('icon-bg-color');
  const bgColorHex = document.getElementById('icon-bg-color-hex');
  if (bgColorInput) {
    bgColorInput.addEventListener('input', () => {
      updateBgColorUI(bgColorInput.value);
      renderTextIconCanvas();
    });
  }
  if (bgColorHex) {
    bgColorHex.addEventListener('input', () => {
      const hex = normalizeHexColor(bgColorHex.value);
      if (hex) {
        updateBgColorUI(hex);
        renderTextIconCanvas();
      }
    });
    bgColorHex.addEventListener('blur', () => {
      const hex = normalizeHexColor(bgColorHex.value);
      updateBgColorUI(hex || '#1e293b');
    });
  }

  document.querySelectorAll('#text-color-swatches .color-swatch').forEach(swatch => {
    swatch.addEventListener('click', () => {
      updateTextColorUI(swatch.dataset.color);
      renderTextIconCanvas();
    });
  });

  document.querySelectorAll('#bg-color-swatches .color-swatch').forEach(swatch => {
    swatch.addEventListener('click', () => {
      updateBgColorUI(swatch.dataset.color);
      renderTextIconCanvas();
    });
  });

  const urlInput = document.getElementById('icon-url-input');
  if (urlInput) {
    urlInput.addEventListener('input', () => {
      const val = urlInput.value.trim();
      const previewImg = document.getElementById('icon-preview-img');
      if (!val) {
        if (previewImg) previewImg.src = apiUrl('/default_item_icon.png');
      } else {
        if (previewImg) {
          previewImg.src = val;
          previewImg.onerror = () => {
            previewImg.src = apiUrl('/default_item_icon.png');
          };
        }
      }
    });
  }
}

// --- Setting Icon 3-Tab Editor ---
function setSettingIconTab(tabName) {
  state.activeSettingIconTab = tabName;
  document.querySelectorAll('#setting-icon-tabs .icon-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.settingIconTab === tabName);
  });
  document.querySelectorAll('#pane-settings .icon-tab-pane').forEach(p => {
    p.classList.toggle('active', p.id === `setting-icon-pane-${tabName}`);
  });

  if (tabName === 'lib' || tabName === 'upload') {
    renderIconLibraryGrid('setting');
  }
}

function renderSettingTextIconCanvas() {
  const textInput = document.getElementById('setting-icon-text-input');
  const text = (textInput ? textInput.value : '').trim();
  const textColor = document.getElementById('setting-icon-text-color')?.value || '#ffffff';
  const bgColor = document.getElementById('setting-icon-bg-color')?.value || '#1e293b';
  const previewImg = document.getElementById('setting-icon-preview-img');

  if (!text) {
    if (previewImg) previewImg.src = apiUrl('/icon.png');
    state.currentSettingTextIconDataUrl = null;
    return;
  }

  let canvas = document.getElementById('setting-icon-text-canvas');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'setting-icon-text-canvas';
    canvas.width = 256;
    canvas.height = 256;
    canvas.style.display = 'none';
    document.body.appendChild(canvas);
  }

  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);

  // Background squircle
  ctx.fillStyle = bgColor;
  const r = 50;
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(0, 0, 256, 256, r);
  } else {
    ctx.moveTo(r, 0);
    ctx.lineTo(256 - r, 0);
    ctx.quadraticCurveTo(256, 0, 256, r);
    ctx.lineTo(256, 256 - r);
    ctx.quadraticCurveTo(256, 256, 256 - r, 256);
    ctx.lineTo(r, 256);
    ctx.quadraticCurveTo(0, 256, 0, 256 - r);
    ctx.lineTo(0, r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.closePath();
  }
  ctx.fill();

  // Multi-line adaptive font sizing
  const rawLines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  const lines = rawLines.length > 0 ? rawLines : [text];

  const maxW = 200;
  const maxH = 200;

  let fontSize = 140;
  const fontFam = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

  while (fontSize > 16) {
    ctx.font = `bold ${fontSize}px ${fontFam}`;
    const lineHeight = fontSize * 1.16;
    const totalH = (lines.length - 1) * lineHeight + fontSize;
    if (totalH <= maxH) {
      let allFit = true;
      for (const line of lines) {
        if (ctx.measureText(line).width > maxW) {
          allFit = false;
          break;
        }
      }
      if (allFit) break;
    }
    fontSize -= 2;
  }

  ctx.font = `bold ${fontSize}px ${fontFam}`;
  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const lineHeight = fontSize * 1.16;
  const totalH = (lines.length - 1) * lineHeight;
  const startY = 128 - totalH / 2;

  lines.forEach((line, idx) => {
    ctx.fillText(line, 128, startY + idx * lineHeight);
  });

  const dataUrl = canvas.toDataURL('image/png');
  state.currentSettingTextIconDataUrl = dataUrl;
  if (previewImg) previewImg.src = dataUrl;
}

async function uploadSettingTextIconBlob() {
  const canvas = document.getElementById('setting-icon-text-canvas');
  if (!canvas) return null;
  return new Promise((resolve) => {
    canvas.toBlob(async (blob) => {
      if (!blob) return resolve(null);
      try {
        const formData = new FormData();
        formData.append('icon', blob, `self-icon-${Date.now()}.png`);
        const res = await fetch(apiUrl('/api/icons/upload'), {
          method: 'POST',
          body: formData,
        });
        const data = await res.json();
        if (res.ok && data.url) {
          resolve(data.url);
        } else {
          resolve(null);
        }
      } catch (err) {
        console.error('Upload setting text icon error:', err);
        resolve(null);
      }
    }, 'image/png');
  });
}

function updateSettingTextColorUI(val, updateSpectrum = true) {
  if (!val) return;
  const hex = normalizeHexColor(val) || val;
  const picker = document.getElementById('setting-icon-text-color');
  const input = document.getElementById('setting-icon-text-color-hex');
  const preview = document.getElementById('setting-preview-text-color-block');
  const display = document.getElementById('setting-display-text-color-hex');
  if (picker) picker.value = hex;
  if (input) input.value = hex;
  if (preview) preview.style.backgroundColor = hex;
  if (display) display.textContent = hex;
  document.querySelectorAll('#setting-text-color-swatches .color-swatch').forEach(s => {
    s.classList.toggle('active', s.dataset.color.toLowerCase() === hex.toLowerCase());
  });

  if (updateSpectrum) {
    const [r, g, b] = hexToRgb(hex);
    const [h, s, v] = rgbToHsv(r, g, b);
    const sp = spectrumPickers['setting-text'];
    if (sp) {
      sp.hue = h; sp.s = s; sp.v = v;
      const hueSlider = document.getElementById('hue-slider-setting-text');
      if (hueSlider) hueSlider.value = Math.round(h);
      const canvas = document.getElementById('spectrum-canvas-setting-text');
      const cursor = document.getElementById('spectrum-cursor-setting-text');
      if (canvas) drawColorSpectrum(canvas, h);
      if (cursor) {
        cursor.style.left = (s * 100) + '%';
        cursor.style.top = ((1 - v) * 100) + '%';
      }
    }
  }
}

function updateSettingBgColorUI(val, updateSpectrum = true) {
  if (!val) return;
  const hex = normalizeHexColor(val) || val;
  const picker = document.getElementById('setting-icon-bg-color');
  const input = document.getElementById('setting-icon-bg-color-hex');
  const preview = document.getElementById('setting-preview-bg-color-block');
  const display = document.getElementById('setting-display-bg-color-hex');
  if (picker) picker.value = hex;
  if (input) input.value = hex;
  if (preview) preview.style.backgroundColor = hex;
  if (display) display.textContent = hex;
  document.querySelectorAll('#setting-bg-color-swatches .color-swatch').forEach(s => {
    s.classList.toggle('active', s.dataset.color.toLowerCase() === hex.toLowerCase());
  });

  if (updateSpectrum) {
    const [r, g, b] = hexToRgb(hex);
    const [h, s, v] = rgbToHsv(r, g, b);
    const sp = spectrumPickers['setting-bg'];
    if (sp) {
      sp.hue = h; sp.s = s; sp.v = v;
      const hueSlider = document.getElementById('hue-slider-setting-bg');
      if (hueSlider) hueSlider.value = Math.round(h);
      const canvas = document.getElementById('spectrum-canvas-setting-bg');
      const cursor = document.getElementById('spectrum-cursor-setting-bg');
      if (canvas) drawColorSpectrum(canvas, h);
      if (cursor) {
        cursor.style.left = (s * 100) + '%';
        cursor.style.top = ((1 - v) * 100) + '%';
      }
    }
  }
}

function closeSettingColorPopovers() {
  const popText = document.getElementById('setting-popover-text-color');
  const popBg = document.getElementById('setting-popover-bg-color');
  if (popText) popText.style.display = 'none';
  if (popBg) popBg.style.display = 'none';
}

function initSettingIconEditor() {
  document.querySelectorAll('#setting-icon-tabs .icon-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      setSettingIconTab(tab.dataset.settingIconTab);
      checkSettingsDirty();
    });
  });

  const btnToggle = document.getElementById('setting-btn-toggle-icon-edit');
  if (btnToggle) {
    btnToggle.addEventListener('click', () => expandIconPicker('setting'));
  }

  const btnCollapse = document.getElementById('setting-btn-collapse-icon');
  if (btnCollapse) {
    btnCollapse.addEventListener('click', () => handleCollapseClick('setting'));
  }

  const fileInput = document.getElementById('setting-icon-file-input');
  if (fileInput) {
    fileInput.addEventListener('change', () => handleUploadLibraryIcon('setting', fileInput));
  }

  const textInput = document.getElementById('setting-icon-text-input');
  if (textInput) {
    textInput.addEventListener('input', () => {
      renderSettingTextIconCanvas();
      checkSettingsDirty();
    });
  }

  // Live update portal name
  const nameInput = document.getElementById('setting-portal-name');
  if (nameInput) {
    nameInput.addEventListener('input', () => {
      checkSettingsDirty();
    });
  }

  // Initialize 2D spectrum pickers for setting-text and setting-bg
  setupSpectrumPicker('setting-text');
  setupSpectrumPicker('setting-bg');

  // Popover toggle buttons
  const btnRefreshSettingPalette = document.getElementById('btn-refresh-setting-text-colors');
  if (btnRefreshSettingPalette) {
    btnRefreshSettingPalette.addEventListener('click', () => {
      randomizeSettingTextIconColors();
    });
  }

  const btnTextTrigger = document.getElementById('setting-btn-text-color-trigger');
  const popoverText = document.getElementById('setting-popover-text-color');
  if (btnTextTrigger && popoverText) {
    btnTextTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const isVisible = popoverText.style.display === 'block';
      closeSettingColorPopovers();
      if (!isVisible) {
        popoverText.style.display = 'block';
        const canvas = document.getElementById('spectrum-canvas-setting-text');
        if (canvas && spectrumPickers['setting-text']) drawColorSpectrum(canvas, spectrumPickers['setting-text'].hue);
      }
    });
    popoverText.addEventListener('click', (e) => e.stopPropagation());
  }

  const btnBgTrigger = document.getElementById('setting-btn-bg-color-trigger');
  const popoverBg = document.getElementById('setting-popover-bg-color');
  if (btnBgTrigger && popoverBg) {
    btnBgTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const isVisible = popoverBg.style.display === 'block';
      closeSettingColorPopovers();
      if (!isVisible) {
        popoverBg.style.display = 'block';
        const canvas = document.getElementById('spectrum-canvas-setting-bg');
        if (canvas && spectrumPickers['setting-bg']) drawColorSpectrum(canvas, spectrumPickers['setting-bg'].hue);
      }
    });
    popoverBg.addEventListener('click', (e) => e.stopPropagation());
  }

  document.addEventListener('click', () => {
    closeSettingColorPopovers();
  });

  const textColorInput = document.getElementById('setting-icon-text-color');
  const textColorHex = document.getElementById('setting-icon-text-color-hex');
  if (textColorInput) {
    textColorInput.addEventListener('input', () => {
      updateSettingTextColorUI(textColorInput.value);
      renderSettingTextIconCanvas();
      checkSettingsDirty();
    });
  }
  if (textColorHex) {
    textColorHex.addEventListener('input', () => {
      const hex = normalizeHexColor(textColorHex.value);
      if (hex) {
        updateSettingTextColorUI(hex);
        renderSettingTextIconCanvas();
        checkSettingsDirty();
      }
    });
    textColorHex.addEventListener('blur', () => {
      const hex = normalizeHexColor(textColorHex.value);
      updateSettingTextColorUI(hex || '#ffffff');
      checkSettingsDirty();
    });
  }

  const bgColorInput = document.getElementById('setting-icon-bg-color');
  const bgColorHex = document.getElementById('setting-icon-bg-color-hex');
  if (bgColorInput) {
    bgColorInput.addEventListener('input', () => {
      updateSettingBgColorUI(bgColorInput.value);
      renderSettingTextIconCanvas();
      checkSettingsDirty();
    });
  }
  if (bgColorHex) {
    bgColorHex.addEventListener('input', () => {
      const hex = normalizeHexColor(bgColorHex.value);
      if (hex) {
        updateSettingBgColorUI(hex);
        renderSettingTextIconCanvas();
        checkSettingsDirty();
      }
    });
    bgColorHex.addEventListener('blur', () => {
      const hex = normalizeHexColor(bgColorHex.value);
      updateSettingBgColorUI(hex || '#1e293b');
      checkSettingsDirty();
    });
  }

  document.querySelectorAll('#setting-text-color-swatches .color-swatch').forEach(swatch => {
    swatch.addEventListener('click', () => {
      updateSettingTextColorUI(swatch.dataset.color);
      renderSettingTextIconCanvas();
      checkSettingsDirty();
    });
  });

  document.querySelectorAll('#setting-bg-color-swatches .color-swatch').forEach(swatch => {
    swatch.addEventListener('click', () => {
      updateSettingBgColorUI(swatch.dataset.color);
      renderSettingTextIconCanvas();
      checkSettingsDirty();
    });
  });

  const urlInput = document.getElementById('setting-icon-url-input');
  if (urlInput) {
    urlInput.addEventListener('input', () => {
      const val = urlInput.value.trim();
      const previewImg = document.getElementById('setting-icon-preview-img');
      if (!val) {
        if (previewImg) previewImg.src = apiUrl('/icon.png');
      } else {
        if (previewImg) {
          previewImg.src = val;
          previewImg.onerror = () => {
            previewImg.src = apiUrl('/icon.png');
          };
        }
      }
      checkSettingsDirty();
    });
  }
}

function resetDesktopForm() {
  state.sourceWatchcowId = null;
  document.getElementById('item-id').value = '';
  document.getElementById('item-name').value = '';
  state.appShortId = Math.floor(100000 + Math.random() * 900000).toString();
  const elAppName = document.getElementById('item-app-name');
  if (elAppName) elAppName.value = 'fndocker.app-' + state.appShortId;
  state.appNameDirty = false;
  const formEl = document.getElementById('form-desktop-item');
  if (formEl) delete formEl.dataset.image;

  const tipEl = document.getElementById('item-app-name-duplicate-tip');
  if (tipEl) {
    tipEl.style.display = 'none';
    tipEl.textContent = '';
  }
  if (elAppName) elAppName.style.borderColor = '';

  const elContainer = document.getElementById('item-container-name');
  if (elContainer) elContainer.value = '';
  const elLocalHost = document.getElementById('item-local-host');
  if (elLocalHost) elLocalHost.value = 'localhost';
  const elLocalPort = document.getElementById('item-local-port');
  if (elLocalPort) elLocalPort.value = '';
  const elProtocol = document.getElementById('item-protocol');
  if (elProtocol) elProtocol.value = 'http';
  const elPath = document.getElementById('item-path');
  if (elPath) elPath.value = '';

  setProxyTargetUrlFields('');
  const elProxyPort = document.getElementById('item-proxy-port');
  if (elProxyPort) elProxyPort.value = '';
  const elShortcutUrl = document.getElementById('item-shortcut-url');
  if (elShortcutUrl) elShortcutUrl.value = '';
  document.getElementById('item-ui-type').value = 'url';
  document.getElementById('item-all-users').value = 'false';
  document.getElementById('item-icon').value = '';
  document.getElementById('item-skip-tls').checked = false;
  const elTestRes = document.getElementById('test-target-result');
  if (elTestRes) {
    elTestRes.textContent = '';
    elTestRes.className = 'test-result';
  }

  const textInput = document.getElementById('icon-text-input');
  if (textInput) textInput.value = '';
  randomizeModalTextIconColors(false);
  closeColorPopovers();

  const urlInput = document.getElementById('icon-url-input');
  if (urlInput) urlInput.value = '';
  state.currentTextIconDataUrl = null;
  setIconModalTab('text');

  const previewImg = document.getElementById('icon-preview-img');
  if (previewImg) previewImg.src = apiUrl('/default_item_icon.png');
  document.getElementById('desktop-modal-title').textContent = '添加桌面图标';
  const btnSaveAsNew = document.getElementById('btn-save-as-new');
  if (btnSaveAsNew) btnSaveAsNew.style.display = 'none';
  const btnSave = document.getElementById('btn-save-desktop-item');
  if (btnSave) btnSave.textContent = '保存并放到桌面';
  const btnDel = document.getElementById('btn-delete-from-modal');
  if (btnDel) {
    btnDel.style.display = 'none';
    btnDel.onclick = null;
  }
  const txtNotice = document.getElementById('item-notice-content');
  if (txtNotice) txtNotice.value = '';

  const elFileTypes = document.getElementById('item-file-types');
  if (elFileTypes) elFileTypes.value = '';
  const helpFileTypes = document.getElementById('item-file-types-help');
  if (helpFileTypes) helpFileTypes.style.display = 'none';

  state.autoFilledProxyPort = null;
  const chkNoDisplay = document.getElementById('item-no-display');
  if (chkNoDisplay) chkNoDisplay.checked = false;

  const panelAlert = document.getElementById('item-panel-app-alert');
  if (panelAlert) panelAlert.style.display = 'none';

  setDesktopModalMode('local');
  collapseIconPicker('modal');
  saveIconSnapshot('modal');
}

function isPanelManagementApp(name, containerName, image) {
  const text = `${name || ''} ${containerName || ''} ${image || ''}`.toLowerCase();
  const keywords = ['1panel', 'portainer', 'baota', 'bt-panel', 'cockpit', 'qinglong', 'dockge', 'casaos', 'heimdall', 'homarr'];
  return keywords.some(k => text.includes(k));
}

function updatePanelAppAlert(name, containerName, image) {
  const alertEl = document.getElementById('item-panel-app-alert');
  if (!alertEl) return;
  if (isPanelManagementApp(name, containerName, image)) {
    alertEl.style.display = 'flex';
    const uiTypeSelect = document.getElementById('item-ui-type');
    if (uiTypeSelect && !document.getElementById('item-id')?.value) {
      uiTypeSelect.value = 'url';
    }
  } else {
    alertEl.style.display = 'none';
  }
}

function openCreateDesktopModalWithPort(port, name, containerName, image) {
  resetDesktopForm();
  document.getElementById('item-local-port').value = port;
  document.getElementById('item-name').value = name;
  const elContainer = document.getElementById('item-container-name');
  if (elContainer) elContainer.value = containerName || '';

  const formEl = document.getElementById('form-desktop-item');
  if (formEl && image) {
    formEl.dataset.image = image;
  }
  updatePanelAppAlert(name, containerName, image);

  // Pre-generate unique package identifier for fnOS
  state.appShortId = Math.floor(100000 + Math.random() * 900000).toString();
  const baseCandidate = (containerName || name || 'app').toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 14);
  const defaultAppName = ('fndocker.' + (baseCandidate || 'app') + '-' + state.appShortId).slice(0, 32);
  const elAppName = document.getElementById('item-app-name');
  if (elAppName) elAppName.value = defaultAppName;
  state.appNameDirty = false;
  checkAppNameDuplicate();

  const isRemote = state.currentHostId && state.currentHostId !== 'localhost';
  if (isRemote) {
    let hostAddr = '';
    let hostAlias = '';
    if (state.currentHostId.startsWith('lan:')) {
      hostAddr = state.currentHostId.slice(4);
    } else {
      const h = (state.hosts || []).find(x => x.id === state.currentHostId);
      if (h) {
        hostAddr = h.host;
        hostAlias = h.name;
      }
    }
    setDesktopModalMode('proxy');
    setProxyTargetUrlFields(`http://${hostAddr}:${port}`);
    if (hostAlias) {
      document.getElementById('item-name').value = `${name} (${hostAlias})`;
    }
    fetch(apiUrl('/api/ports/available?base=18000'))
      .then(r => r.json())
      .then(d => {
        if (d && d.port) {
          const elProxyPort = document.getElementById('item-proxy-port');
          if (elProxyPort && !elProxyPort.value) elProxyPort.value = d.port;
        }
      }).catch(() => {});
  } else {
    setDesktopModalMode('local');
  }
  collapseIconPicker('modal');
  saveIconSnapshot('modal');
  triggerIconSuggestions(50);
  openModal('modal-desktop-item');
  saveDesktopItemFormSnapshot();
}

function openCreateDesktopModalFromWatchcow(id) {
  const item = (state.watchcowItems || []).find(i => i.id === id);
  if (!item) return;

  resetDesktopForm();
  state.sourceWatchcowId = id;
  document.getElementById('desktop-modal-title').textContent = '新建桌面图标';
  document.getElementById('item-id').value = '';
  document.getElementById('item-name').value = item.name || '';

  const elContainer = document.getElementById('item-container-name');
  if (elContainer) elContainer.value = item.container_name || '';

  const formEl = document.getElementById('form-desktop-item');
  if (formEl && item.image) {
    formEl.dataset.image = item.image;
  }

  // Pre-generate unique package identifier for fnOS
  state.appShortId = Math.floor(100000 + Math.random() * 900000).toString();
  const baseCandidate = (item.container_name || item.name || 'app').toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 14);
  const defaultAppName = ('fndocker.' + (baseCandidate || 'app') + '-' + state.appShortId).slice(0, 32);
  const elAppName = document.getElementById('item-app-name');
  if (elAppName) elAppName.value = defaultAppName;
  state.appNameDirty = false;
  checkAppNameDuplicate();

  const mode = item.mode || 'local';
  if (mode === 'local') {
    document.getElementById('item-local-port').value = item.port || '';
    document.getElementById('item-protocol').value = item.protocol || 'http';
    document.getElementById('item-path').value = (item.path && item.path !== '/') ? (item.path.startsWith('/') ? item.path.slice(1) : item.path) : '';
    setDesktopModalMode('local');
  } else if (mode === 'proxy') {
    let tUrl = item.target_url || '';
    if (tUrl && item.path && item.path !== '/' && !tUrl.includes(item.path)) {
      try {
        const u = new URL(tUrl);
        u.pathname = (u.pathname.replace(/\/$/, '') + '/' + item.path.replace(/^\//, '')).replace(/\/+/g, '/');
        tUrl = u.toString();
      } catch (_) {
        tUrl = tUrl.replace(/\/$/, '') + (item.path.startsWith('/') ? item.path : '/' + item.path);
      }
    }
    setProxyTargetUrlFields(tUrl);
    document.getElementById('item-proxy-port').value = item.port || '';
    document.getElementById('item-skip-tls').checked = !!item.skip_tls_verify;
    setDesktopModalMode('proxy');
  } else if (mode === 'shortcut') {
    document.getElementById('item-shortcut-url').value = item.target_url || item.redirect || '';
    setDesktopModalMode('shortcut');
  }

  document.getElementById('item-ui-type').value = item.ui_type || 'url';
  document.getElementById('item-all-users').value = item.all_users ? 'true' : 'false';

  const elFileTypes = document.getElementById('item-file-types');
  if (elFileTypes) elFileTypes.value = Array.isArray(item.file_types) ? item.file_types.join(', ') : '';
  const helpFileTypes = document.getElementById('item-file-types-help');
  if (helpFileTypes) helpFileTypes.style.display = 'none';
  const chkNoDisplay = document.getElementById('item-no-display');
  if (chkNoDisplay) chkNoDisplay.checked = !!item.no_display;

  const btnSaveAsNew = document.getElementById('btn-save-as-new');
  if (btnSaveAsNew) btnSaveAsNew.style.display = 'none';
  const btnSave = document.getElementById('btn-save-desktop-item');
  if (btnSave) btnSave.textContent = '保存并放到桌面';
  const btnDel = document.getElementById('btn-delete-from-modal');
  if (btnDel) {
    btnDel.style.display = 'none';
    btnDel.onclick = null;
  }

  // Pre-fill icon: prioritize display_icon (which is already rendered and fast-cached in Watchcow table)
  // or real icon source / local icon path.
  const iconSource = item.display_icon || item.icon || item.local_icon_path || '';
  const previewImg = document.getElementById('icon-preview-img');
  const elIcon = document.getElementById('item-icon');

  if (iconSource) {
    if (iconSource.startsWith('http://') || iconSource.startsWith('https://')) {
      setIconModalTab('url');
      const urlInput = document.getElementById('icon-url-input');
      if (urlInput) urlInput.value = iconSource;
    } else {
      setIconModalTab('lib');
    }
    if (elIcon) elIcon.value = iconSource;
    if (previewImg) {
      previewImg.src = getIconUrl(iconSource);
      previewImg.onerror = () => {
        previewImg.src = apiUrl('/default_item_icon.png');
      };
    }
  }

  collapseIconPicker('modal');
  saveIconSnapshot('modal');
  triggerIconSuggestions(50);
  openModal('modal-desktop-item');
  saveDesktopItemFormSnapshot();
}

function openEditDesktopModal(id) {
  const item = state.desktopItems.find(i => i.id === id);
  if (!item) return;

  resetDesktopForm();
  document.getElementById('desktop-modal-title').textContent = '编辑桌面图标';
  document.getElementById('item-id').value = item.id;
  document.getElementById('item-name').value = item.name;

  const elAppName = document.getElementById('item-app-name');
  if (elAppName) elAppName.value = item.app_name || '';
  state.appNameDirty = true;
  checkAppNameDuplicate();

  const formEl = document.getElementById('form-desktop-item');
  if (formEl && item.image) {
    formEl.dataset.image = item.image;
  }
  updatePanelAppAlert(item.name, item.container_name, item.image);

  const elContainer = document.getElementById('item-container-name');
  if (elContainer) elContainer.value = item.container_name || '';
  document.getElementById('item-protocol').value = item.protocol || 'http';
  document.getElementById('item-path').value = (item.path && item.path !== '/') ? (item.path.startsWith('/') ? item.path.slice(1) : item.path) : '';
  document.getElementById('item-ui-type').value = item.ui_type || 'url';
  document.getElementById('item-all-users').value = item.all_users ? 'true' : 'false';
  document.getElementById('item-icon').value = item.icon || '';

  const txtNotice = document.getElementById('item-notice-content');
  if (txtNotice) txtNotice.value = item.notice_content || '';

  const elFileTypes = document.getElementById('item-file-types');
  if (elFileTypes) elFileTypes.value = Array.isArray(item.file_types) ? item.file_types.join(', ') : '';
  const helpFileTypes = document.getElementById('item-file-types-help');
  if (helpFileTypes) helpFileTypes.style.display = 'none';
  const chkNoDisplay = document.getElementById('item-no-display');
  if (chkNoDisplay) chkNoDisplay.checked = !!item.no_display;

  const btnSaveAsNew = document.getElementById('btn-save-as-new');
  if (btnSaveAsNew) btnSaveAsNew.style.display = 'inline-flex';
  const btnSave = document.getElementById('btn-save-desktop-item');
  if (btnSave) btnSave.textContent = '保存并更新桌面';

  // Wire up "移出桌面" in the modal footer
  const btnDel = document.getElementById('btn-delete-from-modal');
  if (btnDel) {
    btnDel.style.display = 'inline-flex';
    btnDel.onclick = async () => {
      if (!confirm(`确定从飞牛桌面移出图标「${item.name}」吗？`)) return;
      state.desktopItemFormSnapshot = null;
      state.initialModalIcon = null;
      closeModal('modal-desktop-item');

      reportClientLog('action', '用户确认移出桌面图标', `移出图标: ${item.name} (ID: ${id}, 包名: ${item.app_name})`, { id, name: item.name, app_name: item.app_name });

      // Optimistic row update with loading spinner so user sees immediate feedback
      const target = state.desktopItems.find(i => i.id === id);
      if (target) {
        target._updating = true;
        target._error = false;
        target._statusText = '正在移出中...';
        renderDesktopTable();
      }

      try {
        let res = await fetch(apiUrl(`/api/desktop/items/${id}/delete`), { method: 'POST' });
        if (!res.ok) {
          res = await fetch(apiUrl(`/api/desktop/items/${id}`), { method: 'DELETE' });
        }
        if (res.ok) {
          showToast(`已成功从桌面移出「${item.name}」`, 'success');
          state.desktopItems = state.desktopItems.filter(i => i.id !== id);
          updateDesktopCountBadge();
          renderDesktopTable();
          renderPortsTable();
        } else {
          const errData = await res.json().catch(() => ({}));
          const errMsg = errData.error || `移出失败 (HTTP ${res.status})`;
          showToast(errMsg, 'error', 6000);
          if (target) {
            target._updating = false;
            target._error = true;
            target._statusText = '移出失败: ' + errMsg;
            renderDesktopTable();
          }
        }
      } catch (err) {
        showToast('移出网络异常: ' + err.message, 'error', 6000);
        if (target) {
          target._updating = false;
          target._error = true;
          target._statusText = '网络异常: ' + err.message;
          renderDesktopTable();
        }
      } finally {
        await fetchDesktopItems();
        await fetchPorts();
      }
    };
  }

  if (item.mode === 'local') {
    document.getElementById('item-local-port').value = item.port || '';
    document.getElementById('item-protocol').value = item.protocol || 'http';
    document.getElementById('item-path').value = (item.path && item.path !== '/') ? (item.path.startsWith('/') ? item.path.slice(1) : item.path) : '';
    setDesktopModalMode('local');
  } else if (item.mode === 'proxy') {
    let tUrl = item.target_url || '';
    if (tUrl && item.path && item.path !== '/' && !tUrl.includes(item.path)) {
      try {
        const u = new URL(tUrl);
        u.pathname = (u.pathname.replace(/\/$/, '') + '/' + item.path.replace(/^\//, '')).replace(/\/+/g, '/');
        tUrl = u.toString();
      } catch (_) {
        tUrl = tUrl.replace(/\/$/, '') + (item.path.startsWith('/') ? item.path : '/' + item.path);
      }
    }
    setProxyTargetUrlFields(tUrl);
    document.getElementById('item-proxy-port').value = item.port || '';
    document.getElementById('item-skip-tls').checked = !!item.skip_tls_verify;
    setDesktopModalMode('proxy');
  } else if (item.mode === 'shortcut') {
    document.getElementById('item-shortcut-url').value = item.target_url || '';
    setDesktopModalMode('shortcut');
  }

  // Restore icon settings based on stored icon_type and metadata
  const itemIconType = item.icon_type || (item.icon && (item.icon.includes('text-icon-') ? 'text' : (item.icon.startsWith('http://') || item.icon.startsWith('https://') ? 'url' : 'lib'))) || 'text';

  const textInput = document.getElementById('icon-text-input');
  const urlInput = document.getElementById('icon-url-input');
  const previewImg = document.getElementById('icon-preview-img');

  if (itemIconType === 'text') {
    setIconModalTab('text');
    if (textInput) textInput.value = item.icon_text || '';
    const textColor = item.icon_text_color || '#ffffff';
    const bgColor = item.icon_bg_color || '#1e293b';
    updateTextColorUI(textColor);
    updateBgColorUI(bgColor);
    closeColorPopovers();

    if (item.icon_text) {
      renderTextIconCanvas();
    } else if (item.icon) {
      if (previewImg) previewImg.src = getIconUrl(item.icon);
    } else {
      renderTextIconCanvas();
    }
  } else if (itemIconType === 'url') {
    setIconModalTab('url');
    if (urlInput) urlInput.value = item.icon || '';
    if (previewImg) {
      previewImg.src = getIconUrl(item.icon);
      previewImg.onerror = () => {
        previewImg.src = apiUrl('/default_item_icon.png');
      };
    }
  } else {
    setIconModalTab('lib');
    document.getElementById('item-icon').value = item.icon || '';
    if (previewImg) {
      previewImg.src = getIconUrl(item.icon);
      previewImg.onerror = () => {
        previewImg.src = apiUrl('/default_item_icon.png');
      };
    }
  }

  collapseIconPicker('modal');
  saveIconSnapshot('modal');
  triggerIconSuggestions(50);
  openModal('modal-desktop-item');
  saveDesktopItemFormSnapshot();
}

// 端口多桌面图标列表管理弹窗
function openPortDesktopListModal(port, procName, items) {
  document.getElementById('port-desktop-list-title').textContent = `端口 ${port} 的桌面图标 (${items.length})`;
  const tbody = document.getElementById('port-desktop-list-tbody');
  if (!tbody) return;

  let html = '';
  for (const item of items) {
    const iconSrc = getIconUrl(item.icon);
    const openModeText = item.ui_type === 'iframe' ? '内部弹窗' : '新标签页';
    const openModeClass = item.ui_type === 'iframe' ? 'type-sub-iframe' : 'type-sub-tab';
    const statusText = `
      <div class="status-toggle-wrapper">
        <label class="toggle-switch" style="cursor: default;" title="${item.enabled ? '已启用' : '已停用'}">
          <input type="checkbox" ${item.enabled ? 'checked' : ''} disabled>
          <span class="toggle-slider"></span>
        </label>
      </div>`;

    html += `<tr>
      <td><img class="icon-cell-img" src="${iconSrc}" onerror="this.src='${apiUrl('/default_item_icon.png')}'" alt="图标"></td>
      <td><strong>${escapeHtml(item.name)}</strong></td>
      <td><code>${escapeHtml(item.path || '/')}</code></td>
      <td><span class="${openModeClass}">${openModeText}</span></td>
      <td>${statusText}</td>
      <td>
        <div class="table-actions">
          <button class="btn btn-sm btn-secondary btn-edit-from-list" data-id="${item.id}">
            <span>编辑</span>
          </button>
          <button class="btn btn-sm btn-danger btn-delete-from-list" data-id="${item.id}">
            <span>移除</span>
          </button>
        </div>
      </td>
      <td class="filler-col"></td>
    </tr>`;
  }
  tbody.innerHTML = html;

  tbody.querySelectorAll('.btn-edit-from-list').forEach(btn => {
    btn.addEventListener('click', () => {
      closeModal('modal-port-desktop-list');
      openEditDesktopModal(btn.dataset.id);
    });
  });

  tbody.querySelectorAll('.btn-delete-from-list').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      if (confirm('确定从飞牛桌面移除此图标吗？')) {
        reportClientLog('action', '用户从多图标列表移除桌面图标', `ID: ${id}`, { id });
        try {
          let res = await fetch(apiUrl(`/api/desktop/items/${id}/delete`), { method: 'POST' });
          if (!res.ok) {
            res = await fetch(apiUrl(`/api/desktop/items/${id}`), { method: 'DELETE' });
          }
          if (res.ok) {
            showToast('已从桌面移除图标', 'success');
          } else {
            const errData = await res.json().catch(() => ({}));
            showToast('移除失败: ' + (errData.error || res.statusText), 'error');
          }
        } catch (e) {
          showToast('移除网络异常: ' + e.message, 'error');
        } finally {
          await fetchDesktopItems();
          await fetchPorts();
          closeModal('modal-port-desktop-list');
        }
      }
    });
  });

  const btnAdd = document.getElementById('btn-add-from-list');
  if (btnAdd) {
    btnAdd.onclick = () => {
      closeModal('modal-port-desktop-list');
      openCreateDesktopModalWithPort(port, procName);
    };
  }

  openModal('modal-port-desktop-list');
}

async function handleSaveDesktopItem(e) {
  e.preventDefault();
  try {
    const id = document.getElementById('item-id').value.trim();
    const mode = document.getElementById('item-mode').value;
    const name = document.getElementById('item-name').value.trim();
    let protocol = 'http';
    let path = '/';
    const uiType = document.getElementById('item-ui-type').value;
    const allUsers = document.getElementById('item-all-users').value === 'true';
    let icon = '';
    let iconType = state.activeIconTab || 'text';
    let iconText = '';
    let iconTextColor = '';
    let iconBgColor = '';

    if (state.activeIconTab === 'text') {
      iconType = 'text';
      iconText = (document.getElementById('icon-text-input')?.value || '').trim();
      iconTextColor = (document.getElementById('icon-text-color-hex')?.value || document.getElementById('icon-text-color')?.value || '#ffffff').trim();
      iconBgColor = (document.getElementById('icon-bg-color-hex')?.value || document.getElementById('icon-bg-color')?.value || '#1e293b').trim();
      if (iconText && state.currentTextIconDataUrl) {
        const uploadedUrl = await uploadTextIconBlob();
        if (uploadedUrl) {
          icon = uploadedUrl;
        }
      } else if (!iconText) {
        // User did not enter custom text; preserve any auto-suggested/selected icon stored in #item-icon
        icon = (document.getElementById('item-icon')?.value || '').trim();
        if (icon) {
          iconType = icon.startsWith('http') || icon.startsWith('data:') ? 'url' : 'upload';
        }
      }
    } else if (state.activeIconTab === 'recommend') {
      icon = (document.getElementById('item-icon')?.value || '').trim();
      iconType = (icon.startsWith('http') || icon.startsWith('data:')) ? 'url' : 'upload';
    } else if (state.activeIconTab === 'url') {
      iconType = 'url';
      icon = (document.getElementById('icon-url-input')?.value || document.getElementById('item-icon')?.value || '').trim();
    } else if (state.activeIconTab === 'lib' || state.activeIconTab === 'upload') {
      iconType = 'upload';
      icon = (document.getElementById('item-icon')?.value || '').trim();
    }

    if (!icon && !iconText && state.initialModalIcon) {
      icon = state.initialModalIcon.iconVal || '';
    }
    if (icon && icon.startsWith('data:image/')) {
      icon = await rasterizeDataUriToPngIfNeeded(icon);
    }
    const appNameInput = document.getElementById('item-app-name');
    const appName = appNameInput ? appNameInput.value.trim() : '';

    if (!name) {
      document.getElementById('item-name').focus();
      return showToast('请输入桌面显示名称', 'error');
    }

    if (appName) {
      const validPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/;
      if (!validPattern.test(appName)) {
        if (appNameInput) appNameInput.focus();
        showToast('应用包名标识格式不符合规范：必须字母数字开头，仅含字母数字点号横杠，3-32位', 'error');
        return;
      }
    }

    const conflict = checkAppNameDuplicate();
    if (conflict) {
      if (appNameInput) appNameInput.focus();
      return showToast(`应用包名标识已被桌面图标「${conflict.name}」占用，请更改包名！`, 'error');
    }

    let port = 0;
    let targetUrl = '';
    let skipTls = false;

    if (mode === 'local') {
      protocol = document.getElementById('item-protocol')?.value || 'http';
      let rawPath = (document.getElementById('item-path')?.value || '').trim();
      path = (!rawPath || rawPath === '/') ? '/' : (rawPath.startsWith('/') ? rawPath : '/' + rawPath);
      port = parseInt(document.getElementById('item-local-port')?.value, 10);
      if (!port || port <= 0) {
        document.getElementById('item-local-port')?.focus();
        return showToast('请输入有效的端口号', 'error');
      }
    } else if (mode === 'proxy') {
      const proxyHost = (document.getElementById('item-proxy-host')?.value || '').trim();
      if (!proxyHost) {
        document.getElementById('item-proxy-host')?.focus();
        return showToast('请输入目标 IP 或域名', 'error');
      }
      targetUrl = getProxyTargetUrlFromFields();
      port = parseInt(document.getElementById('item-proxy-port')?.value, 10);
      skipTls = !!document.getElementById('item-skip-tls')?.checked;
      protocol = 'http';
      let rawProxyPath = (document.getElementById('item-proxy-path')?.value || '').trim();
      path = (!rawProxyPath || rawProxyPath === '/') ? '/' : (rawProxyPath.startsWith('/') ? rawProxyPath : '/' + rawProxyPath);
      if (!port || port <= 0) {
        document.getElementById('item-proxy-port')?.focus();
        return showToast('请输入本机代理端口', 'error');
      }
      const editingId = document.getElementById('item-id')?.value || '';
      const originalItem = (state.desktopItems || []).find(it => it.id === editingId);
      const isSameAsOriginalPort = originalItem && (originalItem.port === port || originalItem.proxy_port === port);

      if (!isSameAsOriginalPort) {
        const conflictPort = (state.ports || []).find(p => p.port === port);
        if (conflictPort) {
          const occupant = conflictPort.container_name
            ? `Docker 容器 [${conflictPort.container_name}]`
            : (conflictPort.process_name ? `进程 [${conflictPort.process_name}]` : '本地服务');
          document.getElementById('item-proxy-port')?.focus();
          return showToast(`本机代理端口 ${port} 已被 ${occupant} 占用，为防止服务冲突崩溃，请更换其他端口！`, 'error');
        }
      }
    } else if (mode === 'shortcut') {
      targetUrl = document.getElementById('item-shortcut-url').value.trim();
      if (!targetUrl) {
        document.getElementById('item-shortcut-url').focus();
        return showToast('请输入目标网址', 'error');
      }
      if (!/^https?:\/\//i.test(targetUrl)) {
        targetUrl = 'https://' + targetUrl;
      }
      path = targetUrl;
      protocol = '';
    }

    let enabled = true;
    if (id) {
      const existing = state.desktopItems.find(i => i.id === id);
      if (existing && existing.enabled !== undefined) {
        enabled = existing.enabled;
      }
    }

    const containerName = document.getElementById('item-container-name') ? document.getElementById('item-container-name').value.trim() : '';
    const formEl = document.getElementById('form-desktop-item');
    const image = formEl && formEl.dataset.image ? formEl.dataset.image : '';

    const noticeContent = document.getElementById('item-notice-content') ? document.getElementById('item-notice-content').value.trim() : '';
    const noticeEnabled = !!noticeContent;

    const rawFileTypes = document.getElementById('item-file-types') ? document.getElementById('item-file-types').value.trim() : '';
    const fileTypes = rawFileTypes
      ? rawFileTypes.split(/[,，\s]+/).map(s => s.trim().toLowerCase().replace(/^\./, '')).filter(Boolean)
      : [];
    const noDisplay = document.getElementById('item-no-display') ? document.getElementById('item-no-display').checked : false;

    const payload = {
      id: id || `item-${Date.now() % 1000000}`,
      name,
      app_name: appName,
      container_name: containerName,
      image,
      mode,
      port,
      target_url: targetUrl,
      protocol,
      path,
      ui_type: uiType,
      all_users: allUsers,
      icon,
      icon_type: iconType,
      icon_text: iconText,
      icon_text_color: iconTextColor,
      icon_bg_color: iconBgColor,
      skip_tls_verify: skipTls,
      notice_enabled: noticeEnabled,
      notice_content: noticeContent,
      file_types: fileTypes,
      no_display: noDisplay,
      enabled,
    };

    // Close modal immediately and clear snapshot so closing won't prompt
    state.desktopItemFormSnapshot = null;
    state.initialModalIcon = null;
    collapseIconPicker('modal');
    closeModal('modal-desktop-item');

    // Update in-memory state FIRST so table and badges have it immediately before any tab switch or fetch
    if (id) {
      const existing = state.desktopItems.find(i => i.id === id);
      if (existing) {
        Object.assign(existing, payload);
        existing._updating = true;
        existing._error = false;
        existing._statusText = '更新中...';
      }
    } else {
      state.desktopItems.unshift({
        ...payload,
        _updating: true,
        _error: false,
        _statusText: '更新中...',
        created_at: new Date().toISOString(),
      });
    }
    updateDesktopCountBadge();
    renderPortsTable();
    renderDesktopTable();

    // Automatically switch to Desktop tab so the user sees the new icon and progress immediately!
    switchTab('desktop');

    const method = id ? 'PUT' : 'POST';
    const url = id ? apiUrl(`/api/desktop/items/${id}`) : apiUrl('/api/desktop/items');

    reportClientLog(
      'action',
      id ? '用户保存更新桌面图标' : '用户创建新桌面图标',
      `名称: ${name}, 包名: ${appName}, 端口: ${port}, 模式: ${mode}`,
      { id, name, app_name: appName, port, mode, url }
    );

    const doFetch = async () => {
      let res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      // Fallback: if PUT fails on gateway, try POST /api/desktop/items/{id}
      if (!res.ok && id && method === 'PUT') {
        const fallbackRes = await fetch(apiUrl(`/api/desktop/items/${id}`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }).catch(() => null);
        if (fallbackRes && fallbackRes.ok) {
          res = fallbackRes;
        }
      }
      return res;
    };

    doFetch()
      .then(async res => {
        const respData = await res.json().catch(() => ({}));
        if (!res.ok) {
          const errMsg = respData.error || `${id ? '更新' : '添加'}桌面图标失败 (HTTP ${res.status})`;
          console.error('[handleSaveDesktopItem] Server rejected:', errMsg, respData);
          showToast(errMsg, 'error', 6000);
          const target = state.desktopItems.find(i => i.id === payload.id);
          if (target) {
            target._updating = false;
            target._error = true;
            target._statusText = '失败: ' + errMsg;
            renderDesktopTable();
          }
        } else {
          showToast(`桌面图标「${name}」已成功同步至飞牛桌面！`, 'success');
          const target = state.desktopItems.find(i => i.id === payload.id);
          if (target) {
            target._updating = false;
            target._statusText = '';
            if (respData && respData.id) {
              Object.assign(target, respData);
            }
          }
          renderDesktopTable();

          // Auto-disable source Watchcow item if copied from Watchcow to prevent duplicate icons
          if (state.sourceWatchcowId) {
            const srcId = state.sourceWatchcowId;
            state.sourceWatchcowId = null;
            const srcItem = (state.watchcowItems || []).find(i => i.id === srcId);
            if (srcItem && srcItem.enabled) {
              srcItem.enabled = false;
              srcItem._updating = true;
              srcItem._statusText = '停用中...';
              renderDesktopTable();
              fetch(apiUrl(`/api/desktop/docklabel/${encodeURIComponent(srcId)}/toggle`), { method: 'POST' })
                .then(r => r.json())
                .then(updated => {
                  srcItem.enabled = updated.enabled;
                  srcItem._updating = false;
                  srcItem._statusText = null;
                  renderDesktopTable();
                })
                .catch(() => {
                  srcItem._updating = false;
                  renderDesktopTable();
                });
            }
          }

          await fetchDesktopItems();
          await fetchPorts();
        }
      })
      .catch(err => {
        console.error('[handleSaveDesktopItem] Network exception:', err);
        showToast('请求异常: ' + err.message, 'error', 6000);
        const target = state.desktopItems.find(i => i.id === payload.id);
        if (target) {
          target._updating = false;
          target._error = true;
          target._statusText = '请求失败: ' + err.message;
          renderDesktopTable();
        }
      });
  } catch (err) {
    console.error('[handleSaveDesktopItem] Unexpected exception:', err);
    showToast('保存异常: ' + err.message, 'error', 6000);
  }
}

async function handleTestTarget() {
  const targetUrl = getProxyTargetUrlFromFields();
  const resEl = document.getElementById('test-target-result');
  if (!targetUrl) {
    resEl.className = 'test-result error';
    resEl.textContent = '请先输入目标 IP 或域名';
    return;
  }

  resEl.className = 'test-result';
  resEl.textContent = '正在测试连通性...';

  try {
    const res = await fetch(apiUrl('/api/proxy/test'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_url: targetUrl }),
    });
    const data = await res.json();
    if (data.success) {
      resEl.className = 'test-result success';
      resEl.textContent = data.message;
    } else {
      resEl.className = 'test-result error';
      resEl.textContent = data.message;
    }
  } catch (err) {
    resEl.className = 'test-result error';
    resEl.textContent = '请求异常: ' + err.message;
  }
}

async function handleRecommendPort() {
  try {
    const res = await fetch(apiUrl('/api/ports/available?start=18000'));
    if (res.ok) {
      const data = await res.json();
      const port = data.recommended_port || data.port;
      if (port) {
        document.getElementById('item-proxy-port').value = port;
        state.autoFilledProxyPort = null;
      }
    }
  } catch (err) {
    console.error('Recommend port error:', err);
  }
}

// Compresses and scales bitmap icons to a square (max 256x256) PNG blob
async function compressIconFile(file, maxSize = 256) {
  if (!file) return null;
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('图标文件大小不能超过 10MB');
  }
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  // Vector SVG and ICO formats should retain their native structures
  if (ext === 'svg' || ext === 'ico' || file.type === 'image/svg+xml' || file.type === 'image/x-icon') {
    return file;
  }

  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(file);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(file);
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = maxSize;
          canvas.height = maxSize;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(file);
            return;
          }
          ctx.clearRect(0, 0, maxSize, maxSize);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';

          const srcW = img.naturalWidth || img.width;
          const srcH = img.naturalHeight || img.height;
          let dstW, dstH;
          if (srcW >= srcH) {
            dstW = maxSize;
            dstH = Math.max(1, Math.round((srcH * maxSize) / srcW));
          } else {
            dstH = maxSize;
            dstW = Math.max(1, Math.round((srcW * maxSize) / srcH));
          }
          const offsetX = Math.round((maxSize - dstW) / 2);
          const offsetY = Math.round((maxSize - dstH) / 2);
          ctx.drawImage(img, 0, 0, srcW, srcH, offsetX, offsetY, dstW, dstH);

          canvas.toBlob((blob) => {
            if (!blob) {
              resolve(file);
              return;
            }
            const cleanName = (file.name.replace(/\.[^.]+$/, '') || 'icon') + '.png';
            const compressedFile = new File([blob], cleanName, { type: 'image/png' });
            resolve(compressedFile);
          }, 'image/png');
        } catch (e) {
          console.warn('Canvas icon compression failed, using original file:', e);
          resolve(file);
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function handleCancelSettings() {
  if (state.isSettingsDirty) {
    if (!confirm('当前设置有未保存的修改，确定要放弃修改并恢复吗？')) {
      return;
    }
  }
  revertIcon('setting');
  collapseIconPicker('setting');
  updateSettingsForm();
}

async function handleSaveSettingsManual() {
  const name = '把 Docker 放到桌面';
  const rAll = document.querySelector('input[name="setting-portal-all-users"]:checked');
  const allUsers = rAll ? rAll.value === 'true' : false;

  reportClientLog('action', '用户保存系统设置', `用户范围: ${allUsers ? '所有用户' : '仅管理员'}`, { allUsers });

  const pwd = document.getElementById('setting-portal-password').value;
  const pwdConfirm = document.getElementById('setting-portal-password-confirm').value;
  const matchTip = document.getElementById('password-match-tip');
  const statusEl = document.getElementById('settings-status');

  let icon = '';
  const activeTabEl = document.querySelector('#setting-icon-tabs .icon-tab.active');
  let iconType = activeTabEl?.dataset.settingIconTab || state.activeSettingIconTab || 'lib';
  let iconText = '';
  let iconTextColor = '';
  let iconBgColor = '';

  if (iconType === 'text') {
    iconText = (document.getElementById('setting-icon-text-input')?.value || '').trim();
    iconTextColor = (document.getElementById('setting-icon-text-color-hex')?.value || document.getElementById('setting-icon-text-color')?.value || '#ffffff').trim();
    iconBgColor = (document.getElementById('setting-icon-bg-color-hex')?.value || document.getElementById('setting-icon-bg-color')?.value || '#1e293b').trim();
    if (iconText) {
      renderSettingTextIconCanvas();
      if (state.currentSettingTextIconDataUrl) {
        const uploadedUrl = await uploadSettingTextIconBlob();
        if (uploadedUrl) {
          icon = uploadedUrl;
        }
      }
    }
  } else if (iconType === 'url') {
    icon = (document.getElementById('setting-icon-url-input')?.value || '').trim();
  } else if (iconType === 'lib' || iconType === 'upload') {
    icon = (document.getElementById('setting-portal-icon')?.value || '').trim() || 'icon.png';
  }

  const payload = {
    portal_name: name,
    portal_ui_type: 'iframe',
    portal_all_users: allUsers,
    portal_icon: icon || state.originalSettings?.portal_icon || 'icon.png',
    portal_icon_type: iconType,
    portal_icon_text: iconText,
    portal_icon_text_color: iconTextColor,
    portal_icon_bg_color: iconBgColor,
  };

  // Password confirmation check
  if (pwd !== '' || pwdConfirm !== '') {
    if (pwd !== pwdConfirm) {
      if (matchTip) {
        matchTip.textContent = '两次输入的密码不一致，无法保存';
        matchTip.style.color = 'var(--danger, #ef4444)';
      }
      return showToast('两次输入的密码不一致，请核对后再保存', 'error');
    } else {
      payload.auth_password = pwd;
    }
  }

  if (statusEl) {
    statusEl.textContent = '正在保存设置...';
    statusEl.style.color = 'var(--primary)';
  }

  try {
    const res = await fetch(apiUrl('/api/settings'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      state.originalSettings = {
        portal_name: payload.portal_name,
        portal_all_users: payload.portal_all_users,
        portal_icon: payload.portal_icon,
        portal_icon_type: payload.portal_icon_type,
        portal_icon_text: payload.portal_icon_text,
        portal_icon_text_color: payload.portal_icon_text_color,
        portal_icon_bg_color: payload.portal_icon_bg_color,
      };
      collapseIconPicker('setting');
      saveIconSnapshot('setting');
      state.isSettingsDirty = false;
      const savedName = '把 Docker 放到桌面';
      document.title = `${savedName} - 容器与端口管理`;
      const ver = state.settings?.version || '1.1.89';
      const titleEl = document.getElementById('settings-card-title');
      if (titleEl) {
        titleEl.textContent = `v${ver} - 系统设置`;
      }
      const aboutVerEl = document.getElementById('about-app-version');
      if (aboutVerEl) {
        aboutVerEl.textContent = `v${ver}`;
      }
      document.getElementById('setting-portal-password').value = '';
      document.getElementById('setting-portal-password-confirm').value = '';
      if (matchTip) matchTip.textContent = '';
      if (statusEl) {
        statusEl.textContent = '设置已保存并即时生效';
        statusEl.style.color = 'var(--success, #10b981)';
        setTimeout(() => {
          if (!state.isSettingsDirty && statusEl) statusEl.textContent = '';
        }, 3000);
      }
      showToast('设置已成功保存', 'success');
    } else {
      const data = await res.json().catch(() => ({}));
      const errMsg = data.error || '保存失败';
      if (statusEl) {
        statusEl.textContent = errMsg;
        statusEl.style.color = 'var(--danger, #ef4444)';
      }
      showToast(errMsg, 'error');
    }
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = '网络异常: ' + err.message;
      statusEl.style.color = 'var(--danger, #ef4444)';
    }
    showToast('保存设置网络异常: ' + err.message, 'error');
  }
}

// --- Port Detail Modal ---
function openPortDetailModal(portNum) {
  const port = state.ports.find(p => p.local_port === portNum);
  if (!port) return;

  const titleEl = document.getElementById('port-detail-title');
  const bodyEl = document.getElementById('port-detail-body');
  titleEl.textContent = `端口 :${port.local_port} 详细信息`;

  if (port.needs_ssh) {
    bodyEl.innerHTML = `
      <div style="padding: 1.5rem 1rem; text-align: center;">
        <p style="font-size: 1rem; font-weight: 500; margin-bottom: 0.5rem;">⚪ 未获取到系统进程与容器详情</p>
        <p style="color: var(--text-muted); font-size: 0.88rem; margin-bottom: 1.25rem; line-height: 1.6;">
          此端口由 TCP 探活发现，尚未配置 SSH 凭据。<br>
          配置 SSH 凭据后可穿透读取容器名称、绑定进程、镜像与资源消耗。
        </p>
        <button type="button" class="btn btn-primary" id="btn-detail-config-ssh">⚙️ 配置 SSH 凭据</button>
      </div>`;
    openModal('modal-port-detail');
    document.getElementById('btn-detail-config-ssh')?.addEventListener('click', () => {
      closeModal('modal-port-detail');
      openHostSettingsModal();
    });
    return;
  }

  const portUrl = getHostTargetUrl(port.local_port, 'http', '/');

  let endpointsHtml = '';
  for (const addr of (port.addresses || [])) {
    endpointsHtml += `<tr>
      <td>${escapeHtml(addr.protocol)}</td>
      <td><code>${escapeHtml(addr.ip)}:${addr.port}</code></td>
      <td>${escapeHtml(addr.state)}</td>
      <td>${addr.pid > 0 ? addr.pid : ''}</td>
      <td class="filler-col"></td>
    </tr>`;
  }

  bodyEl.innerHTML = `
    <div style="margin-bottom: 1rem;">
      <div style="font-size: 0.9rem; color: var(--text-muted); margin-bottom: 0.3rem;">访问地址</div>
      <a href="${portUrl}" target="_blank" class="port-link" style="font-size: 1.05rem;">
        ${portUrl}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
      </a>
    </div>

    <div style="margin-bottom: 1rem;">
      <div style="font-size: 0.9rem; color: var(--text-muted); margin-bottom: 0.3rem;">关联容器 / 进程</div>
      <div><strong>${escapeHtml(port.process_name || '')}</strong>${port.pid ? ` (PID: ${port.pid})` : ''}</div>
      <div style="font-size: 0.82rem; color: var(--text-muted); margin-top: 0.2rem;">属主: ${escapeHtml(port.user || 'root')}</div>
      ${port.cmdline ? `<div style="font-size: 0.8rem; font-family: monospace; background: var(--bg-surface-subtle); padding: 0.4rem; border-radius: 4px; margin-top: 0.4rem; word-break: break-all;">${escapeHtml(port.cmdline)}</div>` : ''}
    </div>

    <div>
      <div style="font-size: 0.9rem; font-weight: 600; margin-bottom: 0.5rem;">监听端点</div>
      <table class="data-table" style="font-size: 0.82rem;">
        <thead>
          <tr>
            <th>协议</th>
            <th>端点地址</th>
            <th>状态</th>
            <th>PID</th>
            <th class="filler-col"></th>
          </tr>
        </thead>
        <tbody>
          ${endpointsHtml || '<tr><td colspan="5">无详细端点</td></tr>'}
        </tbody>
      </table>
    </div>
  `;

  openModal('modal-port-detail');
}

// --- Auth Handling ---
function showAuthModal() {
  openModal('modal-auth');
}

async function handleAuthLogin(e) {
  e.preventDefault();
  const pwd = document.getElementById('auth-password').value;
  const msgEl = document.getElementById('auth-error-msg');
  msgEl.textContent = '';

  try {
    const res = await fetch(apiUrl('/api/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pwd }),
    });
    if (res.ok) {
      closeModal('modal-auth');
      initApp();
    } else {
      msgEl.className = 'test-result error';
      msgEl.textContent = '密码错误，请重试';
    }
  } catch (err) {
    msgEl.className = 'test-result error';
    msgEl.textContent = '登录失败: ' + err.message;
  }
}

// --- Remote Hosts & LAN Scanner Frontend Module ---

async function fetchRemoteHosts() {
  try {
    const res = await fetch(apiUrl('/api/remote/hosts'));
    if (res.ok) {
      const data = await res.json();
      state.hosts = Array.isArray(data) ? data : (data.hosts || []);
      // If current selected host is a remote host ID that no longer exists, fall back to localhost
      if (state.currentHostId && state.currentHostId !== 'localhost' && !state.currentHostId.startsWith('lan:')) {
        const stillExists = state.hosts.some(h => h.id === state.currentHostId);
        if (!stillExists) {
          if (state.hostPortsCache[state.currentHostId]) delete state.hostPortsCache[state.currentHostId];
          state.currentHostId = 'localhost';
          fetchPorts();
        }
      }
      updateHostSelectDropdown();
    }
  } catch (err) {
    console.error('Fetch remote hosts error:', err);
  }
}

let lanPollTimer = null;
async function fetchLANHosts() {
  try {
    const res = await fetch(apiUrl('/api/remote/lan-hosts'));
    if (res.ok) {
      const data = await res.json();
      state.lanScanning = !!data.scanning;
      state.lanHosts = Array.isArray(data.hosts) ? data.hosts : [];
      updateHostSelectDropdown();
      if (state.lanScanning) {
        if (lanPollTimer) clearTimeout(lanPollTimer);
        lanPollTimer = setTimeout(fetchLANHosts, 1500);
      }
    }
  } catch (err) {
    console.error('Fetch LAN hosts error:', err);
  }
}

function updateHostSelectDropdown() {
  const currentVal = state.currentHostId || 'localhost';
  const hostsList = Array.isArray(state.hosts) ? state.hosts : [];
  const lanList = Array.isArray(state.lanHosts) ? state.lanHosts : [];

  // 1. Update host name badge in Header Nav tab
  const nameEl = document.getElementById('current-host-name');
  if (nameEl) {
    let displayName = '本机';
    if (currentVal.startsWith('lan:')) {
      displayName = currentVal.slice(4);
    } else if (currentVal !== 'localhost') {
      const h = hostsList.find(x => x.id === currentVal);
      displayName = h ? (h.name || h.host) : currentVal;
    }
    nameEl.textContent = displayName;
  }

  // 2. Update toolbar config button text: "添加主机" when localhost, "配置" otherwise
  const btnToolbarConfig = document.getElementById('btn-toolbar-host-config');
  if (btnToolbarConfig) {
    const isLocal = !currentVal || currentVal === 'localhost';
    btnToolbarConfig.textContent = isLocal ? '添加主机' : '配置';
    btnToolbarConfig.title = isLocal ? '添加主机' : '配置主机';
  }

  // 3. Render custom dropdown popover menu
  const menu = document.getElementById('nav-host-menu');
  if (!menu) return;

  let html = '';

  // Localhost option
  const isLocalSel = currentVal === 'localhost';
  html += `
    <div class="host-menu-item${isLocalSel ? ' active' : ''}" data-host-id="localhost">
      <span class="host-item-title">本机 (127.0.0.1)</span>
    </div>`;

  // Configured remote hosts
  if (hostsList.length > 0) {
    html += '<div class="host-menu-group-title">已配置主机</div>';
    for (const h of hostsList) {
      const hasCreds = !!(h.password || h.private_key);
      let statusText = hasCreds ? 'SSH已配置' : 'SSH未配置';
      let statusClass = hasCreds ? 'status-connected' : 'status-unconfigured';
      if (h.status === 'connected') {
        statusText = 'SSH已连接';
        statusClass = 'status-connected';
      } else if (h.status === 'failed') {
        statusText = 'SSH连接失败';
        statusClass = 'status-failed';
      }
      const titleName = h.name ? `${h.name} (${h.host})` : h.host;
      const isSel = currentVal === h.id ? ' active' : '';
      html += `
        <div class="host-menu-item${isSel}" data-host-id="${escapeHtml(h.id)}">
          <span class="host-item-title" title="${escapeHtml(titleName)}">${escapeHtml(titleName)}</span>
          <span class="host-item-status ${statusClass}">${escapeHtml(statusText)}</span>
        </div>`;
    }
  }

  // LAN discovered hosts (skip those already configured and deduplicate by IP)
  const configuredAddrs = new Set();
  for (const h of hostsList) {
    const raw = (h.host || '').trim().toLowerCase();
    if (raw) configuredAddrs.add(raw);
    const clean = raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').trim();
    if (clean) configuredAddrs.add(clean);
  }
  const seenLAN = new Set();
  const unconfiguredLAN = [];
  for (const lh of lanList) {
    const rawIP = (lh.ip || '').trim().toLowerCase();
    const cleanIP = rawIP.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').trim();
    if (!rawIP || configuredAddrs.has(rawIP) || configuredAddrs.has(cleanIP) || seenLAN.has(rawIP) || seenLAN.has(cleanIP)) continue;
    seenLAN.add(rawIP);
    if (cleanIP) seenLAN.add(cleanIP);
    unconfiguredLAN.push(lh);
  }

  if (unconfiguredLAN.length > 0) {
    html += '<div class="host-menu-group-title">局域网发现</div>';
    for (const lh of unconfiguredLAN) {
      const val = `lan:${lh.ip}`;
      const isSel = currentVal === val ? ' active' : '';
      html += `
        <div class="host-menu-item${isSel}" data-host-id="${escapeHtml(val)}">
          <span class="host-item-title" title="${escapeHtml(lh.ip)}">${escapeHtml(lh.ip)}</span>
          <span class="host-item-status status-unconfigured">SSH未配置</span>
        </div>`;
    }
  }

  if (state.lanScanning) {
    html += `
      <div class="host-menu-item host-menu-scanning">
        <span class="spinner-small" style="margin-right: 4px;"></span>
        <span>正在扫描局域网设备...</span>
      </div>`;
  }

  html += '<div class="host-menu-divider"></div>';
  html += `
    <div class="host-menu-item host-menu-add" data-host-id="__add__">
      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <line x1="12" y1="5" x2="12" y2="19"></line>
        <line x1="5" y1="12" x2="19" y2="12"></line>
      </svg>
      <span>添加主机</span>
    </div>`;

  menu.innerHTML = html;

  // Bind click selection
  menu.querySelectorAll('.host-menu-item[data-host-id]').forEach(item => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      closeHostMenu();
      const val = item.dataset.hostId;
      if (val === '__add__') {
        openHostModal('add');
        return;
      }
      selectHost(val);
    });
  });
}

function selectHost(val) {
  let targetId = val;
  if (val.startsWith('lan:')) {
    const ip = val.slice(4).trim().toLowerCase();
    const existing = (state.hosts || []).find(h => {
      const hAddr = (h.host || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').trim().toLowerCase();
      return hAddr === ip;
    });
    if (existing && existing.id) {
      targetId = existing.id;
    }
  }

  state.currentHostId = targetId;
  const ps = document.getElementById('port-search');
  if (ps) {
    ps.value = '';
  }
  state.portSearch = '';
  updateHostSelectDropdown();
  if (state.currentTab !== 'ports') {
    switchTab('ports');
  } else {
    loadHostPorts(targetId, { force: false, silent: false });
  }
}

async function fetchRemoteHostPorts(hostId, options = {}) {
  return loadHostPorts(hostId, options);
}

function openHostModal(mode, hostData = null) {
  const modal = document.getElementById('modal-host-settings');
  if (!modal) return;

  const titleEl = document.getElementById('host-modal-title');
  const idEl = document.getElementById('host-form-id');
  const nameEl = document.getElementById('host-form-name');
  const addrEl = document.getElementById('host-form-addr');
  const portEl = document.getElementById('host-form-ssh-port');
  const userEl = document.getElementById('host-form-user');
  const passEl = document.getElementById('host-form-password');
  const keyEl = document.getElementById('host-form-key');
  const passPhraseEl = document.getElementById('host-form-passphrase');
  const deleteBtn = document.getElementById('btn-delete-host-confirm');
  const testStatus = document.getElementById('host-test-status');

  if (testStatus) testStatus.textContent = '';

  if (mode === 'edit' && hostData) {
    if (titleEl) titleEl.textContent = '主机设置';
    if (idEl) idEl.value = hostData.id || '';
    if (nameEl) nameEl.value = hostData.name || '';
    if (addrEl) addrEl.value = hostData.host || '';
    if (portEl) portEl.value = hostData.ssh_port || 22;
    if (userEl) userEl.value = hostData.user || 'root';
    if (passEl) passEl.value = hostData.password || '';
    if (keyEl) keyEl.value = hostData.private_key || '';
    if (passPhraseEl) passPhraseEl.value = hostData.passphrase || '';
    if (deleteBtn) deleteBtn.style.display = 'inline-block';
    setHostAuthMode(hostData.auth_type === 'key' ? 'key' : 'password');
  } else {
    if (titleEl) titleEl.textContent = '添加监控主机';
    if (idEl) idEl.value = '';
    if (nameEl) nameEl.value = (hostData && hostData.name) ? hostData.name : '';
    if (addrEl) addrEl.value = (hostData && hostData.host) ? hostData.host : '';
    if (portEl) portEl.value = 22;
    if (userEl) userEl.value = 'root';
    if (passEl) passEl.value = '';
    if (keyEl) keyEl.value = '';
    if (passPhraseEl) passPhraseEl.value = '';
    if (deleteBtn) deleteBtn.style.display = 'none';
    setHostAuthMode('password');
  }

  modal.classList.add('active');
}

function closeHostModal() {
  const modal = document.getElementById('modal-host-settings');
  if (modal) modal.classList.remove('active');
}

function setHostAuthMode(mode) {
  document.querySelectorAll('.host-auth-tab').forEach(t => {
    t.classList.toggle('active', t.dataset.auth === mode);
  });
  const passGroup = document.getElementById('host-auth-password-group');
  const keyGroup = document.getElementById('host-auth-key-group');
  if (passGroup) passGroup.style.display = (mode === 'password') ? 'block' : 'none';
  if (keyGroup) keyGroup.style.display = (mode === 'key') ? 'block' : 'none';
}

function openHostSettingsModal() {
  const currentVal = state.currentHostId;
  if (!currentVal || currentVal === 'localhost') {
    openHostModal('add');
    return;
  }

  if (currentVal.startsWith('lan:')) {
    const ip = currentVal.slice(4);
    const existing = (state.hosts || []).find(h => (h.host || '').trim().toLowerCase() === ip.trim().toLowerCase());
    if (existing) {
      openHostModal('edit', existing);
    } else {
      openHostModal('add', { host: ip, name: '' });
    }
  } else {
    const host = (state.hosts || []).find(h => h.id === currentVal);
    if (host) {
      openHostModal('edit', host);
    } else {
      openHostModal('add');
    }
  }
}

function initHostManagement() {
  updateHostSelectDropdown();

  // Toolbar host config button ("配置")
  const btnToolbarConfig = document.getElementById('btn-toolbar-host-config');
  if (btnToolbarConfig) {
    btnToolbarConfig.addEventListener('click', (e) => {
      e.stopPropagation();
      openHostSettingsModal();
    });
  }

  // Modal close buttons
  document.getElementById('btn-close-host-modal-x')?.addEventListener('click', closeHostModal);
  document.getElementById('btn-cancel-host-modal')?.addEventListener('click', closeHostModal);

  // Auth tabs switching
  document.querySelectorAll('.host-auth-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      setHostAuthMode(tab.dataset.auth);
    });
  });

  // Test connection button
  const btnTest = document.getElementById('btn-test-host-conn');
  if (btnTest) {
    btnTest.addEventListener('click', async () => {
      const statusEl = document.getElementById('host-test-status');
      let host = (document.getElementById('host-form-addr')?.value || '').trim();
      host = host.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim();
      const sshPort = parseInt(document.getElementById('host-form-ssh-port')?.value, 10) || 22;
      const user = (document.getElementById('host-form-user')?.value || 'root').trim();
      const activeTab = document.querySelector('.host-auth-tab.active');
      const authType = activeTab ? activeTab.dataset.auth : 'password';
      const password = document.getElementById('host-form-password')?.value || '';
      const privateKey = document.getElementById('host-form-key')?.value || '';
      const passphrase = document.getElementById('host-form-passphrase')?.value || '';

      if (!host) {
        if (statusEl) {
          statusEl.style.color = 'var(--error)';
          statusEl.textContent = '请输入主机地址';
        }
        return;
      }

      if (statusEl) {
        statusEl.style.color = 'var(--text-muted)';
        statusEl.textContent = '正在测试连接...';
      }

      try {
        const res = await fetch(apiUrl('/api/remote/hosts/test'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            host,
            ssh_port: sshPort,
            user,
            auth_type: authType,
            password,
            private_key: privateKey,
            passphrase
          })
        });
        const data = await res.json();
        if (data.success) {
          if (statusEl) {
            statusEl.style.color = 'var(--success)';
            statusEl.textContent = `连接成功 (${data.latency_ms}ms, ${data.server_version || 'SSH'})`;
          }
        } else {
          if (statusEl) {
            statusEl.style.color = 'var(--error)';
            statusEl.textContent = data.error || '连接失败';
          }
        }
      } catch (err) {
        if (statusEl) {
          statusEl.style.color = 'var(--error)';
          statusEl.textContent = '测试失败: ' + err.message;
        }
      }
    });
  }

  // Save host submit button
  const btnSave = document.getElementById('btn-save-host-submit');
  if (btnSave) {
    btnSave.addEventListener('click', async () => {
      const id = document.getElementById('host-form-id')?.value || '';
      const name = (document.getElementById('host-form-name')?.value || '').trim();
      let host = (document.getElementById('host-form-addr')?.value || '').trim();
      host = host.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim();
      const sshPort = parseInt(document.getElementById('host-form-ssh-port')?.value, 10) || 22;
      const user = (document.getElementById('host-form-user')?.value || 'root').trim();
      const activeTab = document.querySelector('.host-auth-tab.active');
      const authType = activeTab ? activeTab.dataset.auth : 'password';
      const password = document.getElementById('host-form-password')?.value || '';
      const privateKey = document.getElementById('host-form-key')?.value || '';
      const passphrase = document.getElementById('host-form-passphrase')?.value || '';

      if (!host) {
        showToast('请输入主机地址', 'warn');
        document.getElementById('host-form-addr')?.focus();
        return;
      }

      if (host.toLowerCase() === 'localhost' || host === '127.0.0.1') {
        showToast('不能添加本机地址 (127.0.0.1) 作为远程主机', 'warn');
        return;
      }

      // Address uniqueness check: prevent duplicate hosts
      const isDup = (state.hosts || []).some(h => h.id !== id && (h.host || '').trim().toLowerCase() === host.toLowerCase());
      if (isDup) {
        showToast('该主机地址已存在，不能重复添加相同地址的主机', 'error');
        return;
      }

      try {
        const res = await fetch(apiUrl('/api/remote/hosts'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id,
            name,
            host,
            ssh_port: sshPort,
            user,
            auth_type: authType,
            password,
            private_key: privateKey,
            passphrase
          })
        });
        if (!res.ok) {
          const errData = await res.json();
          showToast(errData.error || '保存主机失败', 'error');
          return;
        }
        const saved = await res.json();
        closeHostModal();

        // Invalidate all cached ports for this host so old TCP probed ports (needs_ssh: true) are purged
        const cleanHost = (host || '').trim().toLowerCase();
        if (saved && saved.id) delete state.hostPortsCache[saved.id];
        delete state.hostPortsCache[`lan:${cleanHost}`];
        delete state.hostPortsCache[`lan:${host}`];
        delete state.hostPortsCache[cleanHost];
        delete state.hostPortsCache[host];
        if (id) delete state.hostPortsCache[id];

        if (saved && saved.deleted) {
          showToast(`已重置主机 ${host} 为未配置状态`, 'info');
          state.currentHostId = `lan:${host}`;
        } else {
          showToast(`已成功保存主机 ${saved.name || saved.host}`, 'success');
          state.currentHostId = saved.id;
        }

        await fetchRemoteHosts();
        await fetchLANHosts();
        updateHostSelectDropdown();

        // Force reload ports over SSH (force: true so it doesn't hit stale cache)
        await loadHostPorts(state.currentHostId, { force: true, silent: false });

        // Re-sync hosts list in case backend updated connection status
        await fetchRemoteHosts();
        updateHostSelectDropdown();
      } catch (err) {
        showToast('保存失败: ' + err.message, 'error');
      }
    });
  }

  // Delete host button
  const btnDelete = document.getElementById('btn-delete-host-confirm');
  if (btnDelete) {
    btnDelete.addEventListener('click', async () => {
      const id = document.getElementById('host-form-id')?.value || '';
      if (!id) return;
      if (!confirm('确定要删除此主机吗？已创建的关联桌面图标不会受影响。')) return;

      try {
        const res = await fetch(apiUrl(`/api/remote/hosts/${encodeURIComponent(id)}`), {
          method: 'DELETE'
        });
        if (res.ok) {
          showToast('已删除主机', 'info');
          closeHostModal();
          if (state.hostPortsCache[id]) delete state.hostPortsCache[id];
          state.currentHostId = 'localhost';
          await fetchRemoteHosts();
          await fetchLANHosts();
          updateHostSelectDropdown();
          fetchPorts();
        } else {
          showToast('删除主机失败', 'error');
        }
      } catch (err) {
        showToast('删除异常: ' + err.message, 'error');
      }
    });
  }
}

// --- Initialization ---
function initApp() {
  initNavigation();
  initModals();
  initTableAutoWrapObservers();

  // Custom Dropdown filters in Ports tab (Docker/系统, TCP/UDP)
  initFilterDropdowns();

  // Host Selector & Settings Modal
  initHostManagement();

  // Export desktop items button
  const btnExportDesktop = document.getElementById('btn-export-desktop');
  if (btnExportDesktop) {
    btnExportDesktop.addEventListener('click', () => {
      handleExportDesktopItems();
    });
  }

  // Search input in Ports tab
  const portSearch = document.getElementById('port-search');
  if (portSearch) {
    portSearch.addEventListener('input', (e) => {
      state.portSearch = e.target.value;
      renderPortsTable();
    });
  }

  // Search input in Desktop tab
  const desktopSearch = document.getElementById('desktop-search');
  if (desktopSearch) {
    desktopSearch.addEventListener('input', (e) => {
      state.desktopSearch = e.target.value;
      renderDesktopTable();
    });
  }

  // Search input in Process tab
  const procSearch = document.getElementById('proc-search');
  if (procSearch) {
    procSearch.addEventListener('input', (e) => {
      state.procSearch = e.target.value;
      renderProcessesTable();
    });
  }

  // Process table sort header initialization
  initProcTableSort();

  // Toolbar Refresh Buttons
  const btnRefreshPorts = document.getElementById('btn-refresh-ports');
  if (btnRefreshPorts) {
    btnRefreshPorts.addEventListener('click', () => {
      fetchPorts({ force: true, silent: false });
      fetchLANHosts();
    });
  }

  const btnRefreshDesktop = document.getElementById('btn-refresh-desktop');
  if (btnRefreshDesktop) {
    btnRefreshDesktop.addEventListener('click', () => {
      fetchDesktopItems();
      fetchWatchcowItems();
    });
  }

  const btnCleanAllDesktop = document.getElementById('btn-clean-all-desktop');
  if (btnCleanAllDesktop) {
    btnCleanAllDesktop.addEventListener('click', async () => {
      const count = (state.desktopItems || []).length;
      const confirmMsg = count > 0
        ? `确定要一键清空全部 ${count} 个桌面图标吗？\n\n此操作将注销并移除飞牛系统中所有由本程序注册的桌面应用，彻底释放系统端口接管。`
        : '确定要执行一键清空吗？\n\n此操作将扫描并注销飞牛系统中所有由本程序注册的桌面快捷方式，彻底释放端口接管并恢复系统环境。';
      if (!confirm(confirmMsg)) {
        return;
      }
      btnCleanAllDesktop.disabled = true;
      btnCleanAllDesktop.textContent = '清空中...';
      try {
        const res = await fetch(apiUrl('/api/desktop/clear-all'), { method: 'POST' });
        if (res.status === 401) {
          showAuthModal();
          return;
        }
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          showToast(`已成功清空 ${data.cleaned_count || 0} 个桌面图标并释放接管`, 'success');
          state.desktopItems = [];
          updateDesktopCountBadge();
          renderDesktopTable();
          renderPortsTable();
          fetchDesktopItems();
          fetchWatchcowItems();
        } else {
          const errData = await res.json().catch(() => ({}));
          showToast('清空失败: ' + (errData.error || res.statusText), 'error');
        }
      } catch (e) {
        showToast('清空异常: ' + e.message, 'error');
      } finally {
        btnCleanAllDesktop.disabled = false;
        btnCleanAllDesktop.textContent = '一键清空';
      }
    });
  }

  const btnRefreshProcs = document.getElementById('btn-refresh-procs');
  if (btnRefreshProcs) {
    btnRefreshProcs.addEventListener('click', () => {
      fetchProcesses();
    });
  }

  // Sink settings modal listeners
  const btnOpenSink = document.getElementById('btn-open-sink-modal');
  const sinkInput = document.getElementById('sink-rules-input');
  const btnResetSink = document.getElementById('btn-reset-sink-rules');
  const btnSaveSink = document.getElementById('btn-save-sink-rules');
  const btnCancelSink = document.getElementById('btn-cancel-sink-modal');
  const btnCloseSink = document.getElementById('btn-close-sink-modal');
  const modalSink = document.getElementById('modal-sink-settings');

  function isSinkRulesDirty() {
    if (!sinkInput) return false;
    return sinkInput.value.trim() !== (state.initialSinkText || '').trim();
  }

  function tryCloseSinkModal() {
    if (isSinkRulesDirty()) {
      if (!confirm('置底规则已修改但尚未保存，确定要放弃修改并关闭吗？')) {
        return false;
      }
    }
    closeModal('modal-sink-settings');
    return true;
  }

  if (btnOpenSink) {
    btnOpenSink.addEventListener('click', () => {
      const rules = getSinkRules();
      if (sinkInput) {
        sinkInput.value = rules.join('\n');
        state.initialSinkText = sinkInput.value;
      }
      openModal('modal-sink-settings');
    });
  }

  if (btnResetSink) {
    btnResetSink.addEventListener('click', () => {
      if (sinkInput) {
        sinkInput.value = DEFAULT_SINK_RULES.join('\n');
      }
    });
  }

  if (btnCancelSink) {
    btnCancelSink.addEventListener('click', () => {
      tryCloseSinkModal();
    });
  }

  if (btnCloseSink) {
    btnCloseSink.addEventListener('click', () => {
      tryCloseSinkModal();
    });
  }

  if (modalSink) {
    modalSink.addEventListener('click', (e) => {
      if (e.target === modalSink) {
        tryCloseSinkModal();
      }
    });
  }

  if (btnSaveSink) {
    btnSaveSink.addEventListener('click', () => {
      const lines = (sinkInput ? sinkInput.value : '')
        .split('\n')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean);
      saveSinkRules(lines);
      state.initialSinkText = (sinkInput ? sinkInput.value : '');
      closeModal('modal-sink-settings');
      renderPortsTable();
      showToast('置底规则已保存', 'success');
    });
  }

  // Unsaved settings page exit confirmation
  window.addEventListener('beforeunload', (e) => {
    if (state.isSettingsDirty) {
      e.preventDefault();
      e.returnValue = '设置有未保存的修改，确定要离开吗？';
      return e.returnValue;
    }
  });

  // Minimal mode toggle in Ports tab (default: enabled)
  const toggleMinimal = document.getElementById('toggle-minimal-mode');
  const portsTable = document.getElementById('ports-table');
  if (toggleMinimal && portsTable) {
    const saved = localStorage.getItem('fn_ports_minimal_mode');
    const isMinimal = saved !== null ? saved === 'true' : true;
    toggleMinimal.checked = isMinimal;
    portsTable.classList.toggle('minimal-mode', isMinimal);

    toggleMinimal.addEventListener('change', () => {
      const active = toggleMinimal.checked;
      portsTable.classList.toggle('minimal-mode', active);
      localStorage.setItem('fn_ports_minimal_mode', active);
      adjustTableWrapping(portsTable);
    });
    adjustTableWrapping(portsTable);
  }

  const btnCheckUpdate = document.getElementById('btn-check-update');
  if (btnCheckUpdate) {
    btnCheckUpdate.addEventListener('click', () => {
      if (updateCheckResult && updateCheckResult.has_update) {
        startSelfUpdate();
      } else {
        checkAppUpdate(true, false);
      }
    });
  }

  const btnStartSelfUpdate = document.getElementById('btn-start-self-update');
  if (btnStartSelfUpdate) {
    btnStartSelfUpdate.addEventListener('click', () => {
      startSelfUpdate();
    });
  }

  const btnCancelSelfUpdate = document.getElementById('btn-self-update-cancel');
  if (btnCancelSelfUpdate) {
    btnCancelSelfUpdate.addEventListener('click', () => {
      cancelSelfUpdate();
    });
  }

  const btnCloseSelfUpdateX = document.getElementById('btn-close-self-update-x');
  if (btnCloseSelfUpdateX) {
    btnCloseSelfUpdateX.addEventListener('click', () => {
      if (isUpdating && lastSelfUpdateState === 'downloading') {
        cancelSelfUpdate();
      } else if (!isUpdating || lastSelfUpdateState === 'error') {
        closeModal('modal-self-update');
      }
    });
  }

  const btnCloseSelfUpdate = document.getElementById('btn-self-update-close');
  if (btnCloseSelfUpdate) {
    btnCloseSelfUpdate.addEventListener('click', () => {
      closeModal('modal-self-update');
    });
  }

  const btnRetrySelfUpdate = document.getElementById('btn-self-update-retry');
  if (btnRetrySelfUpdate) {
    btnRetrySelfUpdate.addEventListener('click', () => {
      startSelfUpdate();
    });
  }

  const versionBadge = document.getElementById('version-status-badge');
  if (versionBadge) {
    versionBadge.setAttribute('role', 'button');
    versionBadge.setAttribute('tabindex', '0');
    const triggerManualCheck = () => {
      checkAppUpdate(true, false);
    };
    versionBadge.addEventListener('click', triggerManualCheck);
    versionBadge.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        triggerManualCheck();
      }
    });
  }

  fetchPorts();
  fetchDesktopItems();
  fetchHost();
  fetchRemoteHosts();
  fetchLANHosts();
  initEventSource();
  initLogViewer();

  // Automatically check for updates after 2 seconds
  setTimeout(() => {
    checkAppUpdate(false);
  }, 2000);
}

// --- System Logs Viewer (Streaming & Paginated) ---
function applyLogFiltersAndRender(isAutoPoll = false) {
  const body = document.getElementById('terminal-log-body');
  if (!body) return;

  const source = (state.logSource || 'ALL').toLowerCase();
  const level = (state.logLevel || 'ALL').toLowerCase();
  const search = (state.logSearch || '').toLowerCase().trim();

  let filtered = (state.allFetchedLogs || []).filter(item => {
    const raw = (item.raw || item.message || '').toLowerCase();
    return !raw.includes('resizeobserver');
  });

  // Filter by source if data contains entries from multiple sources
  if (source !== 'all' && source !== '') {
    filtered = filtered.filter(item => {
      const s = (item.source || 'app').toLowerCase();
      return s === source;
    });
  }

  // Filter by level
  if (level !== 'all' && level !== '') {
    filtered = filtered.filter(item => {
      const l = (item.level || 'info').toLowerCase();
      return l === level;
    });
  }

  // Filter by search keyword
  if (search) {
    filtered = filtered.filter(item => {
      const msg = (item.message || '').toLowerCase();
      const raw = (item.raw || '').toLowerCase();
      return msg.includes(search) || raw.includes(search);
    });
  }

  state.logs = filtered;
  renderLogs(isAutoPoll);
}

function initLogViewer() {
  const sourceBtns = document.querySelectorAll('#log-source-segments .segment-btn, #log-source-chips .chip');
  sourceBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      sourceBtns.forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      const newSource = btn.dataset.logSource || 'ALL';
      if (state.logSource !== newSource) {
        state.logSource = newSource;
        state.logPage = 1;
        applyLogFiltersAndRender(false);
        fetchLogs(false);
      }
    });
  });

  const levelBtns = document.querySelectorAll('#log-level-segments .segment-btn, #log-level-chips .chip');
  levelBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      levelBtns.forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      const newLevel = btn.dataset.logLevel || 'ALL';
      if (state.logLevel !== newLevel) {
        state.logLevel = newLevel;
        state.logPage = 1;
        applyLogFiltersAndRender(false);
      }
    });
  });

  const searchInput = document.getElementById('log-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.logSearch = e.target.value.trim();
      state.logPage = 1;
      applyLogFiltersAndRender(false);
    });
  }

  const btnRefresh = document.getElementById('btn-refresh-logs');
  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => {
      fetchLogs(false);
    });
  }

  const btnDownload = document.getElementById('btn-download-logs');
  if (btnDownload) {
    btnDownload.addEventListener('click', () => {
      downloadLogFile();
    });
  }

  const btnSubmitIssue = document.getElementById('btn-submit-github-issue');
  if (btnSubmitIssue) {
    btnSubmitIssue.addEventListener('click', () => {
      openSubmitGitHubIssue();
    });
  }

  const pageSelect = document.getElementById('log-page-select');
  if (pageSelect) {
    pageSelect.addEventListener('change', (e) => {
      state.logPage = parseInt(e.target.value, 10) || 1;
      renderLogs();
      const body = document.getElementById('terminal-log-body');
      if (body) body.scrollTop = 0;
    });
  }

  const pageSizeInput = document.getElementById('log-page-size');
  if (pageSizeInput) {
    const handlePageSizeChange = (valStr) => {
      let val = parseInt(valStr, 10);
      if (isNaN(val) || val < 20) val = 20;
      if (val > 1000) val = 1000;
      pageSizeInput.value = val;
      if (state.logPageSize !== val) {
        state.logPageSize = val;
        state.logPage = 1;
        renderLogs();
        const body = document.getElementById('terminal-log-body');
        if (body) body.scrollTop = 0;
      }
    };

    pageSizeInput.addEventListener('change', (e) => {
      handlePageSizeChange(e.target.value);
    });
    pageSizeInput.addEventListener('blur', (e) => {
      handlePageSizeChange(e.target.value);
    });
    pageSizeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        handlePageSizeChange(e.target.value);
        pageSizeInput.blur();
      }
    });
  }
}

let isFetchingLogs = false;

async function fetchLogs(isAutoPoll = false) {
  if (isFetchingLogs && isAutoPoll) return;
  isFetchingLogs = true;

  try {
    const source = state.logSource || 'ALL';
    // Always fetch level=all so all levels are cached in memory for instant 0ms switching
    const url = apiUrl(`/api/logs?source=${encodeURIComponent(source)}&level=all&limit=5000`);

    const res = await fetch(url);
    if (res.status === 401) return showAuthModal();
    if (res.ok) {
      const data = await res.json();
      state.allFetchedLogs = data.lines || [];
      applyLogFiltersAndRender(isAutoPoll);
    }
  } catch (err) {
    console.error('Fetch logs error:', err);
  } finally {
    isFetchingLogs = false;
  }
}

function renderLogs(isAutoPoll = false) {
  const body = document.getElementById('terminal-log-body');
  if (!body) return;

  const totalCount = state.logs ? state.logs.length : 0;
  const pageSize = state.logPageSize || 200;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  if (state.logPage > totalPages) {
    state.logPage = totalPages;
  }
  if (state.logPage < 1) {
    state.logPage = 1;
  }

  const totalPagesEl = document.getElementById('log-total-pages');
  if (totalPagesEl) {
    totalPagesEl.textContent = totalPages;
  }

  // Update page select dropdown
  const pageSelect = document.getElementById('log-page-select');
  if (pageSelect) {
    const currentSelected = String(state.logPage);
    if (pageSelect.options.length !== totalPages || pageSelect.value !== currentSelected) {
      pageSelect.innerHTML = '';
      for (let p = 1; p <= totalPages; p++) {
        const opt = document.createElement('option');
        opt.value = p;
        opt.textContent = p;
        if (p === state.logPage) {
          opt.selected = true;
        }
        pageSelect.appendChild(opt);
      }
    }
  }

  if (!state.logs || totalCount === 0) {
    body.innerHTML = '<div class="log-empty-state">暂无日志记录</div>';
    return;
  }

  const startIndex = (state.logPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalCount);
  const pagedLogs = state.logs.slice(startIndex, endIndex);

  const html = pagedLogs.map((entry, idx) => {
    const lineNum = startIndex + idx + 1;
    const level = (entry.level || 'info').toLowerCase();
    const source = (entry.source || 'app').toLowerCase();
    const sourceNameMap = {
      app: 'run',
      lifecycle: 'install'
    };
    const sourceLabel = sourceNameMap[source] || source;
    const badgeClass = `log-badge-${level}`;
    const sourceClass = `log-source-${source}`;
    let timeStr = entry.timestamp || '';
    if (timeStr.includes('.')) {
      timeStr = timeStr.split('.')[0];
    }
    return `<div class="log-line">
      <span class="log-num">${lineNum}</span>
      <span class="log-time">${escapeHtml(timeStr)}</span>
      <span class="log-source-tag ${sourceClass}">${escapeHtml(sourceLabel)}</span>
      <span class="log-badge ${badgeClass}">${escapeHtml(level)}</span>
      <span class="log-text">${escapeHtml(entry.message || entry.raw)}</span>
    </div>`;
  }).join('');

  body.innerHTML = html;

  if (!isAutoPoll) {
    body.scrollTop = 0;
  }
}

function downloadLogFile() {
  const source = state.logSource || 'app';
  window.open(apiUrl(`/api/logs/download?source=${encodeURIComponent(source)}`), '_blank');
}

// --- Toast Notifications System ---
function showToast(message, type = 'info', duration = 3500) {
  const container = document.getElementById('toast-container');
  if (!container) {
    alert(message);
    return;
  }
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `<span class="toast-message">${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 300);
  }, duration);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
