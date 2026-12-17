import { MSG, STORAGE_KEYS, isFlowUrl } from '../config/constants.js';
import { getSelectors } from '../config/selectors.js';
import { queryAll } from '../core/dom-query.js';
import {
  sleep,
  clickElement,
  waitForElement,
  detachDebugger,
} from './dom-actions.js';
import {
  executeSinglePrompt,
  monitorAndDownloadTileIds,
  resetSessionFlags,
} from './automation-engine.js';

const promptQueue = [];
const downloadQueue = [];
const preparedImages = {};
const chunkBuffers = {};

let activeGroupId = null;
let savedUserZoom = null;

const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));

async function setPageZoom(zoomFactor) {
  try {
    await chrome.runtime.sendMessage({ type: MSG.SET_ZOOM, zoomFactor });
  } catch {
    // Ignore
  }
}

async function captureUserZoom() {
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.GET_ZOOM });
    if (res?.success && typeof res.zoomFactor === 'number') {
      savedUserZoom = res.zoomFactor;
    }
  } catch {
    savedUserZoom = null;
  }
}

async function restoreUserZoom() {
  const target = savedUserZoom ?? 1;
  savedUserZoom = null;
  await setPageZoom(target);
}

function broadcastGroupStatus(group) {
  try {
    chrome.runtime
      .sendMessage({
        type: MSG.PROMPT_GROUP_STATUS,
        data: {
          id: group.id,
          status: group.status,
          processedCount: group.processedCount,
          totalCount: group.totalCount,
          createdAt: group.createdAt,
          isCancelling: Boolean(group.isCancelling),
          isActive: activeGroupId === group.id,
          delayRemainingSeconds: group.delayRemainingSeconds,
          results: group.results.map((r) => ({
            index: r.index,
            promptIndex: r.promptIndex,
            success: r.success,
            downloadComplete: r.downloadComplete,
            error: r.error,
          })),
          currentPromptIndex: group.currentPromptIndex,
          promptPreviews: group.payloads.map((p) => String(p?.prompt || '').slice(0, 60)),
          promptIndices: group.payloads.map((p) => p.promptIndex),
          retryCountByIndex: { ...group.retryCountByIndex },
          downloadRetryCountByIndex: { ...(group.downloadRetryCountByIndex || {}) },
        },
      })
      .catch(() => {});
  } catch {
    // Ignore
  }
}

function canDispatchPrompt(group, idx) {
  if (idx === 0) return true;
  if (group.payloads[idx - 1]?.isConcat) {
    return group.completedPromptIndexes.has(idx - 1);
  }
  return true;
}

function pickNextPendingIndex(group) {
  for (let i = 0; i < group.pendingIndexes.length; i++) {
    const idx = group.pendingIndexes[i];
    if (canDispatchPrompt(group, idx)) {
      group.pendingIndexes.splice(i, 1);
      return idx;
    }
  }
  return null;
}

