import { STORAGE_KEYS } from '../../config/constants.js';

/**
 * Keeps Google Flow running smoothly when its tab is in the background by
 * optionally acquiring a low-fps browser-tab capture stream (which disables Chrome's
 * background-tab throttling). Coordinated via chrome.storage.session.
 */

const holderId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let activeStream = null;
let remoteHolders = {};
let listenersBound = false;
const subscribers = new Set();

function notify() {
  const status = getBackgroundModeStatus();
  for (const fn of subscribers) fn(status);
}

async function publishHolder() {
  const session = chrome.storage?.session;
  if (!session) return;
  try {
    const data = await session.get(STORAGE_KEYS.BG_SHARE_HOLDERS);
    const map = { ...(data[STORAGE_KEYS.BG_SHARE_HOLDERS] ?? {}) };
    const now = Date.now();
    if (activeStream) {
      map[holderId] = now;
    } else {
      delete map[holderId];
    }
    for (const [id, ts] of Object.entries(map)) {
      if (now - ts > 25_000) delete map[id];
    }
    await session.set({ [STORAGE_KEYS.BG_SHARE_HOLDERS]: map });
  } catch {
    // Ignore
  }
}

export function stopLocalStream() {
  if (activeStream) {
    activeStream.getTracks().forEach((t) => t.stop());
    activeStream = null;
    publishHolder();
    notify();
  }
}

export function stopAllBackgroundMode() {
  stopLocalStream();
  chrome.storage?.session?.set({ [STORAGE_KEYS.BG_SHARE_STOP]: Date.now() }).catch(() => {});
}

export function getBackgroundModeStatus() {
  const now = Date.now();
  const isLocal = Boolean(activeStream?.getVideoTracks().some((t) => t.readyState === 'live'));
  const isElsewhere = Object.entries(remoteHolders).some(
    ([id, ts]) => id !== holderId && now - ts < 25_000
  );
  return {
    active: isLocal || isElsewhere,
    isLocal,
    isElsewhere,
  };
}

export function initBackgroundMode(onChange) {
  if (onChange) subscribers.add(onChange);
  if (!listenersBound) {
    listenersBound = true;
    const session = chrome.storage?.session;
    if (session) {
      session
        .get(STORAGE_KEYS.BG_SHARE_HOLDERS)
        .then((d) => {
          remoteHolders = d[STORAGE_KEYS.BG_SHARE_HOLDERS] ?? {};
          notify();
        })
        .catch(() => {});

      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'session') return;
        if (changes[STORAGE_KEYS.BG_SHARE_HOLDERS]) {
          remoteHolders = changes[STORAGE_KEYS.BG_SHARE_HOLDERS].newValue ?? {};
          notify();
        }
        if (changes[STORAGE_KEYS.BG_SHARE_STOP]) {
          stopLocalStream();
        }
      });

      setInterval(() => {
        if (activeStream) publishHolder();
        notify();
      }, 5000);

      window.addEventListener('pagehide', () => {
        stopLocalStream();
      });
    }
  }
  return getBackgroundModeStatus();
}

export async function requestTabShare() {
  if (activeStream?.getVideoTracks().some((t) => t.readyState === 'live')) {
    return { ok: true };
  }
  if (!navigator.mediaDevices?.getDisplayMedia) {
    return { ok: false, reason: 'This browser does not support tab capture.' };
  }

  const controller = window.CaptureController ? new window.CaptureController() : undefined;
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        displaySurface: 'browser',
        width: { max: 640 },
        height: { max: 360 },
        frameRate: { max: 5 },
      },
      audio: false,
      controller,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'exclude',
      monitorTypeSurfaces: 'exclude',
      preferCurrentTab: false,
    });
  } catch {
    return { ok: false, reason: 'Tab share was cancelled.' };
  }

  try {
    controller?.setFocusBehavior?.('no-focus-change');
  } catch {
    // Ignore
  }

  const track = stream.getVideoTracks()[0];
  if (track?.getSettings().displaySurface !== 'browser') {
    stream.getTracks().forEach((t) => t.stop());
    return { ok: false, reason: 'Please select a browser tab (the Google Flow tab), not a window.' };
  }

  track.addEventListener('ended', () => {
    if (activeStream === stream) {
      activeStream = null;
      publishHolder();
      notify();
    }
  });

  activeStream = stream;
  await publishHolder();
  notify();
  return { ok: true };
}
