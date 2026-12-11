(() => {
'use strict';

const EXTENSIONS = new Set(['.lrc', '.txt', '.srt', '.vtt', '.ass', '.ssa']);
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_NESTED_ZIP_BYTES = 512 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ENTRIES = 100000;
const MAX_DEPTH = 8;
const MAX_STAGED_FILES = 100000;

const encoder = new TextEncoder();
const decoderLabels = ['gb18030', 'shift_jis', 'big5'];
const legacyDecoders = decoderLabels.map((label) => {
  try { return new TextDecoder(label); } catch { return null; }
});
const utf8 = new TextDecoder('utf-8');
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

function fail(code) {
  throw new Error(code);
}

function u16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function concatBytes(chunks, total) {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function byteLength(value) {
  return encoder.encode(value).length;
}

function posixBasename(value) {
  return value.slice(value.lastIndexOf('/') + 1);
}

function posixExtname(value) {
  const slash = value.lastIndexOf('/');
  const dot = value.lastIndexOf('.');
  return dot > slash ? value.slice(dot) : '';
}

function workId(value) {
  const id = typeof value === 'string' ? value.toUpperCase() : '';
  return /^(?:RJ|VJ|BJ)[0-9]+$/.test(id) ? id : null;
}

function relativePath(value) {
  if (typeof value !== 'string' || value.length > 1024 || value.includes('\\') || value.includes(':')) return null;
  const parts = value.split('/');
  if (parts.length > 16 || parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('.') ||
      /[\x00-\x1f<>"|?*]/.test(part) || /[. ]$/.test(part) || byteLength(part) > 255)) return null;
  if (parts.some((part) => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return null;
  return EXTENSIONS.has(posixExtname(value).toLowerCase()) ? value : null;
}

function fnv1a(value) {
  let hash = 0x811c9dc5;
  for (const byte of encoder.encode(value)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function shortenPart(value) {
  if (byteLength(value) <= 240) return value;
  const extension = posixExtname(value);
  const suffix = `-${fnv1a(value)}${byteLength(extension) <= 24 ? extension : ''}`;
  let prefix = '';
  for (const char of value) {
    if (byteLength(prefix + char + suffix) > 240) break;
    prefix += char;
  }
  return prefix + suffix;
}

function safeName(raw) {
  const value = raw.replaceAll('\\', '/');
  if (!value || value.startsWith('/') || /^[a-z]:/i.test(value) || value.includes('\0')) return null;
  const parts = value.split('/').filter((part, index, list) => index !== list.length - 1 || part !== '');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes(':') || /[\x00-\x1f]/.test(part))) return null;
  if (parts.some((part) => ['__MACOSX', '.DS_Store', 'Thumbs.db'].includes(part))) return null;
  return parts.map(shortenPart).join('/');
}

function idInName(value) {
  const match = /(?:^|[^a-z0-9])((?:RJ|VJ|BJ)\d+)(?!\d)/i.exec(value);
  return match ? workId(match[1]) : null;
}

function outputPath(clean, ids) {
  const parts = clean.split('/');
  const at = parts.findIndex((part) => idInName(part));
  if (at >= 0) {
    const id = idInName(parts[at]);
    const rel = at === parts.length - 1 ? parts.at(-1) : parts.slice(at + 1).join('/');
    return relativePath(rel) ? { id, rel } : null;
  }
  if (ids.size === 1 && relativePath(clean)) return { id: [...ids][0], rel: clean };
  return null;
}

function unicodePath(entry) {
  const extra = entry.extraBytes;
  let offset = 0;
  while (offset + 4 <= extra.length) {
    const id = u16(extra, offset);
    const size = u16(extra, offset + 2);
    const start = offset + 4;
    if (start + size > extra.length) break;
    if (id === 0x7075 && size > 5 && extra[start] === 1) {
      try { return utf8Fatal.decode(extra.subarray(start + 5, start + size)); } catch { /* Invalid UTF-8 extra field. */ }
    }
    offset = start + size;
  }
  return null;
}

function decodeName(entry, encoding) {
  const unicode = unicodePath(entry);
  if (unicode) return unicode;
  if (entry.flags & 0x800) {
    try { return utf8Fatal.decode(entry.nameBytes); } catch { /* Fall through to legacy decoding. */ }
  }
  try { return utf8Fatal.decode(entry.nameBytes); } catch { /* Legacy ZIP name. */ }
  const decoder = legacyDecoders[encoding];
  return decoder ? decoder.decode(entry.nameBytes) : utf8.decode(entry.nameBytes);
}

function legacyEncoding(samples) {
  if (!samples.length) return 0;
  let best = 0;
  let bestScore = -Infinity;
  for (let index = 0; index < legacyDecoders.length; index++) {
    const decoder = legacyDecoders[index];
    if (!decoder) continue;
    let score = 0;
    for (const sample of samples) {
      const value = decoder.decode(sample);
      score += (value.match(/[\u3041-\u30fa]/g) || []).length * 4;
      score += (value.match(/[\u3400-\u9fff]/g) || []).length;
      score -= (value.match(/\ufffd/g) || []).length * 100;
    }
    if (score > bestScore) { best = index; bestScore = score; }
  }
  return best;
}

function findEocd(bytes) {
  const minimum = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= minimum; offset--) {
    if (u32(bytes, offset) === 0x06054b50) return offset;
  }
  return -1;
}

function parseCentral(bytes) {
  if (bytes.length < 22) fail('invalid_zip');
  const eocd = findEocd(bytes);
  if (eocd < 0) fail('invalid_zip');
  const disk = u16(bytes, eocd + 4);
  const centralDisk = u16(bytes, eocd + 6);
  const entriesOnDisk = u16(bytes, eocd + 8);
  const totalEntries = u16(bytes, eocd + 10);
  const centralSize = u32(bytes, eocd + 12);
  const centralOffset = u32(bytes, eocd + 16);
  if (disk !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) fail('invalid_zip');
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) fail('zip64_unsupported');
  if (totalEntries > MAX_ENTRIES) fail('zip_limit_exceeded');
  if (centralOffset + centralSize > bytes.length) fail('invalid_zip');

  const entries = [];
  const samples = [];
  let offset = centralOffset;
  for (let index = 0; index < totalEntries; index++) {
    if (offset + 46 > bytes.length || u32(bytes, offset) !== 0x02014b50) fail('invalid_zip');
    const flags = u16(bytes, offset + 8);
    const method = u16(bytes, offset + 10);
    const compressedSize = u32(bytes, offset + 20);
    const uncompressedSize = u32(bytes, offset + 24);
    const nameLength = u16(bytes, offset + 28);
    const extraLength = u16(bytes, offset + 30);
    const commentLength = u16(bytes, offset + 32);
    const externalAttributes = u32(bytes, offset + 38);
    const localOffset = u32(bytes, offset + 42);
    const end = offset + 46 + nameLength + extraLength + commentLength;
    if (end > bytes.length) fail('invalid_zip');
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) fail('zip64_unsupported');
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const extraStart = offset + 46 + nameLength;
    const extraBytes = bytes.subarray(extraStart, extraStart + extraLength);
    if (!(flags & 0x800) && nameBytes.some((byte) => byte > 127) && samples.length < 1024) samples.push(nameBytes);
    entries.push({ flags, method, compressedSize, uncompressedSize, nameBytes, extraBytes, externalAttributes, localOffset });
    offset = end;
  }
  return { entries, encoding: legacyEncoding(samples) };
}

function stored(bytes, entry, limit, state) {
  if (entry.compressedSize !== entry.uncompressedSize) fail('invalid_zip');
  if (entry.uncompressedSize > limit || state.budget.expanded + entry.uncompressedSize > MAX_EXPANDED_BYTES) {
    fail('zip_limit_exceeded');
  }
  return bytes.subarray(entry.dataStart, entry.dataStart + entry.uncompressedSize);
}

async function inflateRaw(data, limit, state) {
  if (typeof DecompressionStream !== 'function') fail('unsupported_browser');
  let stream;
  try {
    stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  } catch {
    fail('invalid_zip');
  }
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit || state.budget.expanded + total > MAX_EXPANDED_BYTES) {
        await reader.cancel();
        fail('zip_limit_exceeded');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return concatBytes(chunks, total);
}

async function readEntry(bytes, entry, limit, state) {
  if (entry.flags & 0x1) fail('invalid_zip');
  if (entry.method !== 0 && entry.method !== 8) fail('invalid_zip');
  const local = entry.localOffset;
  if (local + 30 > bytes.length || u32(bytes, local) !== 0x04034b50) fail('invalid_zip');
  const nameLength = u16(bytes, local + 26);
  const extraLength = u16(bytes, local + 28);
  const dataStart = local + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) fail('invalid_zip');
  entry.dataStart = dataStart;
  const output = entry.method === 0
    ? stored(bytes, entry, limit, state)
    : await inflateRaw(bytes.subarray(dataStart, dataEnd), limit, state);
  if (output.length !== entry.uncompressedSize) fail('invalid_zip');
  if (output.length > limit) fail('zip_limit_exceeded');
  state.budget.expanded += output.length;
  return output;
}

function yieldFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function extractBuffer(bytes, sourceName, inheritedIds, depth, state, onProgress) {
  if (depth > MAX_DEPTH) fail('zip_limit_exceeded');
  const { entries, encoding } = parseCentral(bytes);
  state.totalEntries += entries.length;
  const names = entries.map((entry) => decodeName(entry, encoding));
  const ids = new Set();
  for (const raw of names) {
    const clean = safeName(raw);
    if (!clean) continue;
    for (const part of clean.split('/')) {
      const id = idInName(part);
      if (id) { ids.add(id); break; }
    }
  }
  const archiveId = idInName(posixBasename(sourceName).replace(/\.zip$/i, ''));
  const targetIds = ids.size ? ids : (archiveId ? new Set([archiveId]) : inheritedIds);

  for (let index = 0; index < entries.length; index++) {
    if (++state.budget.entries > MAX_ENTRIES) fail('zip_limit_exceeded');
    state.processedEntries++;
    const entry = entries[index];
    const rawName = names[index];
    const clean = safeName(rawName);
    if (!clean || rawName.endsWith('/') || rawName.endsWith('\\')) { state.ignored++; continue; }
    const nested = posixExtname(clean).toLowerCase() === '.zip';
    const output = nested ? null : outputPath(clean, targetIds);
    if (!nested && !output) { state.ignored++; continue; }
    if ((entry.externalAttributes >>> 16 & 0o170000) === 0o120000) { state.ignored++; continue; }
    if (entry.method !== 0 && entry.method !== 8) { state.ignored++; continue; }
    const limit = nested ? MAX_NESTED_ZIP_BYTES : MAX_FILE_BYTES;
    if (entry.uncompressedSize > limit) fail('zip_limit_exceeded');
    const data = await readEntry(bytes, entry, limit, state);
    if (nested) {
      await extractBuffer(data, clean, targetIds, depth + 1, state, onProgress);
      continue;
    }
    if (!data.length) { state.ignored++; continue; }
    if (state.files.length >= MAX_STAGED_FILES) fail('zip_limit_exceeded');
    state.files.push({ id: output.id, rel: output.rel, bytes: data, size: data.length });

    const now = performance.now();
    if (now - state.lastYield >= 24) {
      state.lastYield = now;
      if (onProgress) {
        onProgress({
          processed: state.processedEntries,
          total: state.totalEntries,
          extracted: state.files.length,
          ignored: state.ignored,
        });
      }
      await yieldFrame();
    }
  }
}

async function extractZipFile(file, onProgress) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const state = {
    budget: { entries: 0, expanded: 0 },
    files: [],
    ignored: 0,
    processedEntries: 0,
    totalEntries: 0,
    lastYield: performance.now(),
  };
  try {
    await extractBuffer(bytes, file.name, new Set(), 0, state, onProgress);
    if (onProgress) {
      onProgress({
        processed: state.processedEntries,
        total: state.totalEntries,
        extracted: state.files.length,
        ignored: state.ignored,
      });
    }
    return { files: state.files, ignored: state.ignored };
  } catch (error) {
    if (['zip_limit_exceeded', 'invalid_file', 'invalid_path', 'work_full', 'unsupported_browser', 'zip64_unsupported'].includes(error?.message)) {
      throw error;
    }
    throw new Error('invalid_zip');
  }
}

function splitBatches(files, { maxWorks = 8, maxFiles = 128, maxBytes = 8 * 1024 * 1024 } = {}) {
  const grouped = new Map();
  for (const file of files) {
    let list = grouped.get(file.id);
    if (!list) grouped.set(file.id, list = []);
    list.push(file);
  }
  const batches = [];
  let current = [];
  let currentWorks = new Set();
  let currentBytes = 0;

  const flush = () => {
    if (!current.length) return;
    batches.push({ files: current, works: currentWorks.size });
    current = [];
    currentWorks = new Set();
    currentBytes = 0;
  };

  for (const [id, workFiles] of grouped) {
    for (const file of workFiles) {
      const addingNewWork = !currentWorks.has(id);
      const exceedsWorks = addingNewWork && currentWorks.size >= maxWorks;
      const exceedsFiles = current.length >= maxFiles;
      const exceedsBytes = current.length > 0 && currentBytes + file.size > maxBytes;
      if (exceedsWorks || exceedsFiles || exceedsBytes) flush();
      current.push(file);
      currentWorks.add(id);
      currentBytes += file.size;
    }
  }
  flush();
  return batches;
}

function packBatch(files, { conflict = 'skip', isAi = false } = {}) {
  const meta = encoder.encode(JSON.stringify({
    conflict,
    isAi: isAi === true,
    files: files.map((file) => ({
      workId: file.id,
      relativePath: file.rel,
      size: file.size,
    })),
  }));
  const header = new Uint8Array(4);
  new DataView(header.buffer).setUint32(0, meta.length);
  let total = 4 + meta.length;
  for (const file of files) total += file.size;
  const out = new Uint8Array(total);
  out.set(header, 0);
  out.set(meta, 4);
  let offset = 4 + meta.length;
  for (const file of files) {
    out.set(file.bytes, offset);
    offset += file.size;
  }
  return out;
}

window.LLSZip = {
  extractZipFile,
  splitBatches,
  packBatch,
};
})();
