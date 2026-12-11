(function () {
'use strict';

const $ = (id) => document.getElementById(id);
const message = $('message');

/* ---------- Storage ---------- */
const storage = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* Storage may be unavailable. */ } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* Storage may be unavailable. */ } },
  sessionGet(key) { try { return sessionStorage.getItem(key); } catch { return null; } },
  sessionSet(key, value) { try { sessionStorage.setItem(key, value); } catch { /* Storage may be unavailable. */ } },
  sessionRemove(key) { try { sessionStorage.removeItem(key); } catch { /* Storage may be unavailable. */ } },
};

/* ---------- Notice ---------- */
let noticeTimer;
let noticeExitTimer;
function clearNotice() {
  if (!message) return;
  clearTimeout(noticeTimer);
  clearTimeout(noticeExitTimer);
  message.textContent = '';
  message.removeAttribute('data-tone');
  message.classList.remove('notice-leaving');
}

function notice(value, tone = 'info') {
  if (!message) return;
  clearTimeout(noticeTimer);
  clearTimeout(noticeExitTimer);
  message.classList.remove('notice-leaving');
  if (!value) {
    message.textContent = '';
    message.removeAttribute('data-tone');
    return;
  }
  message.dataset.tone = tone;
  message.textContent = value;
  const duration = tone === 'error' ? 4200 : 2800;
  noticeTimer = setTimeout(() => {
    message.classList.add('notice-leaving');
    noticeExitTimer = setTimeout(() => {
      message.textContent = '';
      message.removeAttribute('data-tone');
      message.classList.remove('notice-leaving');
    }, 200);
  }, duration);
}

message?.addEventListener('click', clearNotice);

/* ---------- Theme ---------- */
const THEME_KEY = 'lls-theme';
const themeToggle = $('theme-toggle');
const preferenceForm = $('preferences-form');
const themeMeta = document.querySelector('meta[name="theme-color"]');

const REDUCED_MOTION = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const REVEAL_DURATION_MS = 450;
const REVEAL_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';

function setTheme(theme) {
  const value = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = value;
  if (themeMeta) themeMeta.setAttribute('content', value === 'dark' ? '#0b0e15' : '#f2f5fb');
  if (themeToggle) {
    themeToggle.textContent = value === 'dark' ? '☀' : '☾';
    themeToggle.setAttribute('aria-label', value === 'dark' ? '切换到浅色主题' : '切换到深色主题');
    themeToggle.title = value === 'dark' ? '切换到浅色主题' : '切换到深色主题';
  }
  if (preferenceForm?.elements.theme) preferenceForm.elements.theme.value = value;
}

