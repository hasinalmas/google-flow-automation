import { MSG } from '../config/constants.js';
import { queryAll, queryFirst, isElementReady } from '../core/dom-query.js';

/**
 * Simple async mutex so all CDP mouse hover/click actions are strictly serialized.
 */
class AsyncMutex {
  constructor() {
    this._tail = Promise.resolve();
  }

  runExclusive(fn) {
    const run = this._tail.then(() => fn());
    this._tail = run.catch(() => {});
    return run;
  }
}

const cursorMutex = new AsyncMutex();

export function sleep(ms, isCancelled, jitter = false) {
  const duration = jitter ? ms * (0.6 + 0.8 * Math.random()) : ms;
  if (!isCancelled) {
    return new Promise((resolve) => setTimeout(resolve, duration));
  }
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (isCancelled()) {
        clearInterval(timer);
        reject(new Error('Cancelled'));
        return;
      }
      if (Date.now() - start >= duration) {
        clearInterval(timer);
        resolve();
      }
    }, 50);
  });
}

function getSafePoint(rect) {
  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const rawX = Math.round(rect.left + rect.width * (0.15 + 0.2 * Math.random()));
  const rawY = Math.round(rect.top + rect.height * (0.35 + 0.3 * Math.random()));
  return {
    x: Math.max(1, Math.min(vw - 2, rawX)),
    y: Math.max(1, Math.min(vh - 2, rawY)),
  };
}

function clampPoint(pt) {
  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  return {
    x: Math.max(1, Math.min(vw - 2, Math.round(pt.x))),
    y: Math.max(1, Math.min(vh - 2, Math.round(pt.y))),
  };
}

async function ensureInViewport(el, isCancelled) {
  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const outOfView =
    rect.top < 0 || rect.left < 0 || rect.bottom > vh || rect.right > vw;
  if (outOfView) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    await sleep(120, isCancelled);
  }
  return el.getBoundingClientRect();
}

export async function attachDebugger() {
  try {
    await chrome.runtime.sendMessage({ type: MSG.CDP_ATTACH });
  } catch {
    // Non-fatal
  }
}

export async function detachDebugger() {
  try {
    await chrome.runtime.sendMessage({ type: MSG.CDP_DETACH });
  } catch {
    // Non-fatal
  }
}

export async function insertText(text) {
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.CDP_INSERT_TEXT, text });
    return Boolean(res?.success);
  } catch {
    return false;
  }
}

export async function sendKey(key, code, keyCode) {
  let text;
  let modifiers;
  if (key === '@') {
    text = '@';
    modifiers = 8; // Shift
  }
  try {
    const res = await chrome.runtime.sendMessage({
      type: MSG.CDP_KEY,
      key,
      code,
      keyCode,
      text,
      modifiers,
    });
    return Boolean(res?.success);
  } catch {
    return false;
  }
}

export async function moveCaretToEnd() {
  try {
    const res = await chrome.runtime.sendMessage({
      type: MSG.CDP_KEY,
      key: 'End',
      code: 'End',
      keyCode: 35,
      modifiers: 2, // Ctrl
      commands: ['MoveToEndOfDocument'],
    });
    return Boolean(res?.success);
  } catch {
    return false;
  }
}

/**
 * Hover an element via trusted CDP mouseMoved events.
 * When `reHover` is true (used for Google Flow video tiles), moves cursor off the tile
 * and smoothly back onto it so lazy hover/video states hydrate reliably.
 */
export function hoverElement(
  selector,
  label = 'Element',
  isCancelled = null,
  timeout = 5000,
  pollInterval = 100,
  reHover = false
) {
  return cursorMutex.runExclusive(async () => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (isCancelled?.()) throw new Error('Cancelled');
      await sleep(pollInterval, isCancelled);

      const el = queryFirst(selector);
      if (el && isElementReady(el)) {
        const rect = await ensureInViewport(el, isCancelled);
        if (rect.width <= 0 || rect.height <= 0) continue;

        const pt = getSafePoint(rect);
        await chrome.runtime.sendMessage({ type: MSG.CDP_HOVER, x: pt.x, y: pt.y });

        if (reHover) {
          await sleep(200, isCancelled);
          // Pick an off-element neutral point (1, 1 unless element covers (1, 1))
          const offX = rect.left <= 2 && rect.top <= 2 ? Math.min((window.innerWidth || 800) - 2, Math.round(rect.right + 12)) : 1;
          const offY = rect.left <= 2 && rect.top <= 2 ? Math.min((window.innerHeight || 600) - 2, Math.round(rect.bottom + 12)) : 1;
          await chrome.runtime.sendMessage({ type: MSG.CDP_HOVER, x: offX, y: offY });
          await sleep(200, isCancelled);
          await chrome.runtime.sendMessage({ type: MSG.CDP_HOVER, x: pt.x, y: pt.y });
        }

        await sleep(300, isCancelled);
        return;
      }
    }

    if (isCancelled?.()) throw new Error('Cancelled');
    const found = queryAll(selector).length > 0;
    throw new Error(
      found
        ? `${label} - Element found but not visible/ready within ${timeout}ms`
        : `${label} - Element not found within ${timeout}ms`
    );
  });
}

