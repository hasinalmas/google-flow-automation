import { MSG } from '../config/constants.js';

const attachedTabs = new Set();
const cursorPositions = new Map();
const pendingDownloadNames = new Map();

let dlFolder = '';
let dlPrefix = '';
let dlAutoRename = true;
let dlCleanupTimer = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randBetween = (min, max) => min + Math.random() * (max - min);

async function ensureSidePanelBehavior() {
  if (!chrome.sidePanel) return;
  try {
    await chrome.sidePanel.setOptions({
      path: 'src/ui/side-panel/index.html',
      enabled: true,
    });
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch {
    // Ignore if unavailable
  }
}

ensureSidePanelBehavior();

chrome.runtime.onInstalled.addListener(async (details) => {
  await ensureSidePanelBehavior();
  if (details.reason === 'install') {
    try {
      const tabs = await chrome.tabs.query({ url: ['*://flow.google.com/*'] });
      for (const tab of tabs) {
        if (tab.id && tab.url?.includes('flow.google.com')) {
          chrome.tabs.reload(tab.id).catch(() => {});
        }
      }
    } catch {
      // Ignore
    }
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (chrome.sidePanel && typeof tab.id === 'number') {
    try {
      await chrome.sidePanel.open({ tabId: tab.id });
    } catch {
      // Ignore
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
  cursorPositions.delete(tabId);
});

chrome.debugger.onDetach.addListener((source) => {
  if (typeof source.tabId === 'number') {
    attachedTabs.delete(source.tabId);
  }
});

async function attachDebugger(tabId) {
  if (attachedTabs.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    attachedTabs.add(tabId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('already attached')) {
      attachedTabs.add(tabId);
    } else {
      throw err;
    }
  }
}

/**
 * Smooth human-like mouse movement via Chrome DevTools Protocol using a
 * quadratic Bezier curve with easeInOutQuad timing.
 */
async function smoothMoveMouse(tabId, targetX, targetY) {
  const target = { tabId };
  const x = Math.max(0, Math.round(targetX));
  const y = Math.max(0, Math.round(targetY));

  const start = cursorPositions.get(tabId) ?? {
    x: Math.max(0, Math.round(x + randBetween(-220, 220))),
    y: Math.max(0, Math.round(y + randBetween(-160, 160))),
  };

  const distance = Math.hypot(x - start.x, y - start.y);
  if (distance < 2) {
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none',
      buttons: 0,
      modifiers: 0,
    });
    cursorPositions.set(tabId, { x, y });
    return;
  }

  const steps = Math.max(6, Math.min(28, Math.round(distance / 18 + randBetween(3, 8))));
  const arc = randBetween(-0.22, 0.22) * distance;
  const nx = -(y - start.y) / distance;
  const ny = (x - start.x) / distance;
  const ctrlX = (start.x + x) / 2 + nx * arc;
  const ctrlY = (start.y + y) / 2 + ny * arc;

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    const curX =
      i === steps
        ? x
        : Math.max(0, Math.round((1 - ease) ** 2 * start.x + 2 * (1 - ease) * ease * ctrlX + ease * ease * x));
    const curY =
      i === steps
        ? y
        : Math.max(0, Math.round((1 - ease) ** 2 * start.y + 2 * (1 - ease) * ease * ctrlY + ease * ease * y));

    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: curX,
      y: curY,
      button: 'none',
      buttons: 0,
      modifiers: 0,
    });
    await sleep(randBetween(8, 20));
  }

  cursorPositions.set(tabId, { x, y });
}

async function humanClick(tabId, targetX, targetY) {
  const x = Math.max(0, Math.round(targetX));
  const y = Math.max(0, Math.round(targetY));
  const target = { tabId };

  await smoothMoveMouse(tabId, x, y);
  await sleep(randBetween(40, 130));
  await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
    modifiers: 0,
  });
  await sleep(randBetween(55, 130));
  await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
    modifiers: 0,
  });
}

