import { APP_INFO, MSG, isFlowUrl } from '../../config/constants.js';
import { checkRunEntitlement, recordRunUsage } from '../../core/entitlements.js';

const CHUNK_SIZE = 1024 * 1024; // 1MB chunks for large base64 uploads

export function sendTabMessage(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        const msg = chrome.runtime.lastError.message || '';
        if (
          msg.includes('Receiving end does not exist') ||
          msg.includes('Could not establish connection')
        ) {
          reject(
            new Error(
              'Could not reach Flow tab. Please refresh the Google Flow page (Ctrl+R / F5) and try again.'
            )
          );
        } else {
          reject(new Error(msg));
        }
        return;
      }
      resolve(response);
    });
  });
}

async function resolveTargetTab(explicitTabId) {
  if (typeof explicitTabId === 'number') {
    const tab = await chrome.tabs.get(explicitTabId).catch(() => null);
    return tab || null;
  }
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && isFlowUrl(activeTab.url)) return activeTab;
  const allFlow = await chrome.tabs.query({ url: APP_INFO.tabPatterns });
  allFlow.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  return allFlow[0] || activeTab || null;
}

export async function findFlowTabId() {
  const tabs = await chrome.tabs.query({ url: APP_INFO.tabPatterns });
  tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  return tabs[0]?.id ?? null;
}

export async function openOrFocusFlowTab(url = APP_INFO.flowUrl) {
  const tabId = await findFlowTabId();
  if (tabId !== null) {
    const updated = await chrome.tabs.update(tabId, { active: true });
    if (typeof updated?.windowId === 'number') {
      await chrome.windows.update(updated.windowId, { focused: true });
    }
    return tabId;
  }
  const created = await chrome.tabs.create({ url });
  return created?.id ?? null;
}

async function sendChunkedImage(tabId, id, data) {
  const serialized = JSON.stringify(data);
  const totalChunks = Math.ceil(serialized.length / CHUNK_SIZE);
  if (totalChunks <= 1) {
    return sendTabMessage(tabId, { type: MSG.PREPARE_IMAGE, id, data });
  }
  let lastRes = null;
  for (let i = 0; i < totalChunks; i++) {
    const chunk = serialized.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    lastRes = await sendTabMessage(tabId, {
      type: MSG.PREPARE_IMAGE_CHUNK,
      id,
      chunk,
      chunkIndex: i,
      totalChunks,
    });
  }
  return lastRes;
}

export async function sendJobToFlow(payloads, options = {}) {
  const entitlement = await checkRunEntitlement(payloads.length);
  if (!entitlement.allowed) {
    throw new Error(entitlement.reason || 'Quota limit reached.');
  }

  const tab = await resolveTargetTab(options.tabId);
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('No Google Flow tab found. Open flow.google.com and try again.');
  }

  const groupId =
    options.groupId ?? `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const imageMap = {};
  const preparedPayloads = payloads.map((p) => {
    if (Array.isArray(p.images) && p.images.length > 0) {
      const imageIds = [];
      for (const img of p.images) {
        const imgId = img.id || `img-${img.name}-${(img.base64 || '').length}`;
        imageMap[imgId] = { base64: img.base64, name: img.name };
        imageIds.push(imgId);
      }
      return { ...p, imageIds, images: undefined };
    }
    return p;
  });

  for (const [imgId, data] of Object.entries(imageMap)) {
    await sendChunkedImage(tab.id, imgId, data);
  }

  const res = await sendTabMessage(tab.id, {
    type: MSG.AUTO_FILL_FLOW,
    payloads: preparedPayloads,
    groupId,
    concurrentPrompts: options.concurrentPrompts,
    promptDelaySecondsMin: options.promptDelaySecondsMin,
    promptDelaySecondsMax: options.promptDelaySecondsMax,
  });

  await recordRunUsage(payloads.length);
  return { ...(res || {}), groupId };
}

export async function cancelJobGroup(groupId, tabId) {
  const tab = await resolveTargetTab(tabId);
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('No active Flow tab found.');
  }
  return sendTabMessage(tab.id, { type: MSG.CANCEL_PROMPT_GROUP, groupId });
}

export async function cancelJobGroups(groupIds, tabId) {
  const tab = await resolveTargetTab(tabId);
  if (!tab || typeof tab.id !== 'number') return;
  return sendTabMessage(tab.id, { type: MSG.CANCEL_PROMPT_GROUPS, groupIds });
}

export async function scanFlowCharacters(tabId) {
  const tab = await resolveTargetTab(tabId);
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('No Google Flow tab found.');
  }
  const res = await sendTabMessage(tab.id, { type: MSG.SCAN_CHARACTERS });
  return res?.characters ?? [];
}

let pendingWorkflowImport = null;
let bridgeRegistered = false;

export async function openWorkflowWindow(importPayload = null) {
  if (importPayload) {
    if (!bridgeRegistered) {
      bridgeRegistered = true;
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg?.type === MSG.WORKFLOW_IMPORT_REQUEST) {
          sendResponse(pendingWorkflowImport);
          pendingWorkflowImport = null;
          return true;
        }
        return false;
      });
    }
    pendingWorkflowImport = importPayload;
  }

  const url = chrome.runtime.getURL('src/ui/workflow/index.html');
  const existing = (await chrome.tabs.query({})).find((t) => t.url?.startsWith(url));
  if (existing && typeof existing.id === 'number') {
    await chrome.tabs.update(existing.id, { active: true });
    if (typeof existing.windowId === 'number') {
      await chrome.windows.update(existing.windowId, { focused: true });
    }
    if (importPayload) {
      chrome.runtime.sendMessage({ type: MSG.WORKFLOW_IMPORT_READY }).catch(() => {});
    }
    return true;
  }

  const width = Math.min(1600, Math.round(window.screen.availWidth * 0.9));
  const height = Math.min(1000, Math.round(window.screen.availHeight * 0.9));
  await chrome.windows.create({
    url,
    type: 'popup',
    width,
    height,
    left: Math.round((window.screen.availWidth - width) / 2),
    top: Math.round((window.screen.availHeight - height) / 2),
    focused: true,
  });
  return false;
}
