(function () {
'use strict';

const { $, storage, request, notice, ensureSession, getCsrf } = window.LLS;

const state = {
  works: [],
  nextCursor: null,
  version: 0,
  loading: false,
  loadingMore: false,
  failed: false,
  uploading: false,
};

const uploadForm = $('upload-form');
const zipForm = $('zip-form');
const searchInput = $('work-search');
const worksList = $('works');
const listStatus = $('list-status');
const visibleCount = $('visible-count');
const sentinel = document.createElement('div');
sentinel.className = 'list-sentinel';
sentinel.setAttribute('aria-hidden', 'true');

let searchTimer;
let zipStatusTimer;
let listController = null;

const BROWSER_ZIP_LIMIT = 256 * 1024 * 1024;
const SERVER_ZIP_LIMIT = 512 * 1024 * 1024;

function isAbortError(error) {
  return error?.name === 'AbortError';
}

/* ---------- Import mode & defaults ---------- */
function setImportMode(mode) {
  uploadForm.hidden = mode !== 'lyrics';
  zipForm.hidden = mode !== 'zip';
  $('import-mode-description').textContent = mode === 'zip' ? '批量导入 ZIP 压缩包' : '上传文件到指定作品';
  for (const [id, active] of [['mode-lyrics', mode === 'lyrics'], ['mode-zip', mode === 'zip']]) {
    const button = $(id);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

$('mode-lyrics').addEventListener('click', () => setImportMode('lyrics'));
$('mode-zip').addEventListener('click', () => setImportMode('zip'));

function readZipDefaults() {
  return {
    conflict: storage.get('lls-zip-conflict') === 'overwrite' ? 'overwrite' : 'skip',
    isAi: storage.get('lls-zip-ai') === 'true',
  };
}

function applyZipDefaults() {
  const defaults = readZipDefaults();
  zipForm.elements.conflict.value = defaults.conflict;
  zipForm.elements.isAi.checked = defaults.isAi;
}

applyZipDefaults();

/* ---------- Works list ---------- */
const observer = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) maybeLoadMore();
    }, { rootMargin: '300px 0px' })
  : null;

function sentinelVisible() {
  const rect = sentinel.getBoundingClientRect();
  const listRect = worksList.getBoundingClientRect();
  const viewportBottom = window.innerHeight || document.documentElement.clientHeight;
  const boundBottom = listRect.height > 0 ? Math.min(viewportBottom, listRect.bottom) : viewportBottom;
  return rect.top <= boundBottom + 300;
}

function maybeLoadMore() {
  if (document.body.dataset.view !== 'library' || state.loading || state.loadingMore || state.failed || !state.nextCursor) return;
  if (sentinelVisible()) loadMore();
}

function watchSentinel() {
  if (observer) {
    observer.disconnect();
    observer.observe(sentinel);
  }
  requestAnimationFrame(maybeLoadMore);
}

async function fetchPage(after = '', signal) {
  const params = new URLSearchParams({ q: searchInput.value.trim() });
  if (after) params.set('after', after);
  return request(`works?${params}`, 'GET', undefined, { signal });
}

function updateStats(page) {
  if (page.workCount !== undefined) $('work-count').textContent = Number(page.workCount).toLocaleString();
  if (page.fileCount !== undefined) $('file-count').textContent = Number(page.fileCount).toLocaleString();
}

function adjustStats(workDelta, fileDelta) {
  const workEl = $('work-count');
  const fileEl = $('file-count');
  const workCount = Number(workEl.textContent.replace(/,/g, ''));
  const fileCount = Number(fileEl.textContent.replace(/,/g, ''));
  if (Number.isFinite(workCount)) workEl.textContent = Math.max(0, workCount + workDelta).toLocaleString();
  if (Number.isFinite(fileCount)) fileEl.textContent = Math.max(0, fileCount + fileDelta).toLocaleString();
}

function showSkeleton(count = 6) {
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const card = document.createElement('div');
    card.className = 'work-skeleton';
    card.setAttribute('aria-hidden', 'true');
    fragment.append(card);
  }
  worksList.replaceChildren(fragment);
}

function emptyState(title, hint, icon) {
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  const iconElement = document.createElement('span');
  iconElement.className = 'empty-icon';
  iconElement.textContent = icon;
  const heading = document.createElement('strong');
  heading.textContent = title;
  const text = document.createElement('p');
  text.textContent = hint;
  empty.append(iconElement, heading, text);
  return empty;
}

