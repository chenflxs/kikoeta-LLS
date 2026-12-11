(function () {
'use strict';

const { request, storage } = window.LLS;
const AUTO_KEY = 'lls-auto-update-check';
const link = document.getElementById('update-available');
const button = document.getElementById('check-updates');
const autoCheck = document.getElementById('auto-check-updates');
const status = document.getElementById('update-status');
const versionElement = document.getElementById('current-version');

let autoEnabled = storage.get(AUTO_KEY) !== 'false';
let initialized = false;
let pending = null;
if (autoCheck) autoCheck.checked = autoEnabled;

const MESSAGES = {
  timeout: '连接 GitHub 超时，请稍后重试。',
  rate_limited: 'GitHub 请求受限，请稍后重试。',
  invalid_release: '发布版本信息无效，请稍后重试。',
  check_failed: '无法连接 GitHub，请稍后重试。',
  unauthorized: '登录已失效，请重新登录。',
};

function render(result) {
  if (versionElement) versionElement.textContent = result.currentVersion;
  for (const element of [link, document.getElementById('update-release')]) {
    if (!element) continue;
    element.hidden = !result.updateAvailable;
    if (result.updateAvailable) element.href = result.releaseUrl;
  }
  if (link && result.updateAvailable) link.textContent = `新版本 ${result.latestVersion}`;
  if (!status) return;
  status.textContent = result.error
    ? MESSAGES[result.error] || '检查更新失败，请稍后重试。'
    : result.updateAvailable
      ? `发现新版本 ${result.latestVersion}`
      : result.latestVersion ? '当前已是最新版本' : '暂无正式发布版本';
}

function check(force = false) {
  if (pending) return pending;
  if (button) {
    button.disabled = true;
    button.textContent = '正在检查…';
  }
  if (status) status.textContent = '正在检查更新…';
  pending = request(force ? 'updates?force=1' : 'updates')
    .then(render)
    .catch((error) => {
      if (status) render({ currentVersion: versionElement?.textContent || '', error: error.message });
    })
    .finally(() => {
      pending = null;
      if (button) {
        button.disabled = false;
        button.textContent = '检查更新';
      }
    });
  return pending;
}

button?.addEventListener('click', () => check(true));

autoCheck?.addEventListener('change', () => {
  autoEnabled = autoCheck.checked;
  storage.set(AUTO_KEY, String(autoEnabled));
  if (initialized && autoEnabled) check();
  else if (status && !pending) status.textContent = '自动检查已关闭';
});

function initialize(version) {
  if (initialized) return;
  initialized = true;
  if (versionElement) versionElement.textContent = version;
  if (button) button.disabled = false;
  if (autoEnabled) check();
  else if (status) status.textContent = '自动检查已关闭';
}

window.LLSUpdates = { initialize };
})();