async function runGroupWorker(group, selectors) {
  for (;;) {
    if (group.isCancelling) return;
    if (group.processedCount >= group.totalCount) return;

    const activeDownloadsForGroup = downloadQueue.filter((d) => d.id === group.id).length;
    if (activeDownloadsForGroup >= group.concurrentPrompts) {
      await waitMs(500);
      continue;
    }

    const idx = pickNextPendingIndex(group);
    if (idx === null) {
      if (group.processedCount >= group.totalCount) return;
      await waitMs(500);
      continue;
    }

    const basePayload = group.payloads[idx] || {};
    const payload = { ...basePayload };
    const promptIndex = payload.promptIndex;

    const minDelay = group.promptDelaySecondsMin ?? 0;
    const maxDelay = group.promptDelaySecondsMax ?? minDelay;
    if (idx > 0 && maxDelay > 0) {
      const waitSec = minDelay >= maxDelay ? minDelay : minDelay + Math.random() * (maxDelay - minDelay);
      let elapsedMs = 0;
      while (elapsedMs < waitSec * 1000) {
        group.delayRemainingSeconds = Math.max(0, Math.ceil((waitSec * 1000 - elapsedMs) / 1000));
        broadcastGroupStatus(group);
        await waitMs(1000);
        elapsedMs += 1000;
        if (group.isCancelling) {
          group.delayRemainingSeconds = 0;
          return;
        }
      }
      group.delayRemainingSeconds = 0;
    }

    try {
      const retryAttempt = group.retryCountByIndex[idx] || 0;
      group.currentPromptIndex = idx;
      broadcastGroupStatus(group);

      const res = await executeSinglePrompt(payload, () => Boolean(group.isCancelling), selectors);
      group.currentPromptIndex = undefined;

      if (!res.success && !res.cancelled && retryAttempt < (payload.maxRetries ?? 5)) {
        group.retryCountByIndex[idx] = retryAttempt + 1;
        if (!group.pendingIndexes.includes(idx)) group.pendingIndexes.unshift(idx);
        broadcastGroupStatus(group);
        continue;
      }

      group.completedPromptIndexes.add(idx);
      group.results.push({
        index: idx,
        promptIndex,
        success: res.success,
        downloadComplete: !res.success,
        steps: res.steps,
        error: res.error,
        cancelled: Boolean(group.isCancelling),
      });

      if (res.success && res.tileIds?.length > 0) {
        const dlRetry = (group.downloadRetryCountByIndex || {})[idx] || 0;
        const item = {
          tileIds: res.tileIds,
          config: { ...basePayload },
          promptIndex: basePayload.promptIndex,
          index: idx,
          retryCount: dlRetry,
        };
        group.downloadItems.push(item);
        downloadQueue.push({
          id: group.id,
          items: [item],
          status: 'queued',
          isCancelling: Boolean(group.isCancelling),
        });
      }

      group.processedCount += 1;
      broadcastGroupStatus(group);
      if (group.isCancelling) return;
    } catch (err) {
      group.currentPromptIndex = undefined;
      group.completedPromptIndexes.add(idx);
      group.results.push({
        index: idx,
        promptIndex,
        success: false,
        downloadComplete: true,
        error: err instanceof Error ? err.message : 'Unknown error',
      });
      group.processedCount += 1;
      broadcastGroupStatus(group);
      if (group.isCancelling) return;
    }
  }
}

function markDownloadDone(item, groupId) {
  const group = promptQueue.find((g) => g.id === groupId);
  if (!group) return;
  const idx = item.index ?? item.config?.promptIndex ?? 0;
  const r = group.results.find((res) => res.index === idx);
  if (r) r.downloadComplete = true;
  broadcastGroupStatus(group);
}

function markDownloadFailed(item, groupId, errorMsg) {
  const group = promptQueue.find((g) => g.id === groupId);
  if (!group) return;
  const idx = item.index ?? item.config?.promptIndex ?? 0;
  group.results = group.results.filter((res) => res.index !== idx);
  group.results.push({
    index: idx,
    promptIndex: item.config?.promptIndex ?? idx,
    success: false,
    downloadComplete: true,
    error: errorMsg || 'Download failed',
  });
  broadcastGroupStatus(group);
}

function retryOrFailDownload(item, groupId) {
  const maxRetries = item.config?.maxRetries ?? 5;
  const currentRetry = item.retryCount ?? 0;
  const idx = item.index ?? item.config?.promptIndex ?? 0;
  const group = promptQueue.find((g) => g.id === groupId);

  if (currentRetry < maxRetries && group && group.status === 'running') {
    group.downloadRetryCountByIndex = group.downloadRetryCountByIndex || {};
    group.downloadRetryCountByIndex[idx] = (group.downloadRetryCountByIndex[idx] || 0) + 1;
    group.results = group.results.filter((res) => res.index !== idx);
    group.completedPromptIndexes.delete(idx);
    group.processedCount = Math.max(0, group.processedCount - 1);
    if (!group.pendingIndexes.includes(idx)) group.pendingIndexes.unshift(idx);
    broadcastGroupStatus(group);
    return;
  }

  if (group) {
    group.results = group.results.filter((res) => res.index !== idx);
    group.results.push({
      index: idx,
      promptIndex: item.config?.promptIndex ?? idx,
      success: false,
      downloadComplete: true,
      error: `Exceeded maxRetries (${maxRetries})`,
    });
    group.completedPromptIndexes.add(idx);
    broadcastGroupStatus(group);
  }
}

