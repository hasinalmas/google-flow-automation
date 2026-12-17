import {
  APP_INFO,
  STORAGE_KEYS,
  DEFAULT_SETTINGS,
  VIDEO_PROMPT_OPTIONS,
  IMAGE_PROMPT_OPTIONS,
  MSG,
  isConcatOption,
} from '../../config/constants.js';
import {
  sendJobToFlow,
  cancelJobGroups,
  scanFlowCharacters,
  findFlowTabId,
  openOrFocusFlowTab,
} from '../shared/messaging.js';
import {
  initBackgroundMode,
  requestTabShare,
  stopAllBackgroundMode,
} from '../shared/background-run.js';
import {
  HANDLES,
  ALLOWED_CONNECTIONS,
  NODE_PORTS,
  isExtendEdge,
  splitPrompts,
  getPromptsForNode,
  getCharactersForNode,
  computeAutoLabels,
  getChainRoot,
  compileWorkflow,
  createNodeInputSignature,
  lastFrameKey,
} from './compiler.js';
import { arrangeWorkflowNodes } from './layout.js';

const $ = (id) => document.getElementById(id);

const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const NODE_CATALOG = [
  {
    type: 'prompt',
    title: 'Enter prompt',
    desc: 'Text prompts separated by blank lines.',
    color: '#38bdf8',
    width: 240,
    defaultHeight: 195,
  },
  {
    type: 'image',
    title: 'Upload image / Characters',
    desc: 'Reference images & scanned characters.',
    color: '#34d399',
    width: 236,
    defaultHeight: 240,
  },
  {
    type: 'generateImage',
    title: 'Generate Image',
    desc: 'Text-to-Image or Image-to-Image.',
    color: '#a78bfa',
    width: 340,
    defaultHeight: 330,
  },
  {
    type: 'generateVideo',
    title: 'Generate Video',
    desc: 'Text, frames, or components to video.',
    color: '#fbbf24',
    width: 350,
    defaultHeight: 350,
  },
];

const ACTIVE_STATUSES = new Set(['waiting', 'queued', 'generating', 'rendering']);