function syncWorkSummary(details, work, list) {
  const rows = [...list.querySelectorAll('.file:not(.file-message)')];
  const fileCount = rows.length;
  work.fileCount = fileCount;
  const countEl = details.querySelector('.work-name small');
  if (countEl) countEl.textContent = `${fileCount} 个歌词文件`;

  const hasAi = rows.some((row) => row.querySelector('input[type="checkbox"]')?.checked);
  work.isAi = hasAi;
  const summary = details.querySelector('.work-summary');
  const existingPill = summary?.querySelector('.ai-pill');
  if (hasAi && !existingPill && summary) {
    const badge = document.createElement('span');
    badge.className = 'ai-pill';
    badge.textContent = 'AI 歌词';
    summary.insertBefore(badge, summary.querySelector('.chevron'));
  } else if (!hasAi && existingPill) {
    existingPill.remove();
  }
}

function createWork(work) {
  const details = document.createElement('details');
  details.className = 'work';
  details.dataset.workId = work.workId;

  const summary = document.createElement('summary');
  summary.className = 'work-summary';

  const art = document.createElement('span');
  art.className = 'work-art';
  art.textContent = '♫';
  art.setAttribute('aria-hidden', 'true');

  const name = document.createElement('span');
  name.className = 'work-name';
  const id = document.createElement('strong');
  id.textContent = work.workId;
  const count = document.createElement('small');
  count.textContent = `${work.fileCount} 个歌词文件`;
  name.append(id, count);
  summary.append(art, name);

  if (work.isAi) {
    const badge = document.createElement('span');
    badge.className = 'ai-pill';
    badge.textContent = 'AI 歌词';
    summary.append(badge);
  }

  const chevron = document.createElement('span');
  chevron.className = 'chevron';
  chevron.textContent = '›';
  chevron.setAttribute('aria-hidden', 'true');
  summary.append(chevron);

  details.append(summary);
  details.addEventListener('toggle', () => {
    if (details.open) loadFiles(details, work);
  });
  return details;
}

function appendFileMessage(list, text) {
  const row = document.createElement('div');
  row.className = 'file file-message';
  row.textContent = text;
  list.append(row);
}

function createFileRow(details, list, work, file) {
  const row = document.createElement('div');
  row.className = 'file';

  const name = document.createElement('span');
  name.className = 'file-name';
  const extension = document.createElement('span');
  extension.className = 'extension';
  extension.textContent = file.extension.replace(/^\./, '');
  const pathText = document.createElement('span');
  pathText.textContent = file.relativePath;
  name.append(extension, pathText);
  row.append(name);

  const actions = document.createElement('div');
  actions.className = 'file-actions';

  const aiLabel = document.createElement('label');
  aiLabel.className = 'check';
  const ai = document.createElement('input');
  ai.type = 'checkbox';
  ai.checked = file.isAi;
  ai.addEventListener('change', async () => {
    ai.disabled = true;
    try {
      await request('files/ai', 'PATCH', { workId: work.workId, relativePath: file.relativePath, isAi: ai.checked });
      file.isAi = ai.checked;
      syncWorkSummary(details, work, list);
      notice('AI 标记已保存');
    } catch (error) {
      ai.checked = !ai.checked;
      notice(`保存失败：${error.message}`, 'error');
    } finally {
      ai.disabled = false;
    }
  });
  aiLabel.append(ai, ' AI');

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'danger-button';
  remove.textContent = '删除';
  remove.addEventListener('click', async () => {
    if (!confirm(`删除 ${work.workId}/${file.relativePath}？`)) return;
    remove.disabled = true;
    ai.disabled = true;
    try {
      await request('files', 'DELETE', { workId: work.workId, relativePath: file.relativePath });
      row.remove();
      syncWorkSummary(details, work, list);
      adjustStats(work.fileCount === 0 ? -1 : 0, -1);
      notice('已删除');
      if (work.fileCount === 0) {
        details.remove();
        state.works = state.works.filter((item) => item.workId !== work.workId);
        updateCount();
        if (!state.works.length) renderWorks();
      }
    } catch (error) {
      remove.disabled = false;
      ai.disabled = false;
      notice(`删除失败：${error.message}`, 'error');
    }
  });

  actions.append(aiLabel, remove);
  row.append(actions);
  return row;
}