async function clearRecoveryState() {
  try {
    await chrome.storage.local.remove(STORAGE_KEYS.QUEUE_RECOVERY);
  } catch {
    // Ignore
  }
}

async function saveRecoveryAndReload() {
  try {
    const state = {
      promptGroups: promptQueue.map((g) => {
        const { sendResponse: _sr, completedPromptIndexes, ...rest } = g;
        return { ...rest, completedPromptIndexes: Array.from(completedPromptIndexes || []) };
      }),
      resultGroups: downloadQueue.map((d) => ({ ...d })),
      timestamp: Date.now(),
    };
    await chrome.storage.local.set({ [STORAGE_KEYS.QUEUE_RECOVERY]: state });
  } catch {
    // Ignore
  }
  await sleep(500);
  window.location.reload();
  await new Promise(() => {});
}

async function restoreRecoveryState() {
  try {
    const raw = (await chrome.storage.local.get(STORAGE_KEYS.QUEUE_RECOVERY))[STORAGE_KEYS.QUEUE_RECOVERY];
    if (!raw || !Array.isArray(raw.promptGroups) || raw.promptGroups.length === 0) return null;
    if (Date.now() - raw.timestamp > 3_600_000) {
      await clearRecoveryState();
      return null;
    }
    return {
      promptGroups: raw.promptGroups.map((g) => ({
        ...g,
        completedPromptIndexes: new Set(g.completedPromptIndexes || []),
        sendResponse: () => {},
      })),
      resultGroups: (raw.resultGroups || []).map((d) => ({ ...d })),
    };
  } catch {
    return null;
  }
}

function cancelGroup(groupId) {
  const idx = promptQueue.findIndex((g) => g.id === groupId);
  if (idx === -1) return { success: false, error: 'Prompt group not found' };
  const group = promptQueue[idx];

  if (group.status === 'queued') {
    group.status = 'cancelled';
    promptQueue.splice(idx, 1);
    broadcastGroupStatus(group);
    group.sendResponse({ success: false, cancelled: true, results: [] });
    return { success: true, cancelled: true };
  }
  if (group.status === 'running') {
    group.isCancelling = true;
    broadcastGroupStatus(group);
    downloadQueue.filter((d) => d.id === groupId).forEach((d) => {
      d.isCancelling = true;
    });
    return { success: true, cancelling: true };
  }
  return { success: false, error: 'Prompt group already finished' };
}

async function processGroup(group) {
  const selectors = await getSelectors();

  for (;;) {
    if (group.isCancelling) {
      group.status = 'cancelled';
      const results = group.results;
      promptQueue.shift();
      broadcastGroupStatus(group);
      group.sendResponse({ success: false, cancelled: true, results });
      activeGroupId = null;
      await restoreUserZoom();
      return;
    }

    if (group.pendingIndexes.length > 0) {
      await runGroupWorker(group, selectors).catch(() => {});
    }

    while (downloadQueue.some((d) => d.id === group.id)) {
      await waitMs(200);
    }

    if (group.pendingIndexes.length === 0) {
      group.status = 'completed';
      const allOk = group.results.every((r) => r.success);
      const results = group.results;
      promptQueue.shift();
      broadcastGroupStatus(group);
      group.sendResponse({ success: allOk, results });
      activeGroupId = null;
      await restoreUserZoom();
      return;
    }
  }
}