function handleDeterminingFilename(item, suggest) {
  const isGoogleOrData = item.url.includes('google') || item.url.startsWith('data:');
  const isOwnOrBrowser = !item.byExtensionId || item.byExtensionId === chrome.runtime.id;
  if (!isGoogleOrData || !isOwnOrBrowser) return;

  const isVideo = /\.(mp4)$/i.test(item.filename || item.url);
  const isImage =
    /\.(jpg|jpeg|png|gif|webp|bmp|svg|jfif)$/i.test(item.filename || item.url) ||
    item.url.startsWith('data:');
  if (!isVideo && !isImage) return;
  if (!dlAutoRename) return;

  if (pendingDownloadNames.has(item.url)) {
    const customName = pendingDownloadNames.get(item.url);
    pendingDownloadNames.delete(item.url);
    suggest({ filename: customName });
    return;
  }

  const rawName = item.filename || (isVideo ? 'video.mp4' : 'image.jpg');
  const baseName = (rawName.split('/').pop() || rawName).replace(/\.(webp|jfif)$/i, '.jpg');
  suggest({ filename: `${dlFolder}${dlPrefix}${baseName}` });
}

function sanitizeFolderPath(folder) {
  const cleaned = String(folder || '')
    .trim()
    .replace(/^[\\/]+|[\\/]+$/g, '')
    .replace(/\.\./g, '')
    .replace(/[<>:"|?*]/g, '_');
  return cleaned ? `${cleaned}/` : '';
}

async function fetchMediaAsDataUrl(url) {
  if (!/^https?:/i.test(url)) {
    throw new Error('Only http(s) URLs can be fetched');
  }
  const resp = await fetch(url, { credentials: 'include' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const bytes = new Uint8Array(await resp.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  const mime = resp.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
  return `data:${mime};base64,${btoa(binary)}`;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg?.type) {
    case MSG.GET_ZOOM: {
      const tabId = sender.tab?.id;
      if (!tabId) {
        sendResponse({ success: false, error: 'Tab ID not found' });
        return false;
      }
      chrome.tabs
        .getZoom(tabId)
        .then((zoomFactor) => sendResponse({ success: true, zoomFactor }))
        .catch((err) => sendResponse({ success: false, error: String(err) }));
      return true;
    }

    case MSG.SET_ZOOM: {
      const tabId = sender.tab?.id;
      if (!tabId) {
        sendResponse({ success: false, error: 'Tab ID not found' });
        return false;
      }
      chrome.tabs
        .setZoom(tabId, msg.zoomFactor)
        .then(() => sendResponse({ success: true }))
        .catch((err) => sendResponse({ success: false, error: String(err) }));
      return true;
    }

    case MSG.FETCH_MEDIA_AS_DATA_URL: {
      fetchMediaAsDataUrl(msg.url)
        .then((dataUrl) => sendResponse({ success: true, dataUrl }))
        .catch((err) => sendResponse({ success: false, error: String(err) }));
      return true;
    }

    case MSG.DOWNLOAD_RESOURCE: {
      try {
        const { url, filename, folder, autoChangeFileName } = msg;
        if (autoChangeFileName !== false) {
          const cleanFolder = sanitizeFolderPath(folder);
          const targetPath = `${cleanFolder}${filename}`;
          pendingDownloadNames.set(url, targetPath);
          chrome.downloads.download({ url, filename: targetPath, saveAs: false }, (downloadId) => {
            const err = chrome.runtime?.lastError;
            if (!err && downloadId) {
              sendResponse({ success: true, downloadId });
            } else {
              pendingDownloadNames.delete(url);
              sendResponse({ success: false, error: err?.message || 'Failed to start download' });
            }
          });
        } else {
          chrome.downloads.download({ url, saveAs: false }, (downloadId) => {
            const err = chrome.runtime?.lastError;
            sendResponse(
              !err && downloadId
                ? { success: true, downloadId }
                : { success: false, error: err?.message || 'Failed to start download' }
            );
          });
        }
      } catch (err) {
        sendResponse({ success: false, error: err?.message || String(err) });
      }
      return true;
    }

    case MSG.SET_DOWNLOAD_CONFIG: {
      const { folderName, prefix, autoChangeFileName } = msg;
      if (typeof folderName === 'string') dlFolder = sanitizeFolderPath(folderName);
      if (typeof prefix === 'string') dlPrefix = prefix.trim();
      if (typeof autoChangeFileName === 'boolean') dlAutoRename = autoChangeFileName;

      if (dlCleanupTimer !== null) {
        clearTimeout(dlCleanupTimer);
        dlCleanupTimer = null;
      }
      if (dlAutoRename) {
        if (!chrome.downloads.onDeterminingFilename.hasListener(handleDeterminingFilename)) {
          chrome.downloads.onDeterminingFilename.addListener(handleDeterminingFilename);
        }
      } else if (chrome.downloads.onDeterminingFilename.hasListener(handleDeterminingFilename)) {
        chrome.downloads.onDeterminingFilename.removeListener(handleDeterminingFilename);
      }
      sendResponse({ success: true });
      return false;
    }

    case MSG.PROMPT_GROUP_STATUS: {
      const status = msg.data?.status;
      if (status === 'completed' || status === 'cancelled' || status === 'error') {
        if (dlCleanupTimer !== null) clearTimeout(dlCleanupTimer);
        dlCleanupTimer = setTimeout(() => {
          dlCleanupTimer = null;
          if (chrome.downloads.onDeterminingFilename.hasListener(handleDeterminingFilename)) {
            chrome.downloads.onDeterminingFilename.removeListener(handleDeterminingFilename);
          }
        }, 300_000);
      }
      return false;
    }

    case MSG.CDP_ATTACH: {
      const tabId = sender.tab?.id;
      if (!tabId) {
        sendResponse({ success: false, error: 'No tab ID' });
        return false;
      }
      (async () => {
        try {
          await attachDebugger(tabId);
          try {
            await chrome.debugger.sendCommand({ tabId }, 'Network.enable', {});
            await chrome.debugger.sendCommand({ tabId }, 'Network.setCacheDisabled', { cacheDisabled: true });
          } catch {
            // Optional network command
          }
          sendResponse({ success: true });
        } catch (err) {
          sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    case MSG.CDP_DETACH: {
      const tabId = sender.tab?.id;
      if (!tabId) {
        sendResponse({ success: false, error: 'No tab ID' });
        return false;
      }
      (async () => {
        try {
          if (attachedTabs.has(tabId)) {
            await chrome.debugger.detach({ tabId });
            attachedTabs.delete(tabId);
          }
          sendResponse({ success: true });
        } catch (err) {
          attachedTabs.delete(tabId);
          sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    case MSG.CDP_INSERT_TEXT: {
      const tabId = sender.tab?.id;
      if (!tabId) {
        sendResponse({ success: false, error: 'No tab ID' });
        return false;
      }
      (async () => {
        try {
          await attachDebugger(tabId);
          await chrome.debugger.sendCommand({ tabId }, 'Input.insertText', { text: msg.text });
          sendResponse({ success: true });
        } catch (err) {
          sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    case MSG.CDP_KEY: {
      const tabId = sender.tab?.id;
      if (!tabId) {
        sendResponse({ success: false, error: 'No tab ID' });
        return false;
      }
      (async () => {
        try {
          await attachDebugger(tabId);
          const target = { tabId };
          const params = {
            key: msg.key,
            code: msg.code,
            windowsVirtualKeyCode: msg.keyCode,
            nativeVirtualKeyCode: msg.keyCode,
          };
          if (msg.text !== undefined) {
            params.text = msg.text;
            params.unmodifiedText = msg.text;
          }
          if (msg.modifiers !== undefined) params.modifiers = msg.modifiers;
          if (msg.commands !== undefined) params.commands = msg.commands;

          if (msg.keyType) {
            await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
              type: msg.keyType,
              ...params,
            });
          } else {
            await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
              type: 'keyDown',
              ...params,
            });
            await sleep(randBetween(30, 90));
            await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
              type: 'keyUp',
              ...params,
            });
          }
          sendResponse({ success: true });
        } catch (err) {
          sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    case MSG.CDP_HOVER: {
      const tabId = sender.tab?.id;
      if (!tabId) {
        sendResponse({ success: false, error: 'No tab ID' });
        return false;
      }
      (async () => {
        try {
          await attachDebugger(tabId);
          await smoothMoveMouse(tabId, msg.x, msg.y);
          sendResponse({ success: true });
        } catch (err) {
          sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    case MSG.CDP_CLICK: {
      const tabId = sender.tab?.id;
      if (!tabId) {
        sendResponse({ success: false, error: 'No tab ID' });
        return false;
      }
      (async () => {
        try {
          await attachDebugger(tabId);
          await humanClick(tabId, msg.x, msg.y);
          sendResponse({ success: true });
        } catch (err) {
          sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    default:
      return false;
  }
});