async function loadFiles(details, work) {
  if (details.dataset.loaded === 'true' || details.dataset.loaded === 'loading') return;
  details.dataset.loaded = 'loading';

  const list = document.createElement('div');
  list.className = 'file-list';
  appendFileMessage(list, '读取中…');
  details.append(list);

  try {
    const { files } = await request(`files?workId=${encodeURIComponent(work.workId)}`);
    list.replaceChildren();
    if (!files.length) appendFileMessage(list, '没有歌词文件');
    else {
      const fragment = document.createDocumentFragment();
      files.forEach((file) => fragment.append(createFileRow(details, list, work, file)));
      list.append(fragment);
    }
    details.dataset.loaded = 'true';
  } catch (error) {
    list.remove();
    details.dataset.loaded = '';
    notice(`读取文件失败：${error.message}`, 'error');
  }
}

function updateCount() {
  visibleCount.textContent = `已显示 ${state.works.length.toLocaleString()} 部作品`;
}

function renderWorks() {
  const openIds = new Set([...worksList.querySelectorAll('details[open]')].map((item) => item.dataset.workId));
  const query = searchInput.value.trim();
  const fragment = document.createDocumentFragment();

  if (!state.works.length) {
    fragment.append(emptyState(
      query ? '没有找到匹配的作品' : '还没有歌词作品',
      query ? '试试其他作品号或文件名。' : '上传歌词后，作品会出现在这里。',
      query ? '⌕' : '♫',
    ));
  } else {
    for (const work of state.works) {
      const details = createWork(work);
      fragment.append(details);
      if (openIds.has(work.workId)) details.open = true;
    }
  }

  fragment.append(sentinel);
  worksList.replaceChildren(fragment);
  updateCount();
  watchSentinel();
}

function appendWorks(works) {
  const fragment = document.createDocumentFragment();
  for (const work of works) fragment.append(createWork(work));
  worksList.insertBefore(fragment, sentinel);
  updateCount();
  watchSentinel();
}

function renderLoadFailure(messageText) {
  listStatus.replaceChildren();
  const span = document.createElement('span');
  span.textContent = `加载失败：${messageText} `;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'retry-button';
  retry.textContent = '重试';
  retry.addEventListener('click', () => {
    state.failed = false;
    loadMore();
  });
  listStatus.append(span, retry);
  listStatus.hidden = false;
}

async function refresh() {
  listController?.abort();
  const controller = new AbortController();
  listController = controller;

  const version = ++state.version;
  state.loading = true;
  state.loadingMore = false;
  state.failed = false;
  state.nextCursor = null;
  listStatus.hidden = true;
  if (!state.works.length) showSkeleton();
  try {
    const page = await fetchPage('', controller.signal);
    if (version !== state.version) return;
    state.works = page.works;
    state.nextCursor = page.nextCursor;
    updateStats(page);
    renderWorks();
  } catch (error) {
    if (isAbortError(error)) return;
    if (version === state.version) {
      state.works = [];
      state.nextCursor = null;
      worksList.replaceChildren(emptyState('读取失败', error.message, '!'), sentinel);
      updateCount();
    }
    throw error;
  } finally {
    if (version === state.version) state.loading = false;
  }
}

function safeRefresh() {
  return refresh().catch((error) => {
    if (!isAbortError(error)) notice(`刷新作品列表失败：${error.message}`, 'error');
  });
}

async function loadMore() {
  const cursor = state.nextCursor;
  if (!cursor || state.loadingMore || state.loading) return;
  const version = state.version;
  const controller = new AbortController();
  listController = controller;

  state.loadingMore = true;
  listStatus.textContent = '正在加载更多作品…';
  listStatus.hidden = false;
  try {
    const page = await fetchPage(cursor, controller.signal);
    if (version !== state.version) return;
    const appendFrom = state.works.length;
    state.works.push(...page.works);
    state.nextCursor = page.nextCursor;
    appendWorks(state.works.slice(appendFrom));
  } catch (error) {
    if (isAbortError(error)) return;
    if (version === state.version) {
      state.failed = true;
      renderLoadFailure(error.message);
    }
  } finally {
    state.loadingMore = false;
    if (version === state.version && !state.failed) listStatus.hidden = true;
    requestAnimationFrame(maybeLoadMore);
  }
}

function resetLoadFailure() {
  if (!state.failed) return;
  state.failed = false;
  listStatus.hidden = true;
  requestAnimationFrame(maybeLoadMore);
}