async function startQueueLoops() {
  const recovered = await restoreRecoveryState();
  if (recovered) {
    await clearRecoveryState();
    await sleep(500);
    promptQueue.length = 0;
    promptQueue.push(...recovered.promptGroups);
    downloadQueue.length = 0;
    downloadQueue.push(...recovered.resultGroups);
    for (const g of promptQueue) {
      const missing = g.payloads
        .map((_, idx) => idx)
        .filter((idx) => !g.completedPromptIndexes.has(idx) && !g.pendingIndexes.includes(idx));
      if (missing.length > 0) g.pendingIndexes.unshift(...missing);
      g.currentPromptIndex = undefined;
      g.processedCount = g.completedPromptIndexes.size;
      broadcastGroupStatus(g);
    }
  } else {
    chrome.runtime.sendMessage({ type: MSG.CONTENT_SCRIPT_RESET }).catch(() => {});
  }

  // Prompt group loop
  (async () => {
    for (;;) {
      if (promptQueue.length === 0) {
        await waitMs(1000);
        continue;
      }
      const group = promptQueue[0];
      if (!group) continue;
      if (group.status === 'cancelled') {
        promptQueue.shift();
        broadcastGroupStatus(group);
        group.sendResponse({ success: false, cancelled: true, results: [] });
        continue;
      }

      activeGroupId = group.id;
      group.status = 'running';
      broadcastGroupStatus(group);
      await captureUserZoom();
      const targetZoom = group.payloads[0]?.automationZoom ?? 0.5;
      await setPageZoom(targetZoom);

      try {
        await processGroup(group);
      } catch (err) {
        group.status = 'error';
        broadcastGroupStatus(group);
        group.sendResponse({
          success: false,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
        await restoreUserZoom();
      }
      if (promptQueue.length === 0) {
        await detachDebugger();
      }
    }
  })();

  // Download monitor loop
  (async () => {
    for (;;) {
      if (downloadQueue.length === 0) {
        await waitMs(1000);
        continue;
      }
      const dlJob = downloadQueue[0];
      if (!dlJob) continue;
      dlJob.status = 'running';
      const selectors = await getSelectors();

      for (const item of dlJob.items) {
        if (dlJob.isCancelling) break;
        const res = await monitorAndDownloadTileIds(
          item.tileIds,
          item.config,
          () => Boolean(dlJob.isCancelling),
          selectors
        );

        if (res.success) {
          if (
            res.extractedFrame !== undefined ||
            res.nextPromptEditImage !== undefined ||
            res.tileIds !== undefined
          ) {
            const parentGroup = promptQueue.find((g) => g.id === dlJob.id);
            if (parentGroup) {
              const nextIdx = (item.index ?? item.config?.promptIndex ?? 0) + 1;
              if (nextIdx < parentGroup.payloads.length) {
                parentGroup.payloads[nextIdx] = {
                  ...parentGroup.payloads[nextIdx],
                  outputPreviousPrompt: {
                    extractedFrame: res.extractedFrame,
                    nextPromptEditImage: res.nextPromptEditImage,
                    tileIds: res.tileIds,
                  },
                };
              }
            }
          }
          markDownloadDone(item, dlJob.id);
        } else if (res.cancelled) {
          markDownloadFailed(item, dlJob.id, res.error ?? 'Download cancelled');
        } else {
          retryOrFailDownload(item, dlJob.id);
          const parentGroup = promptQueue.find((g) => g.id === dlJob.id);
          const idx = item.index ?? item.config?.promptIndex ?? 0;
          const willRetry = parentGroup?.pendingIndexes.includes(idx);
          if (res.shouldReload && willRetry) {
            downloadQueue.shift();
            await saveRecoveryAndReload();
            return;
          }
        }
      }

      dlJob.status = 'completed';
      downloadQueue.shift();
    }
  })();
}

function injectMainWorldInterceptor() {
  const existing = document.querySelector('script[data-flow-v1-interceptor="true"]');
  if (existing) return;
  const script = document.createElement('script');
  script.src = chrome.runtime.getURL('src/content/upload-interceptor.js');
  script.type = 'module';
  script.dataset.flowV1Interceptor = 'true';
  (document.head || document.documentElement).appendChild(script);
  script.remove();
}

export function onExecute() {
  resetSessionFlags();
  injectMainWorldInterceptor();
  startQueueLoops();

  if (isFlowUrl()) {
    setPageZoom(0.8);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg?.type) {
      case MSG.PREPARE_IMAGE: {
        const { id, data } = msg;
        if (id && data) {
          preparedImages[id] = data;
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'Missing image ID or data' });
        }
        return true;
      }

      case MSG.PREPARE_IMAGE_CHUNK: {
        const { id, chunk, chunkIndex, totalChunks } = msg;
        const key = `img-${id}`;
        if (!chunkBuffers[key]) {
          chunkBuffers[key] = { chunks: Array(totalChunks).fill(''), totalChunks };
        }
        const buf = chunkBuffers[key];
        buf.chunks[chunkIndex] = chunk;
        const received = buf.chunks.filter((c) => c !== '').length;
        if (received === totalChunks) {
          try {
            preparedImages[id] = JSON.parse(buf.chunks.join(''));
            delete chunkBuffers[key];
            sendResponse({ success: true });
          } catch {
            sendResponse({ success: false, error: 'Failed to assemble image chunks' });
          }
        } else {
          sendResponse({ success: true, chunkReceived: true, receivedCount: received, totalChunks });
        }
        return true;
      }

      case MSG.AUTO_FILL_FLOW: {
        const {
          payloads,
          groupId,
          concurrentPrompts,
          promptDelaySecondsMin,
          promptDelaySecondsMax,
        } = msg;

        const id = groupId || `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const resolvedPayloads = (payloads || []).map((p) => {
          if (Array.isArray(p.imageIds)) {
            const imgs = p.imageIds.map((imgId) => preparedImages[imgId]).filter(Boolean);
            return { ...p, images: imgs, groupId: id };
          }
          return { ...p, groupId: id };
        });

        const group = {
          id,
          payloads: resolvedPayloads,
          concurrentPrompts: concurrentPrompts || 1,
          promptDelaySecondsMin: promptDelaySecondsMin || 0,
          promptDelaySecondsMax: promptDelaySecondsMax || 0,
          sendResponse,
          status: 'queued',
          createdAt: Date.now(),
          processedCount: 0,
          totalCount: resolvedPayloads.length,
          isCancelling: false,
          results: [],
          pendingIndexes: resolvedPayloads.map((_, idx) => idx),
          completedPromptIndexes: new Set(),
          retryCountByIndex: {},
          downloadRetryCountByIndex: {},
          downloadItems: [],
        };

        promptQueue.push(group);
        broadcastGroupStatus(group);
        sendResponse({ success: true });
        return true;
      }

      case MSG.CANCEL_PROMPT_GROUP: {
        sendResponse(cancelGroup(msg.groupId));
        return true;
      }

      case MSG.CANCEL_PROMPT_GROUPS: {
        const ids = msg.groupIds ?? [];
        const targets = promptQueue.filter((g) => ids.includes(g.id));
        const ordered = [
          ...targets.filter((g) => g.status !== 'running'),
          ...targets.filter((g) => g.status === 'running'),
        ];
        sendResponse({
          success: true,
          results: ordered.map((g) => ({ groupId: g.id, ...cancelGroup(g.id) })),
        });
        return true;
      }

      case MSG.CHECK_FLOW_PAGE: {
        sendResponse({ isFlowPage: isFlowUrl() });
        return true;
      }

      case MSG.SCAN_CHARACTERS: {
        (async () => {
          const selectors = await getSelectors();
          if (queryAll(selectors.charactersTabButton).length === 0) return [];
          await clickElement(selectors.charactersTabButton, 'Open Characters tab');
          await waitForElement(selectors.charactersNameSelector);
          return queryAll(selectors.charactersNameSelector)
            .map((el) => el.getAttribute('alt') || (el.textContent || '').trim())
            .filter(Boolean);
        })()
          .then((characters) => sendResponse({ characters }))
          .catch(() => sendResponse({ characters: [] }));
        return true;
      }

      default:
        return false;
    }
  });
}