const appState = {
  workflowsIndex: { activeId: null, workflows: [] },
  nodes: [],
  edges: [],
  viewport: { x: 80, y: 60, zoom: 1 },
  selectedIds: new Set(),
  settings: { ...DEFAULT_SETTINGS },
  scannedCharacters: [],
  siteTabId: null,
  resultItems: [], // { groupId, payloadIndex, promptIndex, nodeId, prompt, kind, status, retries, error, media, inputKey }
  waitingGroups: [], // { key, groupId, dependsOn, nodeIds }
  activeGroupIds: new Set(),
  isSending: false,
  undoStack: [],
  redoStack: [],
  clipboard: null,
  renamingId: null,
  dragEdge: null, // { source, sourceHandle, cursorX, cursorY }
  isDraggingNode: false,
  isPanning: false,
  lastPointerStage: { x: 300, y: 200 },
  detailsOpen: false,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(summary, detail = '', level = 'info', life = 4500) {
  const host = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast--${level}`;
  el.innerHTML = `<div style="flex:1"><strong>${escapeHtml(summary)}</strong>${
    detail ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px">${escapeHtml(detail)}</div>` : ''
  }</div>`;
  host.appendChild(el);
  setTimeout(() => el.remove(), life);
}

// --- Storage & Library ---

function wfKey(id) {
  return `${STORAGE_KEYS.WORKFLOW_PREFIX}${id}`;
}

async function saveLibraryIndex() {
  await chrome.storage.local.set({
    [STORAGE_KEYS.WORKFLOW_INDEX]: JSON.parse(JSON.stringify(appState.workflowsIndex)),
  });
}

let saveTimer = null;
function scheduleSaveCurrentWorkflow() {
  $('wf-save-status').textContent = 'Saving...';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await saveCurrentWorkflowNow();
  }, 400);
}

async function saveCurrentWorkflowNow() {
  const activeId = appState.workflowsIndex.activeId;
  if (!activeId) return;
  try {
    const payload = {
      version: 1,
      nodes: appState.nodes,
      edges: appState.edges,
    };
    await chrome.storage.local.set({ [wfKey(activeId)]: JSON.parse(JSON.stringify(payload)) });
    const entry = appState.workflowsIndex.workflows.find((w) => w.id === activeId);
    if (entry) {
      entry.updatedAt = Date.now();
      await saveLibraryIndex();
    }
    $('wf-save-status').textContent = 'All changes saved';
  } catch {
    $('wf-save-status').textContent = 'Save error (storage full?)';
  }
}

function makeExampleWorkflow() {
  return {
    version: 1,
    nodes: [
      {
        id: 'p1',
        type: 'prompt',
        position: { x: 40, y: 40 },
        data: {
          label: 'Scene 1',
          text: 'A cinematic drone shot flying over a misty pine forest at sunrise, golden light breaking through the fog.',
        },
      },
      {
        id: 'p2',
        type: 'prompt',
        position: { x: 40, y: 280 },
        data: {
          label: 'Scene 2',
          text: 'The camera descends through the trees and reveals a wooden cabin with smoke rising from the chimney.',
        },
      },
      {
        id: 'p3',
        type: 'prompt',
        position: { x: 40, y: 520 },
        data: {
          label: 'Poster',
          text: 'A minimalist travel poster of a misty pine forest at sunrise, warm colors, clean typography space.',
        },
      },
      {
        id: 'v1',
        type: 'generateVideo',
        position: { x: 380, y: 40 },
        data: { label: '', promptOptions: {} },
      },
      {
        id: 'v2',
        type: 'generateVideo',
        position: { x: 800, y: 220 },
        data: { label: '', promptOptions: {} },
      },
      {
        id: 'i1',
        type: 'generateImage',
        position: { x: 380, y: 520 },
        data: { label: '', promptOptions: {} },
      },
    ],
    edges: [
      { id: 'e1', source: 'p1', sourceHandle: HANDLES.prompt, target: 'v1', targetHandle: HANDLES.prompt },
      { id: 'e2', source: 'p2', sourceHandle: HANDLES.prompt, target: 'v2', targetHandle: HANDLES.prompt },
      { id: 'e3', source: 'v1', sourceHandle: HANDLES.extend, target: 'v2', targetHandle: HANDLES.components },
      { id: 'e4', source: 'p3', sourceHandle: HANDLES.prompt, target: 'i1', targetHandle: HANDLES.prompt },
    ],
  };
}

function remapIds(workflow) {
  const idMap = new Map(workflow.nodes.map((n) => [n.id, uid('node')]));
  return {
    version: 1,
    nodes: workflow.nodes.map((n) => ({ ...JSON.parse(JSON.stringify(n)), id: idMap.get(n.id) })),
    edges: workflow.edges
      .filter((e) => idMap.has(e.source) && idMap.has(e.target))
      .map((e) => ({
        ...JSON.parse(JSON.stringify(e)),
        id: uid('edge'),
        source: idMap.get(e.source),
        target: idMap.get(e.target),
      })),
  };
}

function uniqueWorkflowName(base) {
  const existing = new Set(appState.workflowsIndex.workflows.map((w) => w.name));
  if (!existing.has(base)) return base;
  let n = 2;
  while (existing.has(`${base} (${n})`)) n++;
  return `${base} (${n})`;
}

async function createWorkflow(name, data = { version: 1, nodes: [], edges: [] }) {
  const now = Date.now();
  const item = { id: uid('wf'), name: uniqueWorkflowName(name), createdAt: now, updatedAt: now };
  await chrome.storage.local.set({ [wfKey(item.id)]: JSON.parse(JSON.stringify(data)) });
  appState.workflowsIndex.workflows.unshift(item);
  appState.workflowsIndex.activeId = item.id;
  await saveLibraryIndex();
  loadGraphIntoCanvas(data);
  renderLibrary();
}

async function openWorkflowById(id) {
  await saveCurrentWorkflowNow();
  appState.workflowsIndex.activeId = id;
  await saveLibraryIndex();
  const stored = await chrome.storage.local.get(wfKey(id));
  const wf = stored[wfKey(id)] || { version: 1, nodes: [], edges: [] };
  loadGraphIntoCanvas(wf);
  renderLibrary();
}

function loadGraphIntoCanvas(wf) {
  appState.nodes = JSON.parse(JSON.stringify(wf.nodes || []));
  appState.edges = JSON.parse(JSON.stringify(wf.edges || []));
  appState.selectedIds.clear();
  appState.undoStack = [];
  appState.redoStack = [];
  pushUndoSnapshot();
  renderAll();
  fitView();
}

// --- Undo / Redo ---

function graphSnapshot() {
  return JSON.stringify({ nodes: appState.nodes, edges: appState.edges });
}

function pushUndoSnapshot() {
  const snap = graphSnapshot();
  if (appState.undoStack[appState.undoStack.length - 1] === snap) return;
  appState.undoStack.push(snap);
  if (appState.undoStack.length > 60) appState.undoStack.shift();
  appState.redoStack = [];
  updateUndoButtons();
}

function undo() {
  if (appState.undoStack.length <= 1) return;
  const current = appState.undoStack.pop();
  appState.redoStack.push(current);
  const prev = JSON.parse(appState.undoStack[appState.undoStack.length - 1]);
  appState.nodes = prev.nodes;
  appState.edges = prev.edges;
  appState.selectedIds.clear();
  scheduleSaveCurrentWorkflow();
  renderAll();
  updateUndoButtons();
}

function redo() {
  if (appState.redoStack.length === 0) return;
  const nextSnap = appState.redoStack.pop();
  appState.undoStack.push(nextSnap);
  const next = JSON.parse(nextSnap);
  appState.nodes = next.nodes;
  appState.edges = next.edges;
  appState.selectedIds.clear();
  scheduleSaveCurrentWorkflow();
  renderAll();
  updateUndoButtons();
}

function updateUndoButtons() {
  $('btn-undo').disabled = appState.undoStack.length <= 1;
  $('btn-redo').disabled = appState.redoStack.length === 0;
}

// --- Results & Execution Helpers ---

function resultItemsForNode(nodeId) {
  return appState.resultItems.filter((i) => i.nodeId === nodeId);
}

function finishedItemsOf(nodeId) {
  return appState.resultItems
    .filter((i) => i.nodeId === nodeId && i.status === 'done' && i.media?.length > 0)
    .sort((a, b) => a.payloadIndex - b.payloadIndex);
}

function generatedMediaFor(nodeId) {
  return finishedItemsOf(nodeId)
    .map((item) => ({
      item,
      data:
        (item.kind === 'video'
          ? item.media[0].playable || item.media[0].url
          : item.media[0].full || item.media[0].url || item.media[0].preview) ?? '',
    }))
    .filter((x) => Boolean(x.data))
    .map(({ item, data }, idx) => {
      const ext =
        item.kind === 'video'
          ? data.match(/^data:video\/(\w+)/)?.[1] ?? data.match(/\.(\w+)$/)?.[1] ?? 'mp4'
          : 'png';
      return {
        id: `gen-${item.groupId}-${item.payloadIndex}`,
        name: `${item.kind === 'video' ? 'video' : 'image'}_${item.nodeId}_${idx + 1}.${ext}`,
        base64: data,
      };
    });
}

function isNodeFinished(nodeId) {
  const items = resultItemsForNode(nodeId);
  return items.length > 0 && items.every((i) => i.status === 'done' && i.media?.length > 0);
}

function isNodeBusy(nodeId) {
  return resultItemsForNode(nodeId).some((i) => ACTIVE_STATUSES.has(i.status));
}

function resultStamp(nodeId) {
  return finishedItemsOf(nodeId)
    .map((i) => `${i.groupId}:${i.payloadIndex}:${i.media[0]?.url ?? i.media[0]?.preview?.length ?? ''}`)
    .join(',');
}

function hasFullMedia(nodeId) {
  return finishedItemsOf(nodeId).every((i) =>
    Boolean((i.kind === 'video' ? i.media[0]?.playable : i.media[0]?.full) || i.media[0]?.url)
  );
}

async function extractVideoLastFrameData(mediaItem, name) {
  const src = mediaItem.playable || mediaItem.url;
  if (!src) throw new Error('No video available');
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  if (!src.startsWith('data:')) video.crossOrigin = 'anonymous';

  const waitEvent = (ev) =>
    new Promise((resolve, reject) => {
      video.addEventListener(ev, () => resolve(), { once: true });
      video.addEventListener('error', () => reject(new Error('Could not load video')), { once: true });
    });

  const meta = waitEvent('loadedmetadata');
  video.src = src;
  await meta;
  const seeked = waitEvent('seeked');
  video.currentTime = Math.max(0, (video.duration || 0) - 0.05);
  await seeked;

  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth || 1280;
  canvas.height = video.videoHeight || 720;
  canvas.getContext('2d').drawImage(video, 0, 0);
  const base64 = canvas.toDataURL('image/png');
  video.removeAttribute('src');
  video.load();
  return { id: uid('frame'), name, base64 };
}

function buildProducedMediaMap() {
  const map = new Map();
  for (const n of appState.nodes) {
    if ((n.type === 'generateImage' || n.type === 'generateVideo') && isNodeFinished(n.id)) {
      const m = generatedMediaFor(n.id);
      if (m.length > 0) map.set(n.id, m);
    }
  }
  return map;
}

function getCompilationState() {
  const produced = buildProducedMediaMap();
  const full = compileWorkflow(appState.nodes, appState.edges, appState.settings, produced);
  const sigFn = createNodeInputSignature(appState.nodes, appState.edges, resultStamp);
  const dirty = new Set();

  for (const g of full.groups) {
    const upToDate = g.nodeIds.every(
      (id) => isNodeFinished(id) && resultItemsForNode(id).every((i) => i.inputKey === sigFn(id))
    );
    if (!upToDate) dirty.add(g);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const g of full.groups) {
      if (dirty.has(g)) continue;
      const missingMedia = !g.nodeIds.every(hasFullMedia);
      const upstreamDirty = [...dirty].some((d) =>
        d.dependsOn.some((depId) => g.nodeIds.includes(depId))
      );
      if (missingMedia || upstreamDirty) {
        dirty.add(g);
        changed = true;
      }
    }
  }

  const runnableGroups = full.groups.filter((g) => dirty.has(g));
  return {
    full,
    runnableGroups,
    skippedCount: full.groups.length - runnableGroups.length,
    totalRunnablePrompts: runnableGroups.reduce((acc, g) => acc + g.payloads.length, 0),
    sigFn,
  };
}

async function gatherUpstreamMedia(depNodeIds, targetNodeIds) {
  const map = new Map();
  for (const srcId of depNodeIds) {
    const outHandles = new Set(
      appState.edges
        .filter((e) => e.source === srcId && targetNodeIds.includes(e.target))
        .map((e) => (isExtendEdge(e) ? 'continue' : e.sourceHandle === HANDLES.extend ? 'lastFrame' : 'results'))
    );
    if (outHandles.has('results')) {
      const media = generatedMediaFor(srcId);
      if (media.length === 0) throw new Error(`Source node ${srcId} produced no media.`);
      map.set(srcId, media);
    }
    if (outHandles.has('lastFrame')) {
      const frames = await Promise.all(
        finishedItemsOf(srcId).map((item) =>
          extractVideoLastFrameData(item.media[0], `last_frame_${item.promptIndex}.png`)
        )
      );
      if (frames.length === 0) throw new Error(`Could not extract last frame from ${srcId}.`);
      map.set(lastFrameKey(srcId), frames);
    }
  }
  return map;
}

function enqueueGroupResults(groups) {
  const targetNodeIds = new Set(groups.flatMap((g) => g.payloadNodeIds));
  appState.resultItems = appState.resultItems.filter((i) => !targetNodeIds.has(i.nodeId));
  for (const g of groups) {
    g.payloads.forEach((p, idx) => {
      appState.resultItems.push({
        groupId: g.groupId,
        payloadIndex: idx,
        promptIndex: Number(p.promptIndex),
        nodeId: g.payloadNodeIds[idx],
        prompt: String(p.prompt ?? ''),
        kind: g.mode.includes('ToVideo') ? 'video' : 'image',
        status: g.dependsOn.length > 0 ? 'waiting' : 'queued',
        retries: 0,
        media: [],
      });
    });
  }
}

function setGroupStatus(groupId, status, error) {
  for (const item of appState.resultItems) {
    if (item.groupId === groupId && ACTIVE_STATUSES.has(item.status)) {
      item.status = status;
      if (error) item.error = error;
    }
  }
}

async function dispatchGroup(group, sigFn) {
  if (!appState.siteTabId) {
    throw new Error('Open Google Flow in a browser tab first.');
  }
  for (const item of appState.resultItems) {
    if (group.nodeIds.includes(item.nodeId)) {
      item.inputKey = sigFn(item.nodeId);
    }
  }
  await sendJobToFlow(group.payloads, {
    concurrentPrompts: group.hasConcat ? 1 : appState.settings.concurrentPrompts,
    promptDelaySecondsMin: appState.settings.promptDelaySecondsMin,
    promptDelaySecondsMax: appState.settings.promptDelaySecondsMax,
    groupId: group.groupId,
    tabId: appState.siteTabId,
  });
  appState.activeGroupIds.add(group.groupId);
}

async function checkWaitingGroups() {
  if (appState.waitingGroups.length === 0) return;
  const sigFn = createNodeInputSignature(appState.nodes, appState.edges, resultStamp);

  for (const wg of [...appState.waitingGroups]) {
    const depStates = wg.dependsOn.map((depId) => {
      const items = resultItemsForNode(depId);
      if (items.length === 0 || items.some((i) => i.status === 'error' || i.status === 'cancelled')) {
        return 'failed';
      }
      if (items.every((i) => i.status === 'done')) return 'done';
      return 'pending';
    });

    if (depStates.includes('failed')) {
      appState.waitingGroups = appState.waitingGroups.filter((x) => x.groupId !== wg.groupId);
      setGroupStatus(wg.groupId, 'error', 'Upstream node failed or was stopped');
      renderNodes();
      continue;
    }

    if (depStates.every((s) => s === 'done')) {
      appState.waitingGroups = appState.waitingGroups.filter((x) => x.groupId !== wg.groupId);
      try {
        const mediaMap = await gatherUpstreamMedia(wg.dependsOn, wg.nodeIds);
        const compiled = compileWorkflow(appState.nodes, appState.edges, appState.settings, mediaMap);
        const match = compiled.groups.find((g) => g.nodeIds.join('|') === wg.key);
        if (!match) {
          setGroupStatus(wg.groupId, 'error', 'Workflow changed while waiting');
        } else {
          setGroupStatus(wg.groupId, 'queued');
          await dispatchGroup({ ...match, groupId: wg.groupId }, sigFn);
        }
      } catch (err) {
        setGroupStatus(wg.groupId, 'error', err.message);
      }
      renderNodes();
    }
  }
}

async function runAllWorkflow() {
  const comp = getCompilationState();
  const errors = comp.full.issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    showToast('Fix workflow issues', `${errors.length} error(s) found. Check Details.`, 'warn');
    appState.detailsOpen = true;
    renderDetailsDrawer();
    return;
  }
  if (comp.runnableGroups.length === 0) {
    showToast('Everything up to date', 'All Generate nodes already have up-to-date results.', 'info');
    return;
  }
  if (!appState.siteTabId) {
    showToast('No Google Flow tab found', 'Open flow.google.com in a tab first.', 'warn');
    return;
  }

  appState.isSending = true;
  renderRunControls();

  const groups = comp.runnableGroups.map((g) => ({ ...g, groupId: uid('wfgrp') }));
  enqueueGroupResults(groups);

  for (const g of groups) {
    if (g.dependsOn.length > 0) {
      appState.waitingGroups.push({
        key: g.nodeIds.join('|'),
        groupId: g.groupId,
        dependsOn: g.dependsOn,
        nodeIds: g.nodeIds,
      });
    }
  }

  try {
    for (const g of groups.filter((x) => x.dependsOn.length === 0)) {
      await dispatchGroup(g, comp.sigFn);
    }
    showToast(
      'Workflow sent to Google Flow',
      `${groups.length} group(s), ${comp.totalRunnablePrompts} prompt(s) queued.`,
      'success'
    );
  } catch (err) {
    for (const g of groups) {
      if (g.dependsOn.length === 0 && !appState.activeGroupIds.has(g.groupId)) {
        setGroupStatus(g.groupId, 'error', err.message);
      }
    }
    showToast('Failed to send workflow', err.message, 'error', 7000);
  } finally {
    appState.isSending = false;
    renderAll();
  }
}

async function runSingleGeneratorNode(nodeId) {
  if (!appState.siteTabId) {
    showToast('No Google Flow tab found', 'Open flow.google.com in a tab first.', 'warn');
    return;
  }
  const comp = getCompilationState();
  const upstreams = [
    ...new Set(
      appState.edges
        .filter(
          (e) =>
            e.target === nodeId &&
            (e.targetHandle === HANDLES.image || e.targetHandle === HANDLES.components)
        )
        .map((e) => e.source)
        .filter((id) => {
          const t = appState.nodes.find((n) => n.id === id)?.type;
          return t === 'generateImage' || t === 'generateVideo';
        })
    ),
  ];

  let mediaMap = new Map();
  try {
    mediaMap = await gatherUpstreamMedia(upstreams, [nodeId]);
  } catch (err) {
    showToast('Missing upstream output', err.message, 'error');
    return;
  }

  let previousFrame;
  for (const srcId of upstreams) {
    if (appState.edges.some((e) => e.source === srcId && e.target === nodeId && isExtendEdge(e))) {
      const latest = finishedItemsOf(srcId).slice(-1)[0];
      if (!latest) {
        showToast('Run previous video first', '', 'warn');
        return;
      }
      try {
        previousFrame = await extractVideoLastFrameData(latest.media[0], 'prev_last_frame.png');
      } catch (err) {
        showToast('Could not extract last frame', err.message, 'error');
        return;
      }
    }
  }

  const singleComp = compileWorkflow(appState.nodes, appState.edges, appState.settings, mediaMap, {
    nodeId,
    previousFrame,
  });
  const grp = singleComp.groups[0];
  const errIssue = singleComp.issues.find((i) => i.severity === 'error');
  if (!grp || errIssue) {
    showToast('Cannot run node', errIssue?.message || 'Invalid configuration', 'error');
    return;
  }

  const runnable = { ...grp, dependsOn: [], groupId: uid('wfnode') };
  enqueueGroupResults([runnable]);
  renderNodes();

  try {
    await dispatchGroup(runnable, comp.sigFn);
    showToast('Node queued', `${runnable.payloads.length} prompt(s) sent.`, 'success');
  } catch (err) {
    setGroupStatus(runnable.groupId, 'error', err.message);
    showToast('Run failed', err.message, 'error');
  }
  renderAll();
}

async function stopAllRuns() {
  for (const wg of appState.waitingGroups) {
    setGroupStatus(wg.groupId, 'cancelled');
  }
  appState.waitingGroups = [];
  const runningIds = [...new Set(appState.resultItems.filter((i) => ACTIVE_STATUSES.has(i.status)).map((i) => i.groupId))];
  if (runningIds.length > 0 && appState.siteTabId) {
    await cancelJobGroups(runningIds, appState.siteTabId).catch(() => {});
  }
  renderAll();
}

// --- Canvas Rendering & Interactions ---

function getNodeDim(node) {
  const meta = NODE_CATALOG.find((c) => c.type === node.type) || NODE_CATALOG[0];
  const domEl = document.querySelector(`.wf-node[data-node-id="${node.id}"]`);
  return {
    width: domEl ? domEl.offsetWidth : meta.width,
    height: domEl ? domEl.offsetHeight : meta.defaultHeight,
  };
}

function applyViewportTransform() {
  const { x, y, zoom } = appState.viewport;
  $('canvas-stage').style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  const grid = $('canvas-grid');
  grid.style.backgroundPosition = `${x}px ${y}px`;
  grid.style.backgroundSize = `${20 * zoom}px ${20 * zoom}px`;
  $('zoom-label').textContent = `${Math.round(zoom * 100)}%`;
}

function fitView() {
  if (appState.nodes.length === 0) {
    appState.viewport = { x: 80, y: 60, zoom: 1 };
    applyViewportTransform();
    return;
  }
  const vpRect = $('canvas-viewport').getBoundingClientRect();
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const n of appState.nodes) {
    const dim = getNodeDim(n);
    minX = Math.min(minX, n.position.x);
    minY = Math.min(minY, n.position.y);
    maxX = Math.max(maxX, n.position.x + dim.width);
    maxY = Math.max(maxY, n.position.y + dim.height);
  }
  const pad = 70;
  const contentW = Math.max(200, maxX - minX);
  const contentH = Math.max(200, maxY - minY);
  const zoom = Math.max(0.25, Math.min(1, Math.min((vpRect.width - pad * 2) / contentW, (vpRect.height - pad * 2) / contentH)));
  appState.viewport = {
    x: Math.round((vpRect.width - contentW * zoom) / 2 - minX * zoom),
    y: Math.round((vpRect.height - contentH * zoom) / 2 - minY * zoom),
    zoom,
  };
  applyViewportTransform();
  renderEdges();
}

function screenToStage(clientX, clientY) {
  const rect = $('canvas-viewport').getBoundingClientRect();
  return {
    x: (clientX - rect.left - appState.viewport.x) / appState.viewport.zoom,
    y: (clientY - rect.top - appState.viewport.y) / appState.viewport.zoom,
  };
}

function getPortStageCoords(nodeId, handleId, portType) {
  const portEl = document.querySelector(
    `.wf-port[data-port-node="${nodeId}"][data-port-id="${handleId}"][data-port-type="${portType}"]`
  );
  const node = appState.nodes.find((n) => n.id === nodeId);
  if (!portEl || !node) {
    return node ? { x: node.position.x + 120, y: node.position.y + 60 } : { x: 0, y: 0 };
  }
  const nodeEl = portEl.closest('.wf-node');
  return {
    x: node.position.x + portEl.offsetLeft + portEl.offsetWidth / 2,
    y: node.position.y + portEl.offsetTop + portEl.offsetHeight / 2,
  };
}

function makeBezierPath(x1, y1, x2, y2) {
  const dx = Math.max(50, Math.abs(x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function renderEdges() {
  const svg = $('edges-svg');
  svg.innerHTML = '';

  for (const edge of appState.edges) {
    const p1 = getPortStageCoords(edge.source, edge.sourceHandle, 'source');
    const p2 = getPortStageCoords(edge.target, edge.targetHandle, 'target');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', makeBezierPath(p1.x, p1.y, p2.x, p2.y));
    path.setAttribute('class', `wf-edge-path wf-edge--${edge.sourceHandle || 'prompt'}`);
    path.setAttribute('title', 'Click to remove connection');
    path.onclick = (e) => {
      e.stopPropagation();
      appState.edges = appState.edges.filter((x) => x.id !== edge.id);
      pushUndoSnapshot();
      scheduleSaveCurrentWorkflow();
      renderAll();
    };
    svg.appendChild(path);
  }

  if (appState.dragEdge) {
    const p1 = getPortStageCoords(appState.dragEdge.source, appState.dragEdge.sourceHandle, 'source');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', makeBezierPath(p1.x, p1.y, appState.dragEdge.cursorX, appState.dragEdge.cursorY));
    path.setAttribute('class', 'wf-edge-path wf-edge--preview');
    svg.appendChild(path);
  }
}

function openMediaLightbox(media, kind, caption = '') {
  const host = $('preview-media-host');
  host.innerHTML = '';
  if (kind === 'video' && (media.playable || media.url)) {
    const v = document.createElement('video');
    v.src = media.playable || media.url;
    v.controls = true;
    v.autoplay = true;
    v.loop = true;
    host.appendChild(v);
  } else {
    const img = document.createElement('img');
    img.src = media.full || media.url || media.preview;
    img.alt = caption;
    host.appendChild(img);
  }
  $('preview-caption').textContent = caption;
  $('preview-modal').classList.remove('hidden');
}

function renderNodes() {
  const autoLabels = computeAutoLabels(appState.nodes, appState.edges);
  for (const n of appState.nodes) {
    if (autoLabels.has(n.id)) n.data.label = autoLabels.get(n.id);
  }

  const comp = getCompilationState();
  const errorNodeIds = new Set(
    comp.full.issues.filter((i) => i.severity === 'error' && i.nodeId).map((i) => i.nodeId)
  );
  const nodeMap = new Map(appState.nodes.map((n) => [n.id, n]));

  const layer = $('nodes-layer');
  layer.innerHTML = '';

  for (const node of appState.nodes) {
    const meta = NODE_CATALOG.find((c) => c.type === node.type) || NODE_CATALOG[0];
    const el = document.createElement('div');
    el.className = `wf-node${appState.selectedIds.has(node.id) ? ' selected' : ''}${
      errorNodeIds.has(node.id) ? ' has-error' : ''
    }`;
    el.dataset.nodeId = node.id;
    el.style.left = `${node.position.x}px`;
    el.style.top = `${node.position.y}px`;
    el.style.width = `${meta.width}px`;

    // Header (drag handle)
    const head = document.createElement('div');
    head.className = 'wf-node-head';
    head.innerHTML = `
      <span class="palette-dot" style="background:${meta.color}"></span>
      <span class="wf-node-title">${escapeHtml(node.data?.label || meta.title)}</span>
    `;
    const delBtn = document.createElement('button');
    delBtn.className = 'icon-mini-btn';
    delBtn.textContent = '✕';
    delBtn.title = 'Delete node';
    delBtn.onclick = (e) => {
      e.stopPropagation();
      removeNodes([node.id]);
    };
    head.appendChild(delBtn);

    head.onmousedown = (e) => {
      if (e.target === delBtn) return;
      e.stopPropagation();
      if (!e.ctrlKey && !e.metaKey && !appState.selectedIds.has(node.id)) {
        appState.selectedIds.clear();
      }
      appState.selectedIds.add(node.id);
      startNodeDrag(e);
    };

    el.appendChild(head);

    // Ports
    const portSpec = NODE_PORTS[node.type] || { inputs: [], outputs: [] };
    portSpec.inputs.forEach((hId, idx) => {
      const port = document.createElement('div');
      port.className = `wf-port wf-port--target wf-port--${hId}`;
      port.dataset.portNode = node.id;
      port.dataset.portId = hId;
      port.dataset.portType = 'target';
      port.style.top = `${52 + idx * 34}px`;
      port.title = `Input: ${hId}`;
      const tag = document.createElement('span');
      tag.className = 'wf-port-tag';
      tag.textContent = hId;
      port.appendChild(tag);
      el.appendChild(port);
    });

    portSpec.outputs.forEach((hId, idx) => {
      const port = document.createElement('div');
      port.className = `wf-port wf-port--source wf-port--${hId}`;
      port.dataset.portNode = node.id;
      port.dataset.portId = hId;
      port.dataset.portType = 'source';
      port.style.top = `${52 + idx * 34}px`;
      port.title = `Output: ${hId}`;
      const tag = document.createElement('span');
      tag.className = 'wf-port-tag';
      tag.textContent = hId === 'extend' ? 'last frame' : hId === 'imageOut' ? 'image' : hId;
      port.appendChild(tag);

      port.onmousedown = (e) => {
        e.stopPropagation();
        const pt = screenToStage(e.clientX, e.clientY);
        appState.dragEdge = {
          source: node.id,
          sourceHandle: hId,
          cursorX: pt.x,
          cursorY: pt.y,
        };
      };
      el.appendChild(port);
    });

    // Body
    const body = document.createElement('div');
    body.className = 'wf-node-body';

    if (node.type === 'prompt') {
      const ta = document.createElement('textarea');
      ta.className = 'textarea';
      ta.rows = 5;
      ta.placeholder = 'Enter prompts separated by blank lines...';
      ta.value = node.data?.text ?? '';
      ta.oninput = () => {
        node.data.text = ta.value;
        scheduleSaveCurrentWorkflow();
        // Update footer badge in-place without destroying focus
        const cnt = splitPrompts(ta.value).length;
        footer.innerHTML = `<span class="badge badge-neutral">${cnt} prompt(s)</span><span>${ta.value.length} chars</span>`;
      };
      ta.onblur = () => {
        pushUndoSnapshot();
        renderAll();
      };
      const footer = document.createElement('div');
      footer.className = 'row-between';
      footer.style.fontSize = '10.5px';
      footer.style.color = 'var(--text-dim)';
      const cnt = splitPrompts(node.data?.text).length;
      footer.innerHTML = `<span class="badge badge-neutral">${cnt} prompt(s)</span><span>${(node.data?.text ?? '').length} chars</span>`;
      body.appendChild(ta);
      body.appendChild(footer);
    } else if (node.type === 'image') {
      const fileInp = document.createElement('input');
      fileInp.type = 'file';
      fileInp.accept = 'image/*';
      fileInp.multiple = true;
      fileInp.className = 'hidden';
      fileInp.onchange = async () => {
        await addImagesToNode(node, fileInp.files);
        fileInp.value = '';
      };
      body.appendChild(fileInp);

      const imgs = node.data.images || [];
      if (imgs.length === 0) {
        const dz = document.createElement('div');
        dz.className = 'dropzone';
        dz.style.padding = '16px 8px';
        dz.innerHTML = '<div class="dropzone-title">Click or drop images</div><div class="dropzone-sub">PNG, JPG, WEBP</div>';
        dz.onclick = () => fileInp.click();
        dz.ondragover = (e) => {
          e.preventDefault();
          dz.classList.add('dragover');
        };
        dz.ondragleave = () => dz.classList.remove('dragover');
        dz.ondrop = async (e) => {
          e.preventDefault();
          e.stopPropagation();
          dz.classList.remove('dragover');
          await addImagesToNode(node, e.dataTransfer?.files);
        };
        body.appendChild(dz);
      } else {
        const grid = document.createElement('div');
        grid.className = 'wf-img-grid';
        for (const img of imgs) {
          const tile = document.createElement('div');
          tile.className = 'wf-img-tile';
          tile.innerHTML = `<img src="${img.base64}" alt="${escapeHtml(img.name)}" /><div class="wf-img-tile-bar">${escapeHtml(img.name)}</div>`;
          const actions = document.createElement('div');
          actions.className = 'wf-result-cell-actions';
          const zoomB = document.createElement('button');
          zoomB.className = 'btn btn-sm btn-secondary';
          zoomB.textContent = '🔍';
          zoomB.onclick = () => openMediaLightbox({ preview: img.base64 }, 'image', img.name);
          const rmB = document.createElement('button');
          rmB.className = 'btn btn-sm btn-danger';
          rmB.textContent = '✕';
          rmB.onclick = () => {
            node.data.images = node.data.images.filter((x) => x.id !== img.id);
            pushUndoSnapshot();
            scheduleSaveCurrentWorkflow();
            renderAll();
          };
          actions.appendChild(zoomB);
          actions.appendChild(rmB);
          tile.appendChild(actions);
          grid.appendChild(tile);
        }
        body.appendChild(grid);

        const addMore = document.createElement('button');
        addMore.className = 'btn btn-sm btn-secondary w-full';
        addMore.textContent = `+ Add images (${imgs.length})`;
        addMore.onclick = () => fileInp.click();
        body.appendChild(addMore);
      }

      // Character selector & scan
      const charRow = document.createElement('div');
      charRow.className = 'row-gap';
      const charSel = document.createElement('select');
      charSel.className = 'select';
      charSel.multiple = true;
      charSel.size = 2;
      const selectedChars = new Set(node.data.characters || []);
      for (const ch of appState.scannedCharacters) {
        const o = document.createElement('option');
        o.value = ch;
        o.textContent = ch;
        o.selected = selectedChars.has(ch);
        charSel.appendChild(o);
      }
      charSel.onchange = () => {
        node.data.characters = Array.from(charSel.selectedOptions).map((o) => o.value);
        pushUndoSnapshot();
        scheduleSaveCurrentWorkflow();
        renderAll();
      };
      const scanBtn = document.createElement('button');
      scanBtn.className = 'btn btn-sm btn-outline';
      scanBtn.textContent = 'Scan';
      scanBtn.onclick = async () => {
        try {
          const chars = await scanFlowCharacters(appState.siteTabId ?? undefined);
          appState.scannedCharacters = chars;
          await chrome.storage.local.set({ [STORAGE_KEYS.SCANNED_CHARACTERS]: chars });
          renderNodes();
        } catch (err) {
          showToast('Scan failed', err.message, 'error');
        }
      };
      charRow.appendChild(charSel);
      charRow.appendChild(scanBtn);
      body.appendChild(charRow);
    } else if (node.type === 'generateImage' || node.type === 'generateVideo') {
      const isVideo = node.type === 'generateVideo';
      body.appendChild(buildResultBox(node, isVideo ? 'video' : 'image'));

      const hasImgInput = appState.edges.some(
        (e) =>
          e.target === node.id &&
          (e.targetHandle === HANDLES.image || e.targetHandle === HANDLES.components) &&
          !isExtendEdge(e)
      );

      // Mode + Run row
      const modeRow = document.createElement('div');
      modeRow.className = 'row-between';

      if (isVideo) {
        const rootId = getChainRoot(node.id, appState.edges);
        const inherits = rootId !== node.id;
        const rootHasImg = appState.edges.some(
          (e) => e.target === rootId && e.targetHandle === HANDLES.components && !isExtendEdge(e)
        );
        if (inherits ? rootHasImg : hasImgInput) {
          const modeSel = document.createElement('select');
          modeSel.className = 'select';
          modeSel.style.width = '160px';
          modeSel.disabled = inherits;
          modeSel.innerHTML = `
            <option value="frames">Frame to Video</option>
            <option value="components">Components to Video</option>
          `;
          modeSel.value = (nodeMap.get(rootId)?.data?.videoMode || 'frames');
          modeSel.onchange = () => {
            node.data.videoMode = modeSel.value;
            pushUndoSnapshot();
            scheduleSaveCurrentWorkflow();
            renderAll();
          };
          modeRow.appendChild(modeSel);
        } else {
          const badge = document.createElement('span');
          badge.className = 'badge badge-neutral';
          badge.textContent = 'Text to Video';
          modeRow.appendChild(badge);
        }
      } else {
        const badge = document.createElement('span');
        badge.className = 'badge badge-neutral';
        badge.textContent = hasImgInput ? 'Image to Image' : 'Text to Image';
        modeRow.appendChild(badge);
      }

      const runBtn = document.createElement('button');
      runBtn.className = 'btn btn-sm btn-primary';
      const busy = isNodeBusy(node.id);
      runBtn.textContent = busy ? 'Running...' : '▶ Run';
      runBtn.disabled = busy || errorNodeIds.has(node.id) || appState.isSending;
      runBtn.onclick = () => runSingleGeneratorNode(node.id);
      modeRow.appendChild(runBtn);
      body.appendChild(modeRow);

      // Per-prompt options list
      const prompts = getPromptsForNode(node.id, nodeMap, appState.edges);
      const assignedImgs = comp.full.imagesByPrompt.get(node.id) ?? [];
      if (prompts.length > 0) {
        const pList = document.createElement('div');
        pList.className = 'wf-prompt-list';
        const optSource = isVideo ? VIDEO_PROMPT_OPTIONS : IMAGE_PROMPT_OPTIONS;
        const defOpt = isVideo ? appState.settings.defaultVideoOption : appState.settings.defaultImageOption;

        prompts.forEach((pText, idx) => {
          const row = document.createElement('div');
          row.className = 'wf-prompt-row';
          const top = document.createElement('div');
          top.className = 'row-between';

          const lbl = document.createElement('span');
          lbl.style.overflow = 'hidden';
          lbl.style.textOverflow = 'ellipsis';
          lbl.style.whiteSpace = 'nowrap';
          lbl.style.flex = '1';
          lbl.title = pText;
          lbl.textContent = `${idx + 1}. ${pText}`;

          const sel = document.createElement('select');
          sel.className = 'select';
          sel.style.width = '100px';
          sel.style.padding = '3px 5px';
          sel.style.fontSize = '10.5px';
          const isLast = idx === prompts.length - 1;
          const opts = isLast ? optSource.filter((o) => !isConcatOption(o.value)) : optSource;
          for (const o of opts) {
            const oe = document.createElement('option');
            oe.value = o.value;
            oe.textContent = o.label;
            sel.appendChild(oe);
          }
          const curVal = node.data.promptOptions?.[idx] ?? defOpt;
          sel.value = isLast && isConcatOption(curVal) ? opts[0].value : curVal;
          sel.onchange = () => {
            node.data.promptOptions = { ...(node.data.promptOptions || {}), [idx]: sel.value };
            pushUndoSnapshot();
            scheduleSaveCurrentWorkflow();
            renderAll();
          };

          top.appendChild(lbl);
          top.appendChild(sel);
          row.appendChild(top);

          const imgs = assignedImgs[idx] || [];
          if (imgs.length > 0) {
            const imgMeta = document.createElement('div');
            imgMeta.style.fontSize = '10px';
            imgMeta.style.color = 'var(--text-dim)';
            imgMeta.style.marginTop = '3px';
            imgMeta.textContent = `Inputs: ${imgs.map((i) => i.name).join(', ')}`;
            row.appendChild(imgMeta);
          }
          pList.appendChild(row);
        });
        body.appendChild(pList);
      } else {
        const emptyP = document.createElement('div');
        emptyP.className = 'field-hint';
        emptyP.textContent = 'Connect a Prompt node to configure per-prompt options.';
        body.appendChild(emptyP);
      }

      if (!isVideo && hasImgInput) {
        const imgCountSel = document.createElement('select');
        imgCountSel.className = 'select';
        for (let i = 1; i <= 10; i++) {
          const oe = document.createElement('option');
          oe.value = String(i);
          oe.textContent = `Max images/prompt: ${i}`;
          imgCountSel.appendChild(oe);
        }
        imgCountSel.value = String(node.data.imagesPerPrompt ?? 1);
        imgCountSel.onchange = () => {
          node.data.imagesPerPrompt = Number(imgCountSel.value);
          pushUndoSnapshot();
          scheduleSaveCurrentWorkflow();
          renderAll();
        };
        body.appendChild(imgCountSel);
      }

      if (getCharactersForNode(node.id, nodeMap, appState.edges).length > 0) {
        const hint = document.createElement('div');
        hint.className = 'badge badge-primary';
        hint.textContent = `Characters attached (${getCharactersForNode(node.id, nodeMap, appState.edges).join(', ')})`;
        body.appendChild(hint);
      }
    }

    el.appendChild(body);
    layer.appendChild(el);
  }
}

function buildResultBox(node, kind) {
  const items = resultItemsForNode(node.id);
  const box = document.createElement('div');
  box.className = 'wf-result-box';

  if (items.length === 0) {
    box.innerHTML = `<div class="wf-result-empty">No ${kind} outputs yet</div>`;
    return box;
  }

  const cells = items.flatMap((item) =>
    item.status === 'done' && item.media?.length > 0
      ? item.media.map((m, mIdx) => ({ item, media: m, mediaIdx: mIdx }))
      : [{ item, media: null, mediaIdx: 0 }]
  );

  const grid = document.createElement('div');
  grid.className = `wf-result-grid${cells.length === 1 ? ' single' : ''}`;

  for (const cell of cells) {
    const cEl = document.createElement('div');
    cEl.className = 'wf-result-cell';
    cEl.title = cell.item.prompt;

    if (cell.media) {
      if (kind === 'video' && (cell.media.playable || cell.media.url)) {
        const v = document.createElement('video');
        v.src = cell.media.playable || cell.media.url;
        if (cell.media.preview) v.poster = cell.media.preview;
        v.muted = true;
        v.loop = true;
        v.playsInline = true;
        cEl.appendChild(v);
        cEl.onmouseenter = () => v.play().catch(() => {});
        cEl.onmouseleave = () => {
          v.pause();
          v.currentTime = 0;
        };
      } else {
        const img = document.createElement('img');
        img.src = cell.media.preview || cell.media.url;
        img.alt = cell.item.prompt;
        cEl.appendChild(img);
      }

      const actions = document.createElement('div');
      actions.className = 'wf-result-cell-actions';
      const zoomB = document.createElement('button');
      zoomB.className = 'btn btn-sm btn-secondary';
      zoomB.textContent = '🔍 View';
      zoomB.onclick = () => openMediaLightbox(cell.media, kind, cell.item.prompt);
      actions.appendChild(zoomB);
      cEl.appendChild(actions);
    } else {
      cEl.innerHTML = `<span class="badge ${
        cell.item.status === 'error'
          ? 'badge-danger'
          : ACTIVE_STATUSES.has(cell.item.status)
          ? 'badge-warn'
          : 'badge-neutral'
      }">${escapeHtml(cell.item.status)}</span>${
        cell.item.error
          ? `<div style="font-size:9.5px;color:#fca5a5;margin-top:4px;text-align:center;padding:0 4px">${escapeHtml(
              cell.item.error.slice(0, 60)
            )}</div>`
          : ''
      }`;
    }
    grid.appendChild(cEl);
  }
  box.appendChild(grid);
  return box;
}

async function addImagesToNode(node, fileList) {
  const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/'));
  if (files.length === 0) return;
  const read = (f) =>
    new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = rej;
      r.readAsDataURL(f);
    });

  for (const f of files) {
    try {
      const base64 = await read(f);
      node.data.images = node.data.images || [];
      node.data.images.push({ id: uid('img'), name: f.name, base64, addedAt: Date.now() });
    } catch {
      // Ignore
    }
  }
  pushUndoSnapshot();
  scheduleSaveCurrentWorkflow();
  renderAll();
}

function removeNodes(ids) {
  const idSet = new Set(ids);
  appState.nodes = appState.nodes.filter((n) => !idSet.has(n.id));
  appState.edges = appState.edges.filter((e) => !idSet.has(e.source) && !idSet.has(e.target));
  for (const id of ids) appState.selectedIds.delete(id);
  pushUndoSnapshot();
  scheduleSaveCurrentWorkflow();
  renderAll();
}

function startNodeDrag(downEvent) {
  appState.isDraggingNode = true;
  const startStage = screenToStage(downEvent.clientX, downEvent.clientY);
  const initialPos = new Map();
  for (const id of appState.selectedIds) {
    const n = appState.nodes.find((x) => x.id === id);
    if (n) initialPos.set(id, { ...n.position });
  }

  const onMove = (e) => {
    const cur = screenToStage(e.clientX, e.clientY);
    const dx = cur.x - startStage.x;
    const dy = cur.y - startStage.y;
    for (const [id, orig] of initialPos) {
      const n = appState.nodes.find((x) => x.id === id);
      if (n) {
        n.position.x = Math.round(orig.x + dx);
        n.position.y = Math.round(orig.y + dy);
        const dom = document.querySelector(`.wf-node[data-node-id="${id}"]`);
        if (dom) {
          dom.style.left = `${n.position.x}px`;
          dom.style.top = `${n.position.y}px`;
        }
      }
    }
    renderEdges();
  };

  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    appState.isDraggingNode = false;
    pushUndoSnapshot();
    scheduleSaveCurrentWorkflow();
    renderAll();
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

function addNodeAt(type, stagePos = null) {
  const meta = NODE_CATALOG.find((c) => c.type === type) || NODE_CATALOG[0];
  let pos = stagePos;
  if (!pos) {
    const vp = $('canvas-viewport').getBoundingClientRect();
    const center = screenToStage(vp.left + vp.width / 2, vp.top + vp.height / 2);
    const jitter = (appState.nodes.length % 5) * 24;
    pos = { x: Math.round(center.x - meta.width / 2 + jitter), y: Math.round(center.y - 80 + jitter) };
  }
  const count = appState.nodes.filter((n) => n.type === type).length + 1;
  const data =
    type === 'prompt'
      ? { label: `Prompt ${count}`, text: '' }
      : type === 'image'
      ? { label: `Image ${count}`, images: [], characters: [] }
      : { label: '', promptOptions: {} };

  appState.nodes.push({ id: uid('node'), type, position: pos, data });
  pushUndoSnapshot();
  scheduleSaveCurrentWorkflow();
  renderAll();
}

function tryConnect(source, sourceHandle, target, targetHandle) {
  if (source === target) return false;
  if (!ALLOWED_CONNECTIONS[sourceHandle]?.includes(targetHandle)) return false;
  const dup = appState.edges.some(
    (e) =>
      e.source === source &&
      e.sourceHandle === sourceHandle &&
      e.target === target &&
      e.targetHandle === targetHandle
  );
  if (dup) return false;
  if (sourceHandle === HANDLES.extend && targetHandle === HANDLES.components) {
    if (appState.edges.some((e) => e.source === source && isExtendEdge(e))) return false;
    if (appState.edges.some((e) => e.target === target && isExtendEdge(e))) return false;
  }
  appState.edges.push({ id: uid('edge'), source, sourceHandle, target, targetHandle });
  pushUndoSnapshot();
  scheduleSaveCurrentWorkflow();
  return true;
}

function renderPalette() {
  const host = $('node-palette');
  host.innerHTML = '';
  for (const item of NODE_CATALOG) {
    const btn = document.createElement('button');
    btn.className = 'palette-card';
    btn.draggable = true;
    btn.innerHTML = `
      <div class="palette-card-title">
        <span class="palette-dot" style="background:${item.color}"></span>
        <span>${item.title}</span>
      </div>
      <div class="palette-card-desc">${item.desc}</div>
    `;
    btn.onclick = () => addNodeAt(item.type);
    btn.ondragstart = (e) => {
      e.dataTransfer?.setData('application/flow-v1-node', item.type);
    };
    host.appendChild(btn);
  }
}

function renderLibrary() {
  const list = $('wf-library-list');
  const sorted = [...appState.workflowsIndex.workflows].sort((a, b) => b.updatedAt - a.updatedAt);
  $('wf-lib-count').textContent = String(sorted.length);
  const activeWf = sorted.find((w) => w.id === appState.workflowsIndex.activeId);
  $('wf-active-name').textContent = activeWf ? `/ ${activeWf.name}` : '';

  list.innerHTML = '';
  for (const wf of sorted) {
    const li = document.createElement('li');
    li.className = `wf-lib-item${wf.id === appState.workflowsIndex.activeId ? ' active' : ''}`;
    li.onclick = () => {
      if (wf.id !== appState.workflowsIndex.activeId) openWorkflowById(wf.id);
    };

    const nameSpan = document.createElement('span');
    nameSpan.className = 'wf-lib-item-name';
    nameSpan.textContent = wf.name;
    li.appendChild(nameSpan);

    const actions = document.createElement('div');
    actions.className = 'wf-lib-item-actions';

    const renB = document.createElement('button');
    renB.className = 'icon-mini-btn';
    renB.textContent = '✎';
    renB.title = 'Rename';
    renB.onclick = async (e) => {
      e.stopPropagation();
      const nextName = prompt('Rename workflow:', wf.name);
      if (nextName && nextName.trim()) {
        wf.name = nextName.trim();
        await saveLibraryIndex();
        renderLibrary();
      }
    };

    const expB = document.createElement('button');
    expB.className = 'icon-mini-btn';
    expB.textContent = '⬇';
    expB.title = 'Export JSON';
    expB.onclick = async (e) => {
      e.stopPropagation();
      const data =
        wf.id === appState.workflowsIndex.activeId
          ? { version: 1, nodes: appState.nodes, edges: appState.edges }
          : (await chrome.storage.local.get(wfKey(wf.id)))[wfKey(wf.id)];
      const blob = new Blob(
        [JSON.stringify({ app: APP_INFO.id, type: 'workflow', version: 1, name: wf.name, workflow: data }, null, 2)],
        { type: 'application/json' }
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${wf.name.replace(/[\\/:*?"<>|]+/g, '_')}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    const delB = document.createElement('button');
    delB.className = 'icon-mini-btn';
    delB.textContent = '✕';
    delB.title = 'Delete';
    delB.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`Delete "${wf.name}"?`)) return;
      appState.workflowsIndex.workflows = appState.workflowsIndex.workflows.filter((x) => x.id !== wf.id);
      await chrome.storage.local.remove(wfKey(wf.id));
      if (appState.workflowsIndex.activeId === wf.id) {
        const next = appState.workflowsIndex.workflows[0];
        if (next) {
          await openWorkflowById(next.id);
        } else {
          await createWorkflow('Workflow 1');
        }
      } else {
        await saveLibraryIndex();
        renderLibrary();
      }
    };

    actions.appendChild(renB);
    actions.appendChild(expB);
    actions.appendChild(delB);
    li.appendChild(actions);
    list.appendChild(li);
  }
}

function renderRunControls() {
  const comp = getCompilationState();
  const errors = comp.full.issues.filter((i) => i.severity === 'error');
  const hasRunning = appState.resultItems.some((i) => ACTIVE_STATUSES.has(i.status));

  $('btn-run-all').disabled =
    comp.full.groups.length === 0 || errors.length > 0 || appState.isSending;
  $('btn-run-all').textContent = appState.isSending
    ? 'Sending...'
    : comp.totalRunnablePrompts > 0
    ? `Run all (${comp.totalRunnablePrompts})`
    : 'Run all';

  $('btn-stop-all').classList.toggle('hidden', !hasRunning);
  $('wf-empty-state').classList.toggle('hidden', appState.nodes.length > 0);
}

function renderDetailsDrawer() {
  const drawer = $('details-drawer');
  if (!appState.detailsOpen) {
    drawer.classList.add('hidden');
    return;
  }
  drawer.classList.remove('hidden');

  const comp = getCompilationState();
  const body = $('details-body');
  body.innerHTML = `
    <div class="stats-3">
      <div class="stat-card"><div class="stat-val">${comp.runnableGroups.length}</div><div class="stat-lbl">Groups</div></div>
      <div class="stat-card"><div class="stat-val">${comp.totalRunnablePrompts}</div><div class="stat-lbl">Prompts</div></div>
      <div class="stat-card"><div class="stat-val">${comp.full.issues.length}</div><div class="stat-lbl">Issues</div></div>
    </div>
  `;

  if (comp.full.issues.length > 0) {
    const sec = document.createElement('div');
    sec.className = 'space-y-2';
    sec.innerHTML = '<div class="field-label">Issues</div>';
    for (const iss of comp.full.issues) {
      const item = document.createElement('div');
      item.className = `issue-item ${iss.severity === 'error' ? 'error' : 'warn'}`;
      item.textContent = iss.message;
      if (iss.nodeId) {
        item.onclick = () => {
          const n = appState.nodes.find((x) => x.id === iss.nodeId);
          if (n) {
            appState.selectedIds = new Set([n.id]);
            const vp = $('canvas-viewport').getBoundingClientRect();
            appState.viewport.x = Math.round(vp.width / 2 - (n.position.x + 150) * appState.viewport.zoom);
            appState.viewport.y = Math.round(vp.height / 2 - (n.position.y + 150) * appState.viewport.zoom);
            applyViewportTransform();
            renderAll();
          }
        };
      }
      sec.appendChild(item);
    }
    body.appendChild(sec);
  }

  const planSec = document.createElement('div');
  planSec.className = 'space-y-2';
  planSec.innerHTML = '<div class="field-label">Run Plan</div>';
  if (comp.runnableGroups.length === 0) {
    planSec.innerHTML += '<div class="field-hint">No pending groups to run.</div>';
  } else {
    comp.runnableGroups.forEach((g, idx) => {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `
        <div class="row-between">
          <strong>${idx + 1}. ${escapeHtml(g.mode)}</strong>
          <span class="badge badge-primary">${g.payloads.length} prompt(s)</span>
        </div>
        ${g.dependsOn.length > 0 ? `<div class="field-hint">Waits for ${g.dependsOn.length} upstream node(s)</div>` : ''}
      `;
      planSec.appendChild(card);
    });
  }
  body.appendChild(planSec);
}

function renderAll() {
  renderNodes();
  renderEdges();
  renderRunControls();
  renderDetailsDrawer();
}

// --- Import / Convert ---

async function handleImportJsonFiles(files) {
  for (const file of files) {
    try {
      const raw = await file.text();
      const cleaned = raw
        .split(/\r?\n/)
        .filter((line) => !line.trimStart().startsWith('//'))
        .join('\n');
      const parsed = JSON.parse(cleaned);
      const wf = parsed.workflow ?? parsed;
      if (!Array.isArray(wf?.nodes) || !Array.isArray(wf?.edges)) {
        throw new Error('Not a valid workflow JSON');
      }
      const remapped = remapIds(wf);
      const name = parsed.name?.trim() || file.name.replace(/\.json$/i, '');
      await createWorkflow(name, remapped);
      showToast('Imported workflow', name, 'success');
    } catch (err) {
      showToast('Import failed', `${file.name}: ${err.message}`, 'error');
    }
  }
}

function handleConvertedFromSidePanel(payload) {
  if (!payload || !payload.prompt) return;
  const isVideo = payload.mode.includes('ToVideo');
  const hasImages = (payload.images?.length ?? 0) > 0 && payload.mode !== 'textToVideo' && payload.mode !== 'textToImage';
  const baseY = appState.nodes.length
    ? Math.max(...appState.nodes.map((n) => n.position.y + 260)) + 80
    : 40;
  const baseX = 40;

  const pNode = {
    id: uid('node'),
    type: 'prompt',
    position: { x: baseX, y: baseY },
    data: { label: `Prompt ${appState.nodes.length + 1}`, text: payload.prompt },
  };
  const newNodes = [pNode];

  let imgNode = null;
  if (hasImages) {
    imgNode = {
      id: uid('node'),
      type: 'image',
      position: { x: baseX, y: baseY + 230 },
      data: {
        label: `Image ${appState.nodes.length + 2}`,
        images: payload.images.map((i) => ({ id: uid('img'), name: i.name, base64: i.base64, addedAt: i.addedAt || Date.now() })),
        characters: [],
      },
    };
    newNodes.push(imgNode);
  }

  const genNode = {
    id: uid('node'),
    type: isVideo ? 'generateVideo' : 'generateImage',
    position: { x: baseX + 340, y: baseY },
    data: {
      label: '',
      promptOptions: { ...(payload.promptOptions || {}) },
      ...(payload.mode === 'componentsToVideo' ? { videoMode: 'components' } : {}),
      ...(payload.mode === 'imageToVideo' ? { videoMode: 'frames' } : {}),
      ...(payload.mode === 'imageToImage'
        ? { imagesPerPrompt: appState.settings.imageToImageMaxImagesPerPrompt || 1 }
        : {}),
    },
  };
  newNodes.push(genNode);

  appState.nodes.push(...newNodes);
  appState.edges.push({
    id: uid('edge'),
    source: pNode.id,
    sourceHandle: HANDLES.prompt,
    target: genNode.id,
    targetHandle: HANDLES.prompt,
  });
  if (imgNode) {
    appState.edges.push({
      id: uid('edge'),
      source: imgNode.id,
      sourceHandle: HANDLES.image,
      target: genNode.id,
      targetHandle: isVideo ? HANDLES.components : HANDLES.image,
    });
  }

  pushUndoSnapshot();
  scheduleSaveCurrentWorkflow();
  renderAll();
  fitView();
  showToast('Added from Side Panel', 'Prompt & media nodes added to workflow.', 'success');
}

// --- Events & Runtime ---

function bindCanvasEvents() {
  const vp = $('canvas-viewport');

  vp.onmousedown = (e) => {
    if (e.target === vp || e.target === $('canvas-grid') || e.target === $('canvas-stage')) {
      appState.selectedIds.clear();
      appState.isPanning = true;
      vp.classList.add('panning');
      const startX = e.clientX - appState.viewport.x;
      const startY = e.clientY - appState.viewport.y;

      const onMove = (ev) => {
        appState.viewport.x = ev.clientX - startX;
        appState.viewport.y = ev.clientY - startY;
        applyViewportTransform();
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        appState.isPanning = false;
        vp.classList.remove('panning');
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      renderNodes();
    }
  };

  vp.onmousemove = (e) => {
    appState.lastPointerStage = screenToStage(e.clientX, e.clientY);
    if (appState.dragEdge) {
      appState.dragEdge.cursorX = appState.lastPointerStage.x;
      appState.dragEdge.cursorY = appState.lastPointerStage.y;
      renderEdges();
    }
  };

  window.addEventListener('mouseup', (e) => {
    if (!appState.dragEdge) return;
    const targetEl = document.elementFromPoint(e.clientX, e.clientY);
    const portEl = targetEl?.closest('.wf-port[data-port-type="target"]');
    if (portEl) {
      tryConnect(
        appState.dragEdge.source,
        appState.dragEdge.sourceHandle,
        portEl.dataset.portNode,
        portEl.dataset.portId
      );
    }
    appState.dragEdge = null;
    renderAll();
  });

  vp.onwheel = (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const prevZoom = appState.viewport.zoom;
    const nextZoom = Math.max(0.25, Math.min(2, prevZoom * factor));
    const rect = vp.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    appState.viewport.x = mx - ((mx - appState.viewport.x) / prevZoom) * nextZoom;
    appState.viewport.y = my - ((my - appState.viewport.y) / prevZoom) * nextZoom;
    appState.viewport.zoom = nextZoom;
    applyViewportTransform();
  };

  vp.ondragover = (e) => {
    e.preventDefault();
    if (Array.from(e.dataTransfer?.items || []).some((i) => i.kind === 'file')) {
      $('wf-drop-overlay').classList.remove('hidden');
    }
  };
  vp.ondragleave = (e) => {
    if (!vp.contains(e.relatedTarget)) $('wf-drop-overlay').classList.add('hidden');
  };
  vp.ondrop = (e) => {
    e.preventDefault();
    $('wf-drop-overlay').classList.add('hidden');
    const files = Array.from(e.dataTransfer?.files || []).filter((f) =>
      f.name.toLowerCase().endsWith('.json')
    );
    if (files.length > 0) {
      handleImportJsonFiles(files);
      return;
    }
    const nodeType = e.dataTransfer?.getData('application/flow-v1-node');
    if (nodeType) {
      addNodeAt(nodeType, screenToStage(e.clientX, e.clientY));
    }
  };
}

function bindToolbarAndKeys() {
  $('btn-undo').onclick = undo;
  $('btn-redo').onclick = redo;
  $('btn-fit').onclick = fitView;
  $('btn-arrange').onclick = () => {
    const posMap = arrangeWorkflowNodes(appState.nodes, appState.edges, getNodeDim);
    for (const [id, pos] of posMap) {
      const n = appState.nodes.find((x) => x.id === id);
      if (n) n.position = pos;
    }
    pushUndoSnapshot();
    scheduleSaveCurrentWorkflow();
    renderAll();
    fitView();
  };
  $('btn-example').onclick = () => {
    if (appState.nodes.length === 0 || confirm('Replace current workflow with the example?')) {
      loadGraphIntoCanvas(remapIds(makeExampleWorkflow()));
      scheduleSaveCurrentWorkflow();
    }
  };
  $('btn-empty-example').onclick = () => $('btn-example').click();
  $('btn-empty-add-prompt').onclick = () => addNodeAt('prompt');
  $('btn-clear-canvas').onclick = () => {
    if (appState.nodes.length > 0 && confirm('Remove all nodes from this workflow?')) {
      appState.nodes = [];
      appState.edges = [];
      pushUndoSnapshot();
      scheduleSaveCurrentWorkflow();
      renderAll();
    }
  };

  $('btn-details').onclick = () => {
    appState.detailsOpen = !appState.detailsOpen;
    renderDetailsDrawer();
  };
  $('btn-close-details').onclick = () => {
    appState.detailsOpen = false;
    renderDetailsDrawer();
  };

  $('btn-shortcuts').onclick = () => $('shortcuts-modal').classList.remove('hidden');
  $('btn-close-shortcuts').onclick = () => $('shortcuts-modal').classList.add('hidden');
  $('btn-close-preview').onclick = () => $('preview-modal').classList.add('hidden');
  $('preview-modal').onclick = (e) => {
    if (e.target === $('preview-modal')) $('preview-modal').classList.add('hidden');
  };

  $('btn-site-tab').onclick = () => openOrFocusFlowTab();
  $('btn-run-all').onclick = () => runAllWorkflow();
  $('btn-stop-all').onclick = () => stopAllRuns();

  $('btn-zoom-in').onclick = () => {
    appState.viewport.zoom = Math.min(2, appState.viewport.zoom * 1.15);
    applyViewportTransform();
  };
  $('btn-zoom-out').onclick = () => {
    appState.viewport.zoom = Math.max(0.25, appState.viewport.zoom / 1.15);
    applyViewportTransform();
  };

  $('btn-wf-new').onclick = () =>
    createWorkflow(`Workflow ${appState.workflowsIndex.workflows.length + 1}`);
  $('btn-wf-import').onclick = () => $('wf-import-input').click();
  $('wf-import-input').onchange = (e) => {
    handleImportJsonFiles(Array.from(e.target.files || []));
    e.target.value = '';
  };

  initBackgroundMode((status) => {
    const btn = $('btn-wf-bg-mode');
    if (status.active) {
      btn.className = 'btn btn-sm btn-success';
      btn.textContent = 'Background Active (Stop)';
    } else {
      btn.className = 'btn btn-sm btn-secondary';
      btn.textContent = 'Run in Background';
    }
  });
  $('btn-wf-bg-mode').onclick = async () => {
    if (initBackgroundMode().active) stopAllBackgroundMode();
    else {
      const res = await requestTabShare();
      if (!res.ok) showToast('Background Mode', res.reason, 'warn');
    }
  };

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const isTyping =
      e.target instanceof HTMLElement &&
      (e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName));

    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      runAllWorkflow();
      return;
    }
    if (isTyping) return;

    if (e.key === '?') {
      e.preventDefault();
      $('shortcuts-modal').classList.toggle('hidden');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      appState.selectedIds = new Set(appState.nodes.map((n) => n.id));
      renderNodes();
      return;
    }
    if (e.shiftKey && !e.ctrlKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      $('btn-arrange').click();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && appState.selectedIds.size > 0) {
      e.preventDefault();
      removeNodes([...appState.selectedIds]);
    }
  });
}

async function refreshSiteTabStatus() {
  appState.siteTabId = await findFlowTabId();
  const dot = $('wf-site-dot');
  const txt = $('wf-site-text');
  if (appState.siteTabId !== null) {
    dot.className = 'status-dot status-dot--ok';
    txt.textContent = 'Google Flow tab ready';
  } else {
    dot.className = 'status-dot status-dot--warn';
    txt.textContent = 'No Flow tab (click to open)';
  }
}

// --- Message Listeners from Content Script / Side Panel ---

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg?.type) return;

  if (msg.type === MSG.PROMPT_GROUP_STATUS && msg.data) {
    const data = msg.data;
    const isCancelling = data.status === 'cancelled' || Boolean(data.isCancelling);
    for (const item of appState.resultItems) {
      if (item.groupId !== data.id) continue;
      const res = data.results?.find((r) => (r.index ?? r.promptIndex - 1) === item.payloadIndex);
      item.retries =
        (data.retryCountByIndex?.[item.payloadIndex] ?? 0) +
        (data.downloadRetryCountByIndex?.[item.payloadIndex] ?? 0);

      if (res) {
        if (res.success) {
          if (res.downloadComplete || item.media.length > 0) {
            item.status = 'done';
            item.error = undefined;
          } else {
            item.status = isCancelling ? 'cancelled' : 'rendering';
          }
        } else {
          item.status = 'error';
          item.error = res.error || undefined;
        }
      } else if (isCancelling) {
        item.status = 'cancelled';
      } else if (data.currentPromptIndex === item.payloadIndex) {
        item.status = 'generating';
      } else if (data.status === 'error') {
        item.status = 'error';
      } else if (item.status !== 'done') {
        item.status = 'queued';
      }
    }
    checkWaitingGroups();
    renderAll();
  } else if (msg.type === MSG.WORKFLOW_GENERATION_RESULT && msg.data) {
    const { groupId, promptIndex, items } = msg.data;
    const match = appState.resultItems.find(
      (x) => x.groupId === groupId && x.promptIndex === promptIndex
    );
    if (match) {
      match.media = items || [];
      match.status = 'done';
      match.error = undefined;
      checkWaitingGroups();
      renderAll();
    }
  } else if (msg.type === MSG.CONTENT_SCRIPT_RESET) {
    for (const item of appState.resultItems) {
      if (ACTIVE_STATUSES.has(item.status)) item.status = 'cancelled';
    }
    renderAll();
  } else if (msg.type === MSG.WORKFLOW_IMPORT_READY) {
    chrome.runtime
      .sendMessage({ type: MSG.WORKFLOW_IMPORT_REQUEST })
      .then((data) => data && handleConvertedFromSidePanel(data))
      .catch(() => {});
  }
});

// --- Bootstrap ---

(async () => {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.SCANNED_CHARACTERS,
    STORAGE_KEYS.WORKFLOW_INDEX,
  ]);
  if (stored[STORAGE_KEYS.SETTINGS]) {
    Object.assign(appState.settings, stored[STORAGE_KEYS.SETTINGS]);
  }
  if (Array.isArray(stored[STORAGE_KEYS.SCANNED_CHARACTERS])) {
    appState.scannedCharacters = stored[STORAGE_KEYS.SCANNED_CHARACTERS];
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STORAGE_KEYS.SETTINGS]?.newValue) {
      Object.assign(appState.settings, changes[STORAGE_KEYS.SETTINGS].newValue);
    }
  });

  renderPalette();
  bindCanvasEvents();
  bindToolbarAndKeys();

  const idx = stored[STORAGE_KEYS.WORKFLOW_INDEX];
  if (idx?.workflows?.length > 0) {
    appState.workflowsIndex = idx;
    const targetId = idx.workflows.some((w) => w.id === idx.activeId)
      ? idx.activeId
      : idx.workflows[0].id;
    await openWorkflowById(targetId);
  } else {
    await createWorkflow('Workflow 1', remapIds(makeExampleWorkflow()));
  }

  // Pull pending conversion payload if opened via "Convert to Workflow"
  chrome.runtime
    .sendMessage({ type: MSG.WORKFLOW_IMPORT_REQUEST })
    .then((data) => data && handleConvertedFromSidePanel(data))
    .catch(() => {});

  await refreshSiteTabStatus();
  setInterval(refreshSiteTabStatus, 2500);
})();