/**
 * Smoothly move to and click an element via trusted CDP mouse events.
 */
export function clickElement(
  selector,
  label = 'Button',
  isCancelled = null,
  timeout = 5000,
  pollInterval = 100,
  pointFn = getSafePoint
) {
  return cursorMutex.runExclusive(async () => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (isCancelled?.()) throw new Error('Cancelled');
      await sleep(pollInterval, isCancelled);

      const el = queryFirst(selector);
      if (el && isElementReady(el)) {
        const rect = await ensureInViewport(el, isCancelled);
        if (rect.width <= 0 || rect.height <= 0) continue;

        const pt = clampPoint(pointFn(rect));
        await chrome.runtime.sendMessage({ type: MSG.CDP_CLICK, x: pt.x, y: pt.y });
        await sleep(300, isCancelled);
        return;
      }
    }

    if (isCancelled?.()) throw new Error('Cancelled');
    const found = queryAll(selector).length > 0;
    throw new Error(
      found
        ? `${label} - Element found but not visible/ready within ${timeout}ms`
        : `${label} - Element not found within ${timeout}ms`
    );
  });
}

export async function waitForElement(
  selector,
  isCancelled = null,
  timeout = 5000,
  pollInterval = 100,
  requireVisible = true
) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (isCancelled?.()) throw new Error('Cancelled');
    const matches = queryAll(selector);
    const ready = requireVisible ? matches.some(isElementReady) : matches.length > 0;
    if (ready) {
      await sleep(200, isCancelled);
      return matches;
    }
    await sleep(pollInterval, isCancelled);
  }
  return null;
}

export async function waitUntilHidden(
  selector,
  isCancelled = null,
  timeout = 30000,
  pollInterval = 200
) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (isCancelled?.()) throw new Error('Cancelled');
    const matches = queryAll(selector);
    if (!matches.some(isElementReady)) return true;
    await sleep(pollInterval, isCancelled);
  }
  return false;
}

/**
 * Tracks whether prompt configuration fields changed since the last prompt (5-min TTL)
 * so consecutive identical settings aren't redundantly re-clicked.
 */
const CONFIG_TTL_MS = 300_000;
const configCache = new Map();

export function hasConfigChanged(entries, commit = false) {
  const now = Date.now();
  const changed = entries.some(([key, val]) => {
    const cached = configCache.get(key);
    if (!cached || now > cached.expiresAt) {
      configCache.delete(key);
      return true;
    }
    if (commit) cached.expiresAt = now + CONFIG_TTL_MS;
    return JSON.stringify(cached.value) !== JSON.stringify(val);
  });

  if (changed && commit) {
    const expiresAt = Date.now() + CONFIG_TTL_MS;
    for (const [key, val] of entries) {
      configCache.set(key, { value: val, expiresAt });
    }
  }
  return changed;
}

export function clearConfigCache() {
  configCache.clear();
}

export async function extractLastFrameFromVideo(videoElements) {
  if (!videoElements || videoElements.length === 0) return null;
  const video = videoElements[videoElements.length - 1];
  try {
    return await new Promise((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener('loadedmetadata', onMeta);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onError);
      };
      const onMeta = () => {
        try {
          video.currentTime = Math.max(0, (video.duration || 0) - 0.05);
        } catch {
          video.currentTime = video.duration || 0;
        }
      };
      const onSeeked = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = video.videoWidth || 1280;
          canvas.height = video.videoHeight || 720;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            cleanup();
            reject(new Error('Could not get 2D canvas context'));
            return;
          }
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
          cleanup();
          resolve(dataUrl);
        } catch (err) {
          cleanup();
          reject(err);
        }
      };
      const onError = () => {
        cleanup();
        reject(new Error('Failed to load video element for frame extraction'));
      };

      video.crossOrigin = 'anonymous';
      video.preload = 'auto';
      video.addEventListener('loadedmetadata', onMeta, { once: true });
      video.addEventListener('seeked', onSeeked, { once: true });
      video.addEventListener('error', onError, { once: true });

      const src = video.src || video.currentSrc;
      if (src) {
        video.src = '';
        video.src = src;
        video.load();
      } else {
        video.load();
      }
    });
  } catch {
    return null;
  }
}

export function sanitizeSlug(text) {
  if (!text) return 'video';
  let slug = String(text)
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}-]/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length > 50) slug = slug.slice(0, 50);
  return slug || 'video';
}

const LEGACY_EXT_RE = /\.(jfif|pjpeg|pjp)$/i;

export function normalizeMediaPayload(media) {
  if (!media || !LEGACY_EXT_RE.test(media.name || '')) return media;
  return {
    ...media,
    name: media.name.replace(LEGACY_EXT_RE, '.jpg'),
    base64: String(media.base64 || '').replace(/^data:[^;,]*/, 'data:image/jpeg'),
  };
}