function switchTheme(theme, originElement = null) {
  const next = theme === 'dark' ? 'dark' : 'light';
  if (document.documentElement.dataset.theme === next) {
    setTheme(next);
    return;
  }
  if (typeof document.startViewTransition !== 'function' || REDUCED_MOTION()) {
    setTheme(next);
    return;
  }
  let x = window.innerWidth / 2;
  let y = window.innerHeight / 2;
  if (originElement && typeof originElement.getBoundingClientRect === 'function') {
    const rect = originElement.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      x = rect.left + rect.width / 2;
      y = rect.top + rect.height / 2;
    }
  }
  const maxRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y),
  );
  const root = document.documentElement;
  root.classList.add('theme-revealing');
  const transition = document.startViewTransition(() => {
    setTheme(next);
  });
  transition.ready.then(() => {
    root.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${maxRadius}px at ${x}px ${y}px)`] },
      { duration: REVEAL_DURATION_MS, easing: REVEAL_EASING, pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => undefined);
  transition.finished.finally(() => {
    root.classList.remove('theme-revealing');
  });
}

(function initTheme() {
  const saved = storage.get(THEME_KEY);
  const preferred = saved === 'light' || saved === 'dark'
    ? saved
    : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  setTheme(preferred);
  themeToggle?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    switchTheme(next, themeToggle);
    storage.set(THEME_KEY, next);
  });
})();

/* ---------- API ---------- */
let csrfToken = '';

function setCsrf(value) { csrfToken = value || ''; }
function getCsrf() { return csrfToken; }

async function readJson(response) {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error || `HTTP ${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

async function request(route, method = 'GET', data, { signal } = {}) {
  const response = await fetch(`/api/${route}`, {
    method,
    signal,
    headers: {
      Accept: 'application/json',
      ...(data ? { 'Content-Type': 'application/json' } : {}),
      ...(method !== 'GET' && csrfToken ? { 'X-LLS-CSRF': csrfToken } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  return readJson(response);
}

async function ensureSession() {
  try {
    const session = await request('session');
    setCsrf(session.csrf);
    if (session.mustChangePassword) {
      location.replace('/login');
      return null;
    }
    return session;
  } catch (error) {
    if (error.status === 401 || error.message === 'unauthorized') location.replace('/login');
    else notice(`读取登录状态失败：${error.message}`, 'error');
    return null;
  }
}

$('logout')?.addEventListener('click', async () => {
  try { await request('logout', 'POST'); } catch (error) { notice(error.message, 'error'); }
  storage.sessionRemove('lls-current-zip-job');
  location.assign('/login');
});

/* ---------- Animated Select ---------- */
let activeSelectClose = null;

function enhanceSelect(select) {
  if (!select || select.tagName !== 'SELECT' || select.dataset.kSelectEnhanced === '1') return null;
  select.dataset.kSelectEnhanced = '1';

  const wrapper = document.createElement('span');
  const isCompact = select.classList.contains('manage-compact-select') || Boolean(select.closest('.debug-inline-field'));
  wrapper.className = isCompact ? 'k-select k-select--compact' : 'k-select';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'k-select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const ariaLabel = select.getAttribute('aria-label');
  if (ariaLabel) trigger.setAttribute('aria-label', ariaLabel);

  const valueSpan = document.createElement('span');
  valueSpan.className = 'k-select-value';

  const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  chevron.setAttribute('class', 'k-select-chevron');
  chevron.setAttribute('viewBox', '0 0 16 16');
  chevron.setAttribute('aria-hidden', 'true');
  const chevronPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  chevronPath.setAttribute('fill', 'none');
  chevronPath.setAttribute('stroke', 'currentColor');
  chevronPath.setAttribute('stroke-width', '2');
  chevronPath.setAttribute('stroke-linecap', 'round');
  chevronPath.setAttribute('stroke-linejoin', 'round');
  chevronPath.setAttribute('d', 'M4 6l4 4 4-4');
  chevron.append(chevronPath);

  trigger.append(valueSpan, chevron);

  const menu = document.createElement('div');
  menu.className = 'k-select-menu';
  menu.setAttribute('role', 'listbox');
  if (isCompact) menu.dataset.compact = 'true';
  menu.hidden = true;

  select.parentNode.insertBefore(wrapper, select);
  wrapper.append(trigger, select);
  select.classList.add('k-select-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  document.body.append(menu);

  let isOpen = false;
  let activeIndex = -1;
  let closeTimer = null;
  let cleanupTransition = null;

  function optionButtons() {
    return [...menu.querySelectorAll('.k-select-option')];
  }

  function clearPendingClose() {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    if (cleanupTransition) {
      cleanupTransition();
      cleanupTransition = null;
    }
  }

  function syncOptions() {
    menu.textContent = '';
    const options = [...select.options];
    options.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'k-select-option';
      btn.setAttribute('role', 'option');
      btn.dataset.index = String(idx);
      btn.disabled = opt.disabled;
      btn.setAttribute('aria-selected', String(opt.selected));
      const label = document.createElement('span');
      label.textContent = opt.textContent;
      const check = document.createElement('span');
      check.className = 'k-select-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';
      btn.append(label, check);
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (opt.disabled) return;
        selectIndex(idx);
        close({ restoreFocus: true });
      });
      menu.append(btn);
    });
  }

  function syncState() {
    const selectedOpt = select.selectedOptions?.[0] || select.options[select.selectedIndex] || select.options[0];
    valueSpan.textContent = selectedOpt ? selectedOpt.textContent : '';
    trigger.disabled = select.disabled;
    const buttons = optionButtons();
    if (buttons.length !== select.options.length) {
      syncOptions();
    } else {
      buttons.forEach((btn, idx) => {
        const opt = select.options[idx];
        btn.disabled = Boolean(opt?.disabled);
        btn.setAttribute('aria-selected', String(idx === select.selectedIndex));
      });
    }
  }

  function setActiveIndex(next) {
    const buttons = optionButtons();
    if (!buttons.length) {
      activeIndex = -1;
      return;
    }
    const clamped = Math.max(0, Math.min(next, buttons.length - 1));
    activeIndex = clamped;
    buttons.forEach((btn, idx) => btn.classList.toggle('is-active', idx === clamped));
    buttons[clamped]?.scrollIntoView({ block: 'nearest' });
  }

  function moveActive(step) {
    const buttons = optionButtons();
    if (!buttons.length) return;
    let idx = activeIndex;
    for (let i = 0; i < buttons.length; i++) {
      idx = (idx + step + buttons.length) % buttons.length;
      if (!buttons[idx].disabled) {
        setActiveIndex(idx);
        return;
      }
    }
  }

  function selectIndex(idx) {
    if (idx < 0 || idx >= select.options.length) return;
    const changed = select.selectedIndex !== idx;
    nativeSelectedIndexDesc.set.call(select, idx);
    syncState();
    if (changed) {
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function positionMenu() {
    const rect = trigger.getBoundingClientRect();
    menu.style.minWidth = `${Math.max(rect.width, isCompact ? 120 : 160)}px`;
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const menuHeight = menu.offsetHeight || 160;
    const openUpward = spaceBelow < menuHeight && spaceAbove > spaceBelow;
    menu.dataset.placement = openUpward ? 'top' : 'bottom';
    const top = openUpward
      ? Math.max(8, rect.top - 6 - menuHeight)
      : Math.min(window.innerHeight - menuHeight - 8, rect.bottom + 6);
    const menuWidth = Math.max(menu.offsetWidth, rect.width);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function open() {
    if (isOpen || select.disabled || !select.options.length) return;
    if (activeSelectClose && activeSelectClose !== close) {
      activeSelectClose({ restoreFocus: false });
    }
    clearPendingClose();
    syncState();
    isOpen = true;
    activeSelectClose = close;
    trigger.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    positionMenu();
    setActiveIndex(Math.max(0, select.selectedIndex));
    void menu.offsetWidth;
    menu.classList.add('is-open');
  }

  function close({ restoreFocus = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    if (activeSelectClose === close) activeSelectClose = null;
    trigger.setAttribute('aria-expanded', 'false');
    menu.classList.remove('is-open');
    if (restoreFocus) trigger.focus();

    const finish = () => {
      clearPendingClose();
      if (!isOpen) menu.hidden = true;
    };
    if (REDUCED_MOTION()) {
      finish();
      return;
    }
    const onEnd = (event) => {
      if (event.target === menu && (event.propertyName === 'opacity' || event.propertyName === 'transform')) {
        finish();
      }
    };
    menu.addEventListener('transitionend', onEnd);
    cleanupTransition = () => menu.removeEventListener('transitionend', onEnd);
    closeTimer = setTimeout(finish, 160);
  }

  const nativeValueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const nativeSelectedIndexDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
  const nativeDisabledDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'disabled');

  Object.defineProperty(select, 'value', {
    configurable: true,
    get() { return nativeValueDesc.get.call(this); },
    set(val) {
      nativeValueDesc.set.call(this, val);
      syncState();
    },
  });
  Object.defineProperty(select, 'selectedIndex', {
    configurable: true,
    get() { return nativeSelectedIndexDesc.get.call(this); },
    set(val) {
      nativeSelectedIndexDesc.set.call(this, val);
      syncState();
    },
  });
  Object.defineProperty(select, 'disabled', {
    configurable: true,
    get() { return nativeDisabledDesc.get.call(this); },
    set(val) {
      nativeDisabledDesc.set.call(this, val);
      syncState();
    },
  });

  trigger.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (isOpen) close();
    else open();
  });

  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!isOpen) open();
      else moveActive(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) open();
      else moveActive(-1);
    } else if (event.key === 'Home' && isOpen) {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End' && isOpen) {
      event.preventDefault();
      setActiveIndex(optionButtons().length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!isOpen) {
        open();
      } else if (activeIndex >= 0) {
        selectIndex(activeIndex);
        close({ restoreFocus: true });
      }
    } else if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      close({ restoreFocus: true });
    } else if (event.key === 'Tab' && isOpen) {
      close({ restoreFocus: false });
    }
  });

  document.addEventListener('click', (event) => {
    if (isOpen && !wrapper.contains(event.target) && !menu.contains(event.target)) {
      close({ restoreFocus: false });
    }
  });
  window.addEventListener('resize', () => { if (isOpen) close({ restoreFocus: false }); });
  window.addEventListener('scroll', (event) => {
    if (isOpen && event.target !== menu && !menu.contains(event.target)) {
      close({ restoreFocus: false });
    }
  }, true);

  select.addEventListener('change', syncState);
  select.form?.addEventListener('reset', () => queueMicrotask(syncState));

  syncOptions();
  syncState();
  return { sync: syncState, open, close };
}

function enhanceSelects(root = document) {
  root.querySelectorAll('select').forEach((select) => enhanceSelect(select));
}

enhanceSelects(document);

window.LLS = {
  $,
  storage,
  notice,
  clearNotice,
  setCsrf,
  getCsrf,
  ensureSession,
  setTheme,
  switchTheme,
  request,
  enhanceSelect,
  enhanceSelects,
};
})();