/* ---------- Search & shortcuts ---------- */
searchInput.addEventListener('input', () => {
  worksList.scrollTop = 0;
  clearTimeout(searchTimer);
  const query = searchInput.value.trim();
  if (query && query.length < 2) {
    listController?.abort();
    state.version++;
    state.loading = false;
    state.loadingMore = false;
    state.failed = false;
    visibleCount.textContent = '请输入至少 2 个字符';
    return;
  }
  visibleCount.textContent = '搜索中…';
  searchTimer = setTimeout(() => {
    refresh().catch((error) => {
      if (!isAbortError(error)) notice(`搜索失败：${error.message}`, 'error');
    });
  }, 300);
});

searchInput.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && searchInput.value) {
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input'));
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
  event.preventDefault();
  searchInput.focus();
  searchInput.select();
});

/* ---------- Single file upload ---------- */
function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

uploadForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const files = [...form.elements.files.files];
  const workId = form.elements.workId.value.trim().toUpperCase();
  const prefix = form.elements.prefix.value.trim().replace(/\/$/, '');
  button.disabled = true;
  state.uploading = true;
  try {
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      if (!file.size || file.size > 8 * 1024 * 1024) throw new Error(`${file.name} 大小不在 1 字节至 8 MiB 之间`);
      const content = await readAsBase64(file);
      notice(`上传 ${index + 1}/${files.length}：${file.name}`);
      await request('files', 'POST', {
        workId,
        relativePath: [prefix, file.webkitRelativePath || file.name].filter(Boolean).join('/'),
        isAi: form.elements.isAi.checked,
        content,
      });
    }
    form.reset();
    notice(`已上传 ${files.length} 个文件`);
    await safeRefresh();
  } catch (error) {
    notice(`上传中断：${error.message}`, 'error');
    await safeRefresh();
  } finally {
    button.disabled = false;
    state.uploading = false;
  }
});

/* ---------- ZIP upload ---------- */
const zipProgress = $('zip-progress');
const zipProgressTitle = $('zip-progress-title');
const zipProgressDetail = $('zip-progress-detail');
const zipProgressBar = $('zip-progress-bar');
const ZIP_STATE_KEY = 'lls-current-zip-job';

function saveZipState(value) {
  storage.sessionSet(ZIP_STATE_KEY, JSON.stringify(value));
}

function readZipState() {
  try { return JSON.parse(storage.sessionGet(ZIP_STATE_KEY) || 'null'); } catch { return null; }
}

function clearZipState() {
  storage.sessionRemove(ZIP_STATE_KEY);
}

function showZipProgress(status, title, detail, percent) {
  zipProgress.hidden = false;
  zipProgress.dataset.state = status;
  zipProgressTitle.textContent = title;
  zipProgressDetail.textContent = detail;
  zipProgressBar.hidden = status === 'error';
  if (percent === undefined) zipProgressBar.removeAttribute('value');
  else zipProgressBar.value = percent;
}

function zipErrorMessage(code) {
  return {
    invalid_zip: 'ZIP 文件损坏或格式不受支持',
    invalid_file: '文件名或文件类型无效',
    zip_limit_exceeded: '压缩包内容超过导入限制',
    body_too_large: '上传数据超过服务器限制',
    work_full: '作品文件数或容量已达上限',
    unauthorized: '登录已失效，请重新登录',
    forbidden: '请求被拒绝，请刷新页面后重试',
    too_many_imports: '同时进行的导入任务过多，请稍后再试',
    upload_interrupted: '上传连接中断',
    request_failed: '服务器处理失败',
  }[code] || code;
}

async function uploadBatch(payload) {
  let response;
  try {
    response = await fetch('/api/import/batch', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-LLS-CSRF': getCsrf(),
      },
      body: payload,
    });
  } catch {
    throw new Error('网络连接中断');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(zipErrorMessage(result?.error || `HTTP ${response.status}`));
  if (!result || !Array.isArray(result.workIds)) throw new Error('服务器返回了无效结果');
  return result;
}

function uploadZip(file, query, onProgress, onProcessing) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/import/zip?${query}`);
    xhr.setRequestHeader('Content-Type', 'application/zip');
    xhr.setRequestHeader('X-LLS-CSRF', getCsrf());
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(Math.min(100, Math.round(event.loaded / event.total * 100)));
    });
    xhr.upload.addEventListener('load', onProcessing);
    xhr.addEventListener('load', () => {
      let result;
      try { result = JSON.parse(xhr.responseText); } catch { /* A proxy may return a non-JSON error. */ }
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(zipErrorMessage(result?.error || `HTTP ${xhr.status}`)));
      if (!result || !Array.isArray(result.workIds)) return reject(new Error('服务器返回了无效结果'));
      resolve(result);
    });
    xhr.addEventListener('error', () => reject(new Error('网络连接中断')));
    xhr.addEventListener('abort', () => reject(new Error('请求已取消')));
    xhr.send(file);
  });
}

async function uploadZipViaServer(file, label, remaining, { conflict, isAi }) {
  const { id } = await request('import/jobs', 'POST');
  saveZipState({ id, label, remaining });
  showZipProgress('uploading', `正在上传 ${label}`, '上传进度 0%', 0);
  const query = new URLSearchParams({ job: id, name: file.name, conflict, ai: String(isAi) });
  return uploadZip(
    file,
    query,
    (percent) => showZipProgress('uploading', `正在上传 ${label}`, `上传进度 ${percent}%`, percent),
    () => showZipProgress('processing', `正在处理 ${label}`, '服务器正在解压、识别作品并写入 SQLite；此阶段无法提供精确百分比。'),
  );
}

async function restoreZipProgress() {
  const saved = readZipState();
  if (!saved) return;
  setImportMode('zip');
  if (!saved.id) {
    showZipProgress(saved.state, saved.title, saved.detail, saved.percent);
    return;
  }
  clearTimeout(zipStatusTimer);
  const update = async () => {
    let job;
    try { job = await request(`import/jobs/${encodeURIComponent(saved.id)}`); }
    catch (error) {
      showZipProgress('error', '无法恢复导入状态', `服务器未找到任务：${error.message}。请重新选择压缩包。`);
      return;
    }
    const label = saved.label || job.name || '压缩包';
    if (job.state === 'uploading') {
      const percent = job.total ? Math.min(100, Math.round(job.received / job.total * 100)) : undefined;
      showZipProgress('uploading', `正在上传 ${label}`, percent === undefined ? '正在接收压缩包' : `已接收 ${percent}%`, percent);
    } else if (job.state === 'processing') {
      showZipProgress('processing', `正在处理 ${label}`, '服务器正在解压、识别作品并写入 SQLite。');
    } else if (job.state === 'success') {
      const result = job.result;
      const remaining = saved.remaining ? `；刷新前未开始的 ${saved.remaining} 个压缩包需要重新选择` : '';
      showZipProgress('success', '导入完成', `${label}：新增 ${result.imported} 个、覆盖 ${result.overwritten} 个、跳过 ${result.skipped} 个歌词文件${remaining}。`, 100);
      saveZipState({ state: 'success', title: '导入完成', detail: zipProgressDetail.textContent, percent: 100 });
      await safeRefresh();
      return;
    } else if (job.state === 'error') {
      showZipProgress('error', '导入中断', `${label}：${zipErrorMessage(job.error)}。请重新选择压缩包。`);
      saveZipState({ state: 'error', title: '导入中断', detail: zipProgressDetail.textContent });
      await safeRefresh();
      return;
    } else {
      showZipProgress('error', '上传未开始', `${label} 的上传在刷新时中断，请重新选择压缩包。`);
      return;
    }
    zipStatusTimer = setTimeout(update, 1000);
  };
  await update();
}

zipForm.elements.archive.addEventListener('change', () => {
  clearTimeout(zipStatusTimer);
  zipProgress.hidden = true;
  clearZipState();
});
zipForm.addEventListener('reset', () => requestAnimationFrame(applyZipDefaults));

zipForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const files = [...form.elements.archive.files];
  if (!files.length) return;

  const controls = [...form.querySelectorAll('input, select, button')];
  const disabled = controls.map((control) => control.disabled);
  const button = form.querySelector('button[type="submit"]');
  const buttonText = button.textContent;
  const conflict = form.elements.conflict.value;
  const isAi = form.elements.isAi.checked;

  controls.forEach((control) => { control.disabled = true; });
  button.textContent = '正在导入…';
  state.uploading = true;
  notice('');
  clearZipState();
  showZipProgress('processing', '准备解压压缩包', `共 ${files.length} 个 ZIP 文件`, 0);

  let imported = 0;
  let overwritten = 0;
  let skipped = 0;
  let ignored = 0;
  const workIds = new Set();

  try {
    for (const [index, file] of files.entries()) {
      if (!/\.zip$/i.test(file.name) || !file.size || file.size > SERVER_ZIP_LIMIT) {
        throw new Error(`${file.name} 不是有效的 ZIP 文件或超过 512 MiB`);
      }
      const label = `${index + 1}/${files.length}：${file.name}`;
      const remaining = files.length - index - 1;
      let extracted = null;
      let useServerFallback = !window.LLSZip || typeof DecompressionStream !== 'function' || file.size > BROWSER_ZIP_LIMIT;

      if (!useServerFallback) {
        showZipProgress('processing', `正在本地解压 ${label}`, '正在读取压缩包…', 0);
        try {
          extracted = await window.LLSZip.extractZipFile(file, ({ processed, total, extracted: count }) => {
            const percent = total ? Math.min(100, Math.round(processed / total * 100)) : undefined;
            showZipProgress(
              'processing',
              `正在本地解压 ${label}`,
              `已扫描 ${processed}/${total} 条目，识别 ${count} 个歌词文件`,
              percent,
            );
          });
        } catch (error) {
          if (error?.message === 'unsupported_browser' || error?.message === 'zip64_unsupported') {
            useServerFallback = true;
          } else {
            throw new Error(`${file.name}：${zipErrorMessage(error.message)}`);
          }
        }
      }

      if (useServerFallback) {
        let result;
        try {
          result = await uploadZipViaServer(file, label, remaining, { conflict, isAi });
        } catch (error) {
          throw new Error(`${file.name}：${error.message}`);
        }
        imported += result.imported;
        overwritten += result.overwritten;
        skipped += result.skipped;
        ignored += result.ignored;
        for (const id of result.workIds) workIds.add(id);
        continue;
      }

      ignored += extracted.ignored;
      if (!extracted.files.length) continue;

      const batches = window.LLSZip.splitBatches(extracted.files);
      let uploadedFiles = 0;
      for (const [batchIndex, batch] of batches.entries()) {
        const percent = Math.min(99, Math.round(uploadedFiles / extracted.files.length * 100));
        showZipProgress(
          'uploading',
          `正在分批上传 ${label}`,
          `批次 ${batchIndex + 1}/${batches.length}（已上传 ${uploadedFiles}/${extracted.files.length} 个歌词文件）`,
          percent,
        );
        let result;
        try {
          const payload = window.LLSZip.packBatch(batch.files, { conflict, isAi });
          result = await uploadBatch(payload);
        } catch (error) {
          throw new Error(`${file.name}（第 ${batchIndex + 1}/${batches.length} 批）：${error.message}`);
        }
        uploadedFiles += batch.files.length;
        imported += result.imported;
        overwritten += result.overwritten;
        skipped += result.skipped;
        for (const id of result.workIds) workIds.add(id);
      }
    }
    form.reset();
    applyZipDefaults();
    showProgressSuccess(workIds.size, imported, overwritten, skipped, ignored);
  } catch (error) {
    showZipProgress('error', '导入中断', `${error.message}；此前已新增 ${imported} 个、覆盖 ${overwritten} 个歌词文件。`);
    saveZipState({ state: 'error', title: '导入中断', detail: zipProgressDetail.textContent });
  } finally {
    controls.forEach((control, index) => { control.disabled = disabled[index]; });
    button.textContent = buttonText;
    state.uploading = false;
    await safeRefresh();
  }
});

function showProgressSuccess(workCount, imported, overwritten, skipped, ignored) {
  showZipProgress(
    'success',
    '导入完成',
    `${workCount} 部作品；新增 ${imported} 个、覆盖 ${overwritten} 个、跳过 ${skipped} 个歌词文件；忽略 ${ignored} 个其他条目。`,
    100,
  );
  saveZipState({ state: 'success', title: '导入完成', detail: zipProgressDetail.textContent, percent: 100 });
}

/* ---------- Page actions & lifecycle ---------- */
$('refresh').addEventListener('click', () => safeRefresh());

worksList.addEventListener('scroll', resetLoadFailure, { passive: true });
window.addEventListener('scroll', resetLoadFailure, { passive: true });
if (!observer) {
  worksList.addEventListener('scroll', maybeLoadMore, { passive: true });
  window.addEventListener('scroll', maybeLoadMore, { passive: true });
}
window.addEventListener('resize', () => requestAnimationFrame(maybeLoadMore), { passive: true });
window.addEventListener('beforeunload', (event) => {
  if (!state.uploading) return;
  event.preventDefault();
  event.returnValue = '';
});

const initialWorks = refresh().then(() => null, (error) => error);
ensureSession().then((session) => {
  if (!session) return;
  window.LLSUpdates.initialize(session.version);
  return Promise.all([
    initialWorks.then((error) => { if (error && !isAbortError(error)) notice(`读取作品列表失败：${error.message}`, 'error'); }),
    restoreZipProgress(),
  ]);
});
})();
