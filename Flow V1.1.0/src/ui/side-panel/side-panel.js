import {
  APP_INFO,
  STORAGE_KEYS,
  MODES,
  AGENT_TYPES,
  VIDEO_MODELS,
  IMAGE_MODELS,
  ASPECT_RATIOS,
  VIDEO_PROMPT_OPTIONS,
  IMAGE_PROMPT_OPTIONS,
  VIDEO_DOWNLOAD_QUALITIES,
  IMAGE_DOWNLOAD_QUALITIES,
  SPEAKERS,
  DEFAULT_SETTINGS,
  MSG,
  isFlowUrl,
  isConcatOption,
  stripConcatOption,
} from '../../config/constants.js';
import {
  DEFAULT_SELECTORS,
  getSelectors,
  saveSelectorOverrides,
  resetSelectorOverrides,
} from '../../config/selectors.js';
import { getUsageMetrics } from '../../core/entitlements.js';
import { findMentionedItems, stripFileExtension } from '../../core/mentions.js';
import { parseSpreadsheetFile } from '../../core/spreadsheet.js';
import {
  sendJobToFlow,
  cancelJobGroup,
  scanFlowCharacters,
  findFlowTabId,
  openOrFocusFlowTab,
  openWorkflowWindow,
} from '../shared/messaging.js';
import {
  initBackgroundMode,
  requestTabShare,
  stopAllBackgroundMode,
} from '../shared/background-run.js';

const $ = (id) => document.getElementById(id);

const state = {
  selectedMode: DEFAULT_SETTINGS.defaultMode,
  agentType: DEFAULT_SETTINGS.defaultAgentMode,
  settings: { ...DEFAULT_SETTINGS },
  forms: {
    textToVideo: { prompt: '', promptOptions: {} },
    imageToVideo: { prompt: '', promptOptions: {}, media: [] },
    componentsToVideo: { prompt: '', promptOptions: {}, media: [] },
    textToImage: { prompt: '', promptOptions: {} },
    imageToImage: { prompt: '', promptOptions: {}, media: [] },
    agentAutomation: { prompt: '', promptOptions: {}, media: [] },
  },
  mediaSort: 'custom',
  dragMediaId: null,
  scannedCharacters: [],
  promptGroups: [],
  progressMap: new Map(), // `${groupId}:${promptIndex}` -> { percentage, status }
  expandedGroupId: null,
  logs: [],
  overlayDismissed: false,
  isSending: false,
  parsedSheets: [],
};

function showToast(summary, detail = '', level = 'info', duration = 4500) {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast--${level}`;
  el.innerHTML = `<div style="flex:1"><strong>${escapeHtml(summary)}</strong>${
    detail ? `<div style="color:var(--text-muted);margin-top:2px;font-size:11px">${escapeHtml(detail)}</div>` : ''
  }</div>`;
  container.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parsePrompts(text) {
  if (!text) return [];
  return text
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function getCurrentForm() {
  return state.forms[state.selectedMode];
}

function isVideoWorkflowMode() {
  return (
    state.selectedMode === 'textToVideo' ||
    state.selectedMode === 'imageToVideo' ||
    state.selectedMode === 'componentsToVideo' ||
    (state.selectedMode === 'agentAutomation' && state.agentType === 'agentAutomationToVideo')
  );
}

function getDefaultPromptOption() {
  return isVideoWorkflowMode()
    ? state.settings.defaultVideoOption
    : state.settings.defaultImageOption;
}

function getPromptOption(form, idx, total) {
  const explicit = form.promptOptions[idx];
  const fallback = getDefaultPromptOption();
  const chosen = explicit || fallback;
  if (total > 0 && idx === total - 1 && isConcatOption(chosen)) {
    return stripConcatOption(chosen);
  }
  return chosen;
}

function hasAnyConcat(form, prompts) {
  return prompts.some((_, i) => isConcatOption(getPromptOption(form, i, prompts.length)));
}

function isMediaVideo(item) {
  return Boolean(
    item?.file?.type?.startsWith('video/') || item?.base64?.startsWith('data:video/')
  );
}

function getMediaForPrompts(prompts, form) {
  const media = form.media || [];
  if (prompts.length === 0 || media.length === 0) return prompts.map(() => []);

  if (state.selectedMode === 'imageToVideo') {
    const maxPer = state.settings.imageToVideoMaxImagesPerPrompt || 1;
    const out = [];
    let cursor = 0;
    for (let i = 0; i < prompts.length; i++) {
      const afterConcat = i > 0 && isConcatOption(getPromptOption(form, i - 1, prompts.length));
      const needed = afterConcat ? (maxPer === 1 ? 0 : 1) : maxPer;
      const slice = [];
      for (let k = 0; k < needed && cursor + k < media.length; k++) {
        slice.push(media[cursor + k]);
      }
      cursor += needed;
      out.push(slice);
    }
    return out;
  }

  const maxPer =
    state.selectedMode === 'imageToImage'
      ? state.settings.imageToImageMaxImagesPerPrompt || 1
      : state.settings.componentsToVideoMaxImagesPerPrompt || 1;
  const autoByFilename = Boolean(state.settings.autoAddCharacterImages);

  const out = [];
  let rrCursor = 0;
  for (let i = 0; i < prompts.length; i++) {
    const afterConcat = i > 0 && isConcatOption(getPromptOption(form, i - 1, prompts.length));
    if (afterConcat) {
      out.push([]);
      continue;
    }
    if (autoByFilename) {
      const matched = findMentionedItems(prompts[i], media, (item) =>
        stripFileExtension(item.name)
      ).slice(0, maxPer);
      out.push(matched);
    } else {
      const targetCount = Math.min(maxPer, media.length);
      const picked = [];
      const seen = new Set();
      for (let k = 0; k < targetCount; k++) {
        const item = media[rrCursor % media.length];
        if (!seen.has(item.id)) {
          picked.push(item);
          seen.add(item.id);
        }
        rrCursor++;
      }
      out.push(picked);
    }
  }
  return out;
}

function getSpeakerForPrompt(promptText) {
  if (state.settings.autoAddVoiceBySpeaker) {
    const lower = promptText.toLowerCase();
    return SPEAKERS.find((s) => lower.includes(s.name.toLowerCase()))?.name ?? null;
  }
  return state.settings.defaultSpeaker && state.settings.defaultSpeaker !== 'none'
    ? state.settings.defaultSpeaker
    : null;
}

function getCharactersForPrompt(promptText) {
  if (state.settings.enableCharacterControl) {
    const matched = findMentionedItems(promptText, state.scannedCharacters, (c) => c);
    return matched.length > 0 ? matched : null;
  }
  const defaults = Array.isArray(state.settings.defaultCharacters)
    ? state.settings.defaultCharacters
    : [];
  return defaults.length > 0 ? defaults : null;
}

async function saveSettings() {
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: { ...state.settings } });
}

async function loadInitialState() {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.SCANNED_CHARACTERS,
  ]);
  if (stored[STORAGE_KEYS.SETTINGS]) {
    Object.assign(state.settings, stored[STORAGE_KEYS.SETTINGS]);
    if (!VIDEO_MODELS.includes(state.settings.model)) {
      state.settings.model = DEFAULT_SETTINGS.model;
    }
    if (!IMAGE_MODELS.includes(state.settings.imageModel)) {
      state.settings.imageModel = DEFAULT_SETTINGS.imageModel;
    }
    state.selectedMode = state.settings.defaultMode || 'textToVideo';
    state.agentType = state.settings.defaultAgentMode || 'agentAutomationToImage';
  }
  if (Array.isArray(stored[STORAGE_KEYS.SCANNED_CHARACTERS])) {
    state.scannedCharacters = stored[STORAGE_KEYS.SCANNED_CHARACTERS];
  }
  await refreshUsagePill();
}

async function refreshUsagePill() {
  const metrics = await getUsageMetrics();
  const pill = $('entitlement-pill');
  pill.textContent = `Unlimited · ${metrics.usedToday} today`;
}

// --- Rendering ---

function renderModes() {
  const grid = $('mode-grid');
  grid.innerHTML = '';
  for (const m of MODES) {
    const btn = document.createElement('button');
    btn.className = `mode-btn${state.selectedMode === m.id ? ' active' : ''}`;
    btn.textContent = m.label;
    btn.onclick = () => {
      state.selectedMode = m.id;
      renderControlTab();
    };
    grid.appendChild(btn);
  }

  const agentBar = $('agent-type-bar');
  if (state.selectedMode === 'agentAutomation') {
    agentBar.classList.remove('hidden');
    $('btn-agent-image').className =
      state.agentType === 'agentAutomationToImage'
        ? 'btn btn-sm btn-primary'
        : 'btn btn-sm btn-outline';
    $('btn-agent-video').className =
      state.agentType === 'agentAutomationToVideo'
        ? 'btn btn-sm btn-primary'
        : 'btn btn-sm btn-outline';
  } else {
    agentBar.classList.add('hidden');
  }
}

function renderMediaSection() {
  const form = getCurrentForm();
  const needsMedia =
    state.selectedMode === 'imageToVideo' ||
    state.selectedMode === 'componentsToVideo' ||
    state.selectedMode === 'imageToImage' ||
    state.selectedMode === 'agentAutomation';

  const section = $('media-section');
  if (!needsMedia) {
    section.classList.add('hidden');
    return;
  }
  section.classList.remove('hidden');

  const allowVideo =
    (state.selectedMode === 'componentsToVideo' || state.selectedMode === 'agentAutomation') &&
    state.settings.model.toLowerCase().includes('omni');

  $('media-file-input').accept = allowVideo ? 'image/*,video/*' : 'image/*';
  $('dropzone-subtitle').textContent = allowVideo
    ? 'PNG, JPG, GIF, MP4 up to 50MB each (Omni video supported)'
    : 'PNG, JPG, WEBP, GIF up to 50MB each';

  const media = form.media || [];
  const card = $('uploaded-gallery-card');
  if (media.length === 0) {
    card.classList.add('hidden');
  } else {
    card.classList.remove('hidden');
    $('uploaded-count-label').textContent = `Uploaded Media (${media.length})`;
    const grid = $('uploaded-grid');
    grid.innerHTML = '';

    for (const item of media) {
      const tile = document.createElement('div');
      tile.className = 'media-thumb';
      tile.draggable = true;
      tile.innerHTML = isMediaVideo(item)
        ? `<video src="${item.base64}" muted playsinline loop autoplay></video>`
        : `<img src="${item.base64}" alt="${escapeHtml(item.name)}" />`;

      const nameEl = document.createElement('div');
      nameEl.className = 'media-thumb-name';
      nameEl.textContent = item.name;
      tile.appendChild(nameEl);

      const delBtn = document.createElement('button');
      delBtn.className = 'media-thumb-del';
      delBtn.type = 'button';
      delBtn.textContent = '✕';
      delBtn.onclick = (e) => {
        e.stopPropagation();
        form.media = form.media.filter((x) => x.id !== item.id);
        renderControlTab();
      };
      tile.appendChild(delBtn);

      tile.ondragstart = () => {
        state.dragMediaId = item.id;
      };
      tile.ondragover = (e) => {
        e.preventDefault();
        tile.classList.add('drag-target');
      };
      tile.ondragleave = () => tile.classList.remove('drag-target');
      tile.ondrop = (e) => {
        e.preventDefault();
        tile.classList.remove('drag-target');
        if (!state.dragMediaId || state.dragMediaId === item.id) return;
        const fromIdx = form.media.findIndex((x) => x.id === state.dragMediaId);
        const toIdx = form.media.findIndex((x) => x.id === item.id);
        if (fromIdx >= 0 && toIdx >= 0) {
          const tmp = form.media[fromIdx];
          form.media[fromIdx] = form.media[toIdx];
          form.media[toIdx] = tmp;
          state.mediaSort = 'custom';
          $('media-sort').value = 'custom';
          renderControlTab();
        }
        state.dragMediaId = null;
      };

      grid.appendChild(tile);
    }
  }

  // Max images per prompt select
  const maxSel = $('ctl-max-images');
  maxSel.innerHTML = '';
  if (state.selectedMode === 'imageToVideo') {
    $('max-images-label').textContent = 'Frame Processing Option';
    const opts = [
      { value: 1, label: 'Use Start frame only for each prompt' },
      { value: 2, label: 'Use Start and End frame for each prompt' },
    ];
    for (const o of opts) {
      const optEl = document.createElement('option');
      optEl.value = String(o.value);
      optEl.textContent = o.label;
      maxSel.appendChild(optEl);
    }
    maxSel.value = String(state.settings.imageToVideoMaxImagesPerPrompt || 1);
  } else {
    const isImg2Img = state.selectedMode === 'imageToImage';
    $('max-images-label').textContent = allowVideo
      ? 'Max Input Images or Videos per Prompt'
      : 'Max Input Images per Prompt';
    for (let i = 1; i <= 10; i++) {
      const optEl = document.createElement('option');
      optEl.value = String(i);
      optEl.textContent = allowVideo ? `${i} image(s)/video(s)` : `${i} image(s)`;
      maxSel.appendChild(optEl);
    }
    const key = isImg2Img
      ? 'imageToImageMaxImagesPerPrompt'
      : 'componentsToVideoMaxImagesPerPrompt';
    maxSel.value = String(state.settings[key] || 1);
  }

  const autoCharRow = $('auto-char-images-row');
  if (
    state.selectedMode === 'componentsToVideo' ||
    state.selectedMode === 'imageToImage' ||
    state.selectedMode === 'agentAutomation'
  ) {
    autoCharRow.classList.remove('hidden');
    $('ctl-auto-char-images').checked = Boolean(state.settings.autoAddCharacterImages);
  } else {
    autoCharRow.classList.add('hidden');
  }
}

function renderCharactersAndSpeakers() {
  $('ctl-char-control').checked = Boolean(state.settings.enableCharacterControl);
  const charSelect = $('ctl-default-chars');
  charSelect.innerHTML = '';
  charSelect.disabled = Boolean(state.settings.enableCharacterControl);

  const selectedSet = new Set(state.settings.defaultCharacters || []);
  for (const ch of state.scannedCharacters) {
    const opt = document.createElement('option');
    opt.value = ch;
    opt.textContent = ch;
    opt.selected = selectedSet.has(ch);
    charSelect.appendChild(opt);
  }

  $('char-scan-status').textContent =
    state.scannedCharacters.length > 0
      ? `${state.scannedCharacters.length} character(s) available.`
      : 'Open a Flow project and click Scan to load saved characters.';

  const speakerBox = $('speaker-control-box');
  if (isVideoWorkflowMode()) {
    speakerBox.classList.remove('hidden');
    $('ctl-auto-speaker').checked = Boolean(state.settings.autoAddVoiceBySpeaker);
    const spSelect = $('ctl-default-speaker');
    spSelect.innerHTML = '<option value="none">Default speaker: None</option>';
    for (const sp of SPEAKERS) {
      const opt = document.createElement('option');
      opt.value = sp.name;
      opt.textContent = `${sp.name} (${sp.gender} - ${sp.description})`;
      spSelect.appendChild(opt);
    }
    spSelect.value = state.settings.defaultSpeaker || 'none';
    spSelect.disabled = Boolean(state.settings.autoAddVoiceBySpeaker);
  } else {
    speakerBox.classList.add('hidden');
  }
}

function renderPerPromptList(prompts, assignedMedia) {
  const section = $('per-prompt-section');
  const form = getCurrentForm();
  if (prompts.length === 0) {
    section.classList.add('hidden');
    return;
  }
  section.classList.remove('hidden');

  const isVideo = isVideoWorkflowMode();
  $('per-prompt-label').textContent = isVideo
    ? 'Video Mode per Prompt'
    : 'Image Mode per Prompt';
  $('per-prompt-tip').textContent = isVideo
    ? 'Choose 3s–15s or Concat to extend into the next prompt seamlessly.'
    : 'Create new uses uploaded images; Reuse edits the previous prompt result.';
  $('prompt-count-badge').textContent = `${prompts.length} prompt(s)`;

  const optionsSource = isVideo ? VIDEO_PROMPT_OPTIONS : IMAGE_PROMPT_OPTIONS;
  const list = $('per-prompt-list');
  list.innerHTML = '';

  prompts.forEach((pText, idx) => {
    const currentOpt = getPromptOption(form, idx, prompts.length);
    const afterConcat =
      idx > 0 && isConcatOption(getPromptOption(form, idx - 1, prompts.length));
    const isLast = idx === prompts.length - 1;
    const availOpts = isLast
      ? optionsSource.filter((o) => !isConcatOption(o.value))
      : optionsSource;

    const row = document.createElement('div');
    row.className = 'prompt-item';

    const top = document.createElement('div');
    top.className = 'prompt-item-top';

    const sel = document.createElement('select');
    sel.className = 'select prompt-item-select';
    for (const o of availOpts) {
      const optEl = document.createElement('option');
      optEl.value = o.value;
      optEl.textContent = o.label;
      sel.appendChild(optEl);
    }
    sel.value = currentOpt;
    sel.onchange = () => {
      form.promptOptions[idx] = sel.value;
      renderControlTab();
    };

    const textEl = document.createElement('span');
    textEl.className = 'prompt-item-text';
    textEl.title = pText;
    textEl.textContent = `${idx + 1}. ${pText}`;

    top.appendChild(sel);
    top.appendChild(textEl);
    row.appendChild(top);

    // Thumbnails / Chain indicators
    const promptMedia = assignedMedia[idx] || [];
    if (afterConcat || promptMedia.length > 0) {
      const thumbs = document.createElement('div');
      thumbs.className = 'prompt-thumbs';
      if (afterConcat) {
        const chip = document.createElement('div');
        chip.className = 'prompt-chain-chip';
        chip.textContent = isVideo ? 'Last Frame' : 'Last Img';
        thumbs.appendChild(chip);
      }
      for (const m of promptMedia) {
        const t = document.createElement('div');
        t.className = 'prompt-mini-thumb';
        t.title = m.name;
        t.innerHTML = isMediaVideo(m)
          ? `<video src="${m.base64}" muted playsinline></video>`
          : `<img src="${m.base64}" alt="${escapeHtml(m.name)}" />`;
        thumbs.appendChild(t);
      }
      row.appendChild(thumbs);
    }

    // Character & Speaker badges
    const badges = document.createElement('div');
    badges.className = 'prompt-badges';
    const chars = getCharactersForPrompt(pText);
    if (chars && chars.length > 0) {
      const b = document.createElement('span');
      b.className = 'badge badge-primary';
      b.textContent = `@${chars.join(', @')}`;
      badges.appendChild(b);
    }
    if (isVideo) {
      const sp = getSpeakerForPrompt(pText);
      if (sp) {
        const b = document.createElement('span');
        b.className = 'badge badge-success';
        b.textContent = `Voice: ${sp}`;
        badges.appendChild(b);
      }
    }
    if (badges.children.length > 0) row.appendChild(badges);

    list.appendChild(row);
  });
}

function validateCurrentRun(prompts, assignedMedia) {
  if (prompts.length === 0) {
    return { valid: false, warning: '' };
  }
  const form = getCurrentForm();

  if (state.selectedMode === 'imageToVideo') {
    const maxPer = state.settings.imageToVideoMaxImagesPerPrompt || 1;
    let needed = 0;
    for (let i = 0; i < prompts.length; i++) {
      const afterConcat = i > 0 && isConcatOption(getPromptOption(form, i - 1, prompts.length));
      needed += afterConcat ? (maxPer === 1 ? 0 : 1) : maxPer;
    }
    if ((form.media || []).length < needed) {
      return {
        valid: false,
        warning: `Not enough frames: need ${needed} image(s) for ${prompts.length} prompt(s), but only ${form.media.length} uploaded.`,
      };
    }
  } else if (state.selectedMode === 'imageToImage') {
    if (!state.settings.autoAddCharacterImages) {
      const missing = assignedMedia
        .map((m, i) => {
          const afterConcat = i > 0 && isConcatOption(getPromptOption(form, i - 1, prompts.length));
          return !afterConcat && m.length === 0 ? i + 1 : null;
        })
        .filter((x) => x !== null);
      if ((form.media || []).length === 0 || missing.length > 0) {
        return {
          valid: false,
          warning: `Upload at least 1 image for Image to Image (missing on prompt ${missing.join(', ') || 'all'}).`,
        };
      }
    }
  } else if (state.selectedMode === 'componentsToVideo') {
    const hasCharOrVoice =
      state.settings.autoAddVoiceBySpeaker ||
      state.settings.enableCharacterControl ||
      (state.settings.defaultCharacters?.length ?? 0) > 0 ||
      (state.settings.defaultSpeaker && state.settings.defaultSpeaker !== 'none');
    if (!state.settings.autoAddCharacterImages && !hasCharOrVoice && (form.media || []).length === 0) {
      return {
        valid: false,
        warning: 'Upload at least 1 reference image or select a character/voice.',
      };
    }
  }
  return { valid: true, warning: '' };
}

function renderQueue() {
  const activeCount = state.promptGroups.filter(
    (g) => g.status === 'queued' || g.status === 'running'
  ).length;
  $('queue-active-count').textContent = `${activeCount} active`;

  const container = $('queue-list');
  if (state.promptGroups.length === 0) {
    container.innerHTML = '<div class="empty-muted">No prompt groups queued yet.</div>';
    return;
  }

  container.innerHTML = '';
  for (const g of state.promptGroups) {
    const card = document.createElement('div');
    card.className = 'queue-group';

    const statusBadgeClass =
      g.status === 'completed'
        ? 'badge-success'
        : g.status === 'running'
        ? 'badge-warn'
        : g.status === 'error'
        ? 'badge-danger'
        : 'badge-neutral';

    const head = document.createElement('div');
    head.className = 'queue-group-head';
    head.innerHTML = `
      <div style="min-width:0;flex:1">
        <div class="row-gap">
          <span>${state.expandedGroupId === g.id ? '▾' : '▸'}</span>
          <strong style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(g.id)}</strong>
          <span class="badge ${statusBadgeClass}">${escapeHtml(g.status)}</span>
        </div>
        <div class="field-hint">${g.processedCount}/${g.totalCount} prompts${
      g.delayRemainingSeconds > 0 ? ` · Delay: ${g.delayRemainingSeconds}s` : ''
    }</div>
      </div>
    `;

    head.onclick = () => {
      state.expandedGroupId = state.expandedGroupId === g.id ? null : g.id;
      renderQueue();
    };

    if (g.status === 'queued' || g.status === 'running') {
      const actBtn = document.createElement('button');
      actBtn.className = g.status === 'running' ? 'btn btn-sm btn-danger' : 'btn btn-sm btn-outline';
      actBtn.textContent = g.status === 'running' ? 'Stop' : 'Remove';
      actBtn.onclick = async (e) => {
        e.stopPropagation();
        try {
          await cancelJobGroup(g.id);
        } catch (err) {
          showToast('Cancel failed', err.message, 'error');
        }
      };
      head.appendChild(actBtn);
    }

    card.appendChild(head);

    if (state.expandedGroupId === g.id) {
      const itemsWrap = document.createElement('div');
      itemsWrap.className = 'queue-group-items';
      for (let i = 0; i < g.totalCount; i++) {
        const res = g.results?.find((r) => (r.index ?? r.promptIndex - 1) === i);
        let pStatus = 'pending';
        if (res) {
          pStatus = res.success
            ? res.downloadComplete || g.status === 'completed'
              ? 'completed'
              : 'submitted'
            : 'error';
        } else if (g.status === 'running' && g.currentPromptIndex === i) {
          pStatus = (g.downloadRetryCountByIndex?.[i] ?? 0) > 0 ? 'retrying' : 'running';
        }

        const pIndex = g.promptIndices?.[i] ?? i + 1;
        const prog = state.progressMap.get(`${g.id}:${pIndex}`);
        const preview = g.promptPreviews?.[i] || `Prompt ${pIndex}`;

        const row = document.createElement('div');
        row.className = 'queue-prompt-row';
        row.innerHTML = `
          <div class="row-between">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1" title="${escapeHtml(preview)}">${escapeHtml(preview)}</span>
            <span class="badge ${
              pStatus === 'completed'
                ? 'badge-success'
                : pStatus === 'error'
                ? 'badge-danger'
                : pStatus === 'running' || pStatus === 'retrying'
                ? 'badge-warn'
                : 'badge-neutral'
            }">${escapeHtml(pStatus)}</span>
          </div>
          ${res?.error ? `<div style="color:#fca5a5;font-size:10px;margin-top:2px">${escapeHtml(res.error)}</div>` : ''}
          ${
            prog
              ? `<div class="progress-bar-track"><div class="progress-bar-fill ${
                  prog.status === 'completed' ? 'done' : ''
                }" style="width:${prog.percentage}%"></div></div>`
              : ''
          }
        `;
        itemsWrap.appendChild(row);
      }
      card.appendChild(itemsWrap);
    }

    container.appendChild(card);
  }
}

function renderControlTab() {
  renderModes();
  const form = getCurrentForm();
  const prompts = parsePrompts(form.prompt);
  const concatActive = hasAnyConcat(form, prompts);

  // Concurrent select
  const concSel = $('ctl-concurrent');
  concSel.innerHTML = '';
  for (let i = 1; i <= 6; i++) {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = `${i} prompt${i > 1 ? 's' : ''}`;
    concSel.appendChild(o);
  }
  const forceSingle = concatActive || state.selectedMode === 'agentAutomation';
  concSel.value = forceSingle ? '1' : String(state.settings.concurrentPrompts || 1);
  concSel.disabled = forceSingle;

  $('ctl-delay-min').value = String(state.settings.promptDelaySecondsMin ?? 0);
  $('ctl-delay-max').value = String(state.settings.promptDelaySecondsMax ?? 20);

  $('ctl-prompts').value = form.prompt;

  renderMediaSection();
  renderCharactersAndSpeakers();

  const assignedMedia = getMediaForPrompts(prompts, form);
  renderPerPromptList(prompts, assignedMedia);

  // Output count select
  const outSel = $('ctl-output-count');
  outSel.innerHTML = '';
  const maxOut = state.selectedMode === 'agentAutomation' ? 10 : 4;
  for (let i = 1; i <= maxOut; i++) {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = String(i);
    outSel.appendChild(o);
  }
  const outKey = state.selectedMode === 'agentAutomation' ? 'agentOutputCount' : 'outputCount';
  outSel.value = concatActive ? '1' : String(state.settings[outKey] || 2);
  outSel.disabled = concatActive;

  $('ctl-folder').value = state.settings.folderName || '';
  $('ctl-auto-rename').checked = state.settings.autoChangeFileName !== false;

  // Validation
  const validation = validateCurrentRun(prompts, assignedMedia);
  const banner = $('validation-banner');
  if (validation.warning) {
    banner.textContent = validation.warning;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  // Range inputs & Run button
  const startInput = $('range-start');
  const endInput = $('range-end');
  const total = Math.max(1, prompts.length);
  startInput.max = String(total);
  endInput.max = String(total);
  if (Number(startInput.value) < 1 || Number(startInput.value) > total) startInput.value = '1';
  endInput.value = String(total);
  updateRangeLabel(prompts.length);

  $('btn-run').disabled = state.isSending || !validation.valid || prompts.length === 0;
  $('convert-summary').textContent = `${prompts.length} prompt(s) · ${(form.media || []).length} media`;

  renderQueue();
}

function updateRangeLabel(totalPrompts) {
  const s = Math.max(1, Math.min(totalPrompts || 1, Number($('range-start').value) || 1));
  const e = Math.max(s, Math.min(totalPrompts || 1, Number($('range-end').value) || totalPrompts || 1));
  $('range-popover-title').textContent = `Total prompts: ${totalPrompts}`;
  $('range-info-text').textContent = `Will execute prompts ${s} to ${e}`;

  if (state.isSending) {
    $('btn-run').textContent = 'Sending...';
  } else if (totalPrompts > 1 && (s !== 1 || e !== totalPrompts)) {
    $('btn-run').textContent = s === e ? `Run (${s})` : `Run (${s}-${e})`;
  } else {
    $('btn-run').textContent = 'Run';
  }
}

function renderSettingsTab() {
  const form = $('settings-form');
  const fields = [
    {
      key: 'defaultMode',
      label: 'Default Mode',
      type: 'select',
      options: MODES.map((m) => ({ value: m.id, label: m.label })),
    },
    {
      key: 'defaultAgentMode',
      label: 'Default Agent Mode',
      type: 'select',
      options: AGENT_TYPES.map((a) => ({ value: a.id, label: a.label })),
    },
    {
      key: 'model',
      label: 'Video Model',
      type: 'select',
      options: VIDEO_MODELS.map((m) => ({ value: m, label: m })),
    },
    {
      key: 'imageModel',
      label: 'Image Model',
      type: 'select',
      options: IMAGE_MODELS.map((m) => ({ value: m, label: m })),
    },
    {
      key: 'aspectRatio',
      label: 'Aspect Ratio',
      type: 'select',
      options: ASPECT_RATIOS,
    },
    {
      key: 'defaultVideoOption',
      label: 'Default Video Duration Option',
      type: 'select',
      options: VIDEO_PROMPT_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
    },
    {
      key: 'defaultImageOption',
      label: 'Default Image Mode Option',
      type: 'select',
      options: IMAGE_PROMPT_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
    },
    {
      key: 'autoDownloadVideoQuality',
      label: 'Auto Download Quality (Video)',
      type: 'select',
      options: VIDEO_DOWNLOAD_QUALITIES,
    },
    {
      key: 'autoDownloadImageQuality',
      label: 'Auto Download Quality (Image)',
      type: 'select',
      options: IMAGE_DOWNLOAD_QUALITIES,
    },
    {
      key: 'maxRetries',
      label: 'Max Retries on Failure (0–20)',
      type: 'number',
      min: 0,
      max: 20,
      step: 1,
    },
    {
      key: 'automationZoom',
      label: 'Automation Page Zoom (0.4 – 1.0)',
      type: 'number',
      min: 0.4,
      max: 1.0,
      step: 0.1,
    },
  ];

  form.innerHTML = '';
  for (const f of fields) {
    const wrap = document.createElement('div');
    const lbl = document.createElement('label');
    lbl.className = 'field-label';
    lbl.textContent = f.label;
    wrap.appendChild(lbl);

    if (f.type === 'select') {
      const sel = document.createElement('select');
      sel.className = 'select';
      for (const o of f.options) {
        const optEl = document.createElement('option');
        optEl.value = o.value;
        optEl.textContent = o.label;
        sel.appendChild(optEl);
      }
      sel.value = String(state.settings[f.key]);
      sel.onchange = () => {
        state.settings[f.key] = sel.value;
        saveSettings();
        if (f.key === 'defaultMode') {
          state.selectedMode = sel.value;
          renderControlTab();
        }
      };
      wrap.appendChild(sel);
    } else {
      const inp = document.createElement('input');
      inp.className = 'input';
      inp.type = 'number';
      inp.min = String(f.min);
      inp.max = String(f.max);
      inp.step = String(f.step);
      inp.value = String(state.settings[f.key]);
      inp.onchange = () => {
        const val = parseFloat(inp.value);
        if (!Number.isNaN(val)) {
          state.settings[f.key] = Math.max(f.min, Math.min(f.max, val));
          saveSettings();
        }
      };
      wrap.appendChild(inp);
    }
    form.appendChild(wrap);
  }
}

function renderLogs() {
  $('log-count-badge').textContent = String(state.logs.length);
  const filter = $('log-filter').value;
  const filtered =
    filter === 'all' ? state.logs : state.logs.filter((l) => l.level === filter);

  const box = $('logs-container');
  if (filtered.length === 0) {
    box.innerHTML = '<div class="empty-muted">No matching logs yet.</div>';
    return;
  }

  box.innerHTML = '';
  for (const entry of filtered) {
    const row = document.createElement('div');
    row.className = 'log-row';
    const time = new Date(entry.timestamp).toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const badgeClass =
      entry.level === 'error'
        ? 'badge-danger'
        : entry.level === 'warn'
        ? 'badge-warn'
        : 'badge-neutral';
    row.innerHTML = `
      <span class="log-time">${time}</span>
      <span class="badge ${badgeClass}">${entry.level.toUpperCase()}</span>
      <span class="log-msg">${escapeHtml(entry.message)}</span>
    `;
    box.appendChild(row);
  }

  if ($('log-autoscroll').checked) {
    box.scrollTop = box.scrollHeight;
  }
}

// --- Media Upload Handling ---

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function sortMedia(list, mode) {
  const copy = [...list];
  switch (mode) {
    case 'name-asc':
      return copy.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    case 'name-desc':
      return copy.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
    case 'date-newest':
      return copy.sort((a, b) => b.uploadedAt - a.uploadedAt);
    case 'date-oldest':
      return copy.sort((a, b) => a.uploadedAt - b.uploadedAt);
    default:
      return copy;
  }
}

async function handleMediaFiles(fileList) {
  const form = getCurrentForm();
  if (!form.media) form.media = [];
  const allowVideo =
    (state.selectedMode === 'componentsToVideo' || state.selectedMode === 'agentAutomation') &&
    state.settings.model.toLowerCase().includes('omni');

  for (const file of Array.from(fileList || [])) {
    const okImg = file.type.startsWith('image/');
    const okVid = allowVideo && file.type.startsWith('video/');
    if (!okImg && !okVid) continue;
    try {
      const base64 = await readFileAsDataUrl(file);
      form.media.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        name: file.name,
        base64,
        uploadedAt: Date.now(),
      });
    } catch {
      // Ignore failed read
    }
  }
  form.media = sortMedia(form.media, state.mediaSort);
  renderControlTab();
}

// --- Execution ---

async function runPrompts(range = null) {
  const form = getCurrentForm();
  const prompts = parsePrompts(form.prompt);
  if (prompts.length === 0) return;

  const assignedMedia = getMediaForPrompts(prompts, form);
  const validation = validateCurrentRun(prompts, assignedMedia);
  if (!validation.valid) {
    showToast('Cannot start run', validation.warning, 'warn');
    return;
  }

  state.isSending = true;
  renderControlTab();

  try {
    const concatActive = hasAnyConcat(form, prompts);
    const isAgent = state.selectedMode === 'agentAutomation';
    const effectiveMode = isAgent ? state.agentType : state.selectedMode;
    const isVideo = isVideoWorkflowMode();

    const concurrent = isAgent ? 1 : concatActive ? 1 : state.settings.concurrentPrompts;
    const outputCount = concatActive
      ? 1
      : isAgent
      ? state.settings.agentOutputCount
      : state.settings.outputCount;

    const payloads = prompts.map((pText, idx) => ({
      prompt: pText,
      mode: effectiveMode,
      images: (assignedMedia[idx] || []).map((m) => ({
        id: m.id,
        base64: m.base64,
        name: m.name,
      })),
      speaker: isVideo ? getSpeakerForPrompt(pText) : null,
      characters: getCharactersForPrompt(pText),
      aspectRatio: state.settings.aspectRatio,
      outputCount,
      model: isVideo ? state.settings.model : state.settings.imageModel,
      videoOption: getPromptOption(form, idx, prompts.length),
      promptIndex: idx + 1,
      autoDownloadResourceQuality: isVideo
        ? state.settings.autoDownloadVideoQuality
        : state.settings.autoDownloadImageQuality,
      concurrentPrompts: concurrent,
      promptDelaySecondsMin: state.settings.promptDelaySecondsMin,
      promptDelaySecondsMax: state.settings.promptDelaySecondsMax,
      isConcat: isConcatOption(getPromptOption(form, idx, prompts.length)),
      maxRetries: state.settings.maxRetries,
      autoChangeFileName: state.settings.autoChangeFileName,
      folderName: state.settings.folderName,
      automationZoom: state.settings.automationZoom ?? 0.5,
    }));

    const startIdx = range ? Math.max(0, range.start - 1) : 0;
    const endIdx = range ? Math.min(payloads.length, range.end) : payloads.length;
    const slice = payloads.slice(startIdx, endIdx);

    await sendJobToFlow(slice, {
      concurrentPrompts: concurrent,
      promptDelaySecondsMin: state.settings.promptDelaySecondsMin,
      promptDelaySecondsMax: state.settings.promptDelaySecondsMax,
    });

    await refreshUsagePill();
    showToast('Queued on Google Flow', `${slice.length} prompt(s) started.`, 'success');
  } catch (err) {
    showToast('Failed to send job', err.message, 'error', 7000);
  } finally {
    state.isSending = false;
    renderControlTab();
  }
}

// --- Flow Tab Polling ---

async function checkFlowTab() {
  try {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    const onFlow = Boolean(active?.url && isFlowUrl(active.url));
    const anyFlowId = onFlow ? active.id : await findFlowTabId();

    const dot = $('flow-status-dot');
    const txt = $('flow-status-text');
    if (anyFlowId !== null) {
      dot.className = 'status-dot status-dot--ok';
      txt.textContent = onFlow ? 'Flow Ready' : 'Flow Tab Found';
    } else {
      dot.className = 'status-dot status-dot--warn';
      txt.textContent = 'Open Flow';
    }

    const overlay = $('not-on-flow-overlay');
    if (!onFlow && !state.overlayDismissed) {
      overlay.classList.remove('hidden');
    } else {
      overlay.classList.add('hidden');
    }
  } catch {
    // Ignore
  }
}

// --- Bind Events ---

function bindEvents() {
  // Tabs
  document.querySelectorAll('.sp-tab').forEach((tabBtn) => {
    tabBtn.onclick = () => {
      const target = tabBtn.dataset.tab;
      document.querySelectorAll('.sp-tab').forEach((b) => b.classList.toggle('active', b === tabBtn));
      document.querySelectorAll('.sp-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
      if (target === 'settings') renderSettingsTab();
      if (target === 'logs') renderLogs();
    };
  });

  // Overlay & Flow status
  $('btn-goto-flow').onclick = () => openOrFocusFlowTab();
  $('btn-flow-status').onclick = () => openOrFocusFlowTab();
  $('btn-dismiss-overlay').onclick = () => {
    state.overlayDismissed = true;
    $('not-on-flow-overlay').classList.add('hidden');
  };

  // Agent sub-mode
  $('btn-agent-image').onclick = () => {
    state.agentType = 'agentAutomationToImage';
    renderControlTab();
  };
  $('btn-agent-video').onclick = () => {
    state.agentType = 'agentAutomationToVideo';
    renderControlTab();
  };

  // Concurrency / Delay / Output / Folder / Rename
  $('ctl-concurrent').onchange = (e) => {
    state.settings.concurrentPrompts = Number(e.target.value);
    saveSettings();
  };
  $('ctl-delay-min').onchange = (e) => {
    const val = Math.max(0, Math.min(300, Number(e.target.value) || 0));
    state.settings.promptDelaySecondsMin = Math.min(val, state.settings.promptDelaySecondsMax);
    saveSettings();
    renderControlTab();
  };
  $('ctl-delay-max').onchange = (e) => {
    const val = Math.max(0, Math.min(300, Number(e.target.value) || 0));
    state.settings.promptDelaySecondsMax = Math.max(val, state.settings.promptDelaySecondsMin);
    saveSettings();
    renderControlTab();
  };
  $('ctl-output-count').onchange = (e) => {
    const key = state.selectedMode === 'agentAutomation' ? 'agentOutputCount' : 'outputCount';
    state.settings[key] = Number(e.target.value);
    saveSettings();
  };
  $('ctl-folder').oninput = (e) => {
    state.settings.folderName = e.target.value;
    saveSettings();
  };
  $('ctl-auto-rename').onchange = (e) => {
    state.settings.autoChangeFileName = e.target.checked;
    saveSettings();
  };

  // Media dropzone
  const dz = $('dropzone');
  dz.onclick = () => $('media-file-input').click();
  dz.ondragover = (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  };
  dz.ondragleave = () => dz.classList.remove('dragover');
  dz.ondrop = (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    handleMediaFiles(e.dataTransfer?.files);
  };
  $('media-file-input').onchange = (e) => {
    handleMediaFiles(e.target.files);
    e.target.value = '';
  };
  $('media-sort').onchange = (e) => {
    state.mediaSort = e.target.value;
    const form = getCurrentForm();
    if (form.media) form.media = sortMedia(form.media, state.mediaSort);
    renderControlTab();
  };
  $('btn-clear-media').onclick = () => {
    getCurrentForm().media = [];
    renderControlTab();
  };
  $('ctl-max-images').onchange = (e) => {
    const v = Number(e.target.value);
    if (state.selectedMode === 'imageToVideo') {
      state.settings.imageToVideoMaxImagesPerPrompt = v;
    } else if (state.selectedMode === 'imageToImage') {
      state.settings.imageToImageMaxImagesPerPrompt = v;
    } else {
      state.settings.componentsToVideoMaxImagesPerPrompt = v;
    }
    saveSettings();
    renderControlTab();
  };

  // Prompts & File imports
  $('ctl-prompts').oninput = (e) => {
    getCurrentForm().prompt = e.target.value;
    renderControlTab();
  };
  $('btn-upload-txt').onclick = () => $('txt-file-input').click();
  $('txt-file-input').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      getCurrentForm().prompt = (await file.text()).trim();
      renderControlTab();
    } catch (err) {
      showToast('Failed to read .txt', err.message, 'error');
    } finally {
      e.target.value = '';
    }
  };
  $('btn-upload-sheet').onclick = () => $('sheet-file-input').click();
  $('sheet-file-input').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      state.parsedSheets = await parseSpreadsheetFile(file);
      openSpreadsheetModal();
    } catch (err) {
      showToast('Spreadsheet error', err.message, 'error');
    } finally {
      e.target.value = '';
    }
  };

  // Auto-char images, Flow characters & speakers
  $('ctl-auto-char-images').onchange = (e) => {
    state.settings.autoAddCharacterImages = e.target.checked;
    saveSettings();
    renderControlTab();
  };
  $('ctl-char-control').onchange = (e) => {
    state.settings.enableCharacterControl = e.target.checked;
    saveSettings();
    renderControlTab();
  };
  $('ctl-default-chars').onchange = (e) => {
    state.settings.defaultCharacters = Array.from(e.target.selectedOptions).map((o) => o.value);
    saveSettings();
    renderControlTab();
  };
  $('btn-scan-chars').onclick = async () => {
    $('btn-scan-chars').disabled = true;
    $('btn-scan-chars').textContent = '...';
    try {
      const chars = await scanFlowCharacters();
      state.scannedCharacters = chars;
      await chrome.storage.local.set({ [STORAGE_KEYS.SCANNED_CHARACTERS]: chars });
      if (chars.length > 0 && (!state.settings.defaultCharacters || state.settings.defaultCharacters.length === 0)) {
        state.settings.defaultCharacters = [chars[0]];
        await saveSettings();
      }
      showToast('Characters scanned', `Found ${chars.length} character(s).`, 'success');
    } catch (err) {
      showToast('Scan failed', err.message, 'error');
    } finally {
      $('btn-scan-chars').disabled = false;
      $('btn-scan-chars').textContent = 'Scan';
      renderControlTab();
    }
  };

  $('ctl-auto-speaker').onchange = (e) => {
    state.settings.autoAddVoiceBySpeaker = e.target.checked;
    saveSettings();
    renderControlTab();
  };
  $('ctl-default-speaker').onchange = (e) => {
    state.settings.defaultSpeaker = e.target.value;
    saveSettings();
    renderControlTab();
  };
  $('btn-toggle-speakers').onclick = () => {
    const dir = $('speakers-directory');
    const hidden = dir.classList.toggle('hidden');
    $('btn-toggle-speakers').textContent = hidden
      ? `View ${SPEAKERS.length} supported speakers`
      : 'Hide speakers';
    if (!hidden && dir.children.length === 0) {
      for (const sp of SPEAKERS) {
        const row = document.createElement('div');
        row.className = 'speaker-row';
        row.innerHTML = `<strong>${sp.name}</strong><span class="dim">${sp.gender} · ${sp.description}</span>`;
        dir.appendChild(row);
      }
    }
  };

  // Run + Hover Range Popover
  const runWrap = $('run-wrapper');
  const rangePop = $('range-popover');
  let rangeHideTimer = null;
  runWrap.onmouseenter = () => {
    clearTimeout(rangeHideTimer);
    if (parsePrompts(getCurrentForm().prompt).length > 1) {
      rangePop.classList.remove('hidden');
    }
  };
  runWrap.onmouseleave = () => {
    rangeHideTimer = setTimeout(() => rangePop.classList.add('hidden'), 180);
  };
  $('range-start').oninput = () => updateRangeLabel(parsePrompts(getCurrentForm().prompt).length);
  $('range-end').oninput = () => updateRangeLabel(parsePrompts(getCurrentForm().prompt).length);

  $('btn-run').onclick = () => {
    const total = parsePrompts(getCurrentForm().prompt).length;
    const s = Math.max(1, Math.min(total, Number($('range-start').value) || 1));
    const e = Math.max(s, Math.min(total, Number($('range-end').value) || total));
    rangePop.classList.add('hidden');
    runPrompts({ start: s, end: e });
  };

  $('btn-clear-prompts').onclick = () => {
    const form = getCurrentForm();
    form.prompt = '';
    form.promptOptions = {};
    state.promptGroups = state.promptGroups.filter((g) => g.status !== 'completed');
    renderControlTab();
  };

  // Workflow + Hover Convert Popover
  const wfWrap = $('workflow-wrapper');
  const convPop = $('convert-popover');
  let wfHideTimer = null;
  wfWrap.onmouseenter = () => {
    clearTimeout(wfHideTimer);
    if (parsePrompts(getCurrentForm().prompt).length > 0) {
      convPop.classList.remove('hidden');
    }
  };
  wfWrap.onmouseleave = () => {
    wfHideTimer = setTimeout(() => convPop.classList.add('hidden'), 180);
  };
  $('btn-open-workflow').onclick = () => openWorkflowWindow();
  $('btn-convert-workflow').onclick = () => {
    const form = getCurrentForm();
    convPop.classList.add('hidden');
    openWorkflowWindow({
      mode: state.selectedMode === 'agentAutomation' ? state.agentType : state.selectedMode,
      prompt: form.prompt,
      promptOptions: { ...form.promptOptions },
      images: (form.media || []).map((m) => ({
        name: m.name,
        base64: m.base64,
        addedAt: m.uploadedAt,
      })),
    });
  };

  // Background Mode
  initBackgroundMode((status) => {
    const btn = $('btn-bg-mode');
    if (status.active) {
      btn.className = 'btn btn-success w-full';
      btn.textContent = 'Background Active (Stop)';
    } else {
      btn.className = 'btn btn-outline w-full';
      btn.textContent = 'Run in Background';
    }
  });
  $('btn-bg-mode').onclick = async () => {
    const current = initBackgroundMode();
    if (current.active) {
      stopAllBackgroundMode();
    } else {
      const res = await requestTabShare();
      if (!res.ok) showToast('Background Mode', res.reason, 'warn');
    }
  };

  // Settings Tab buttons
  $('btn-open-chrome-dl').onclick = () => chrome.tabs.create({ url: 'chrome://downloads' });
  $('btn-save-settings').onclick = async () => {
    await saveSettings();
    showToast('Settings saved', '', 'success');
  };
  $('btn-reset-settings').onclick = async () => {
    state.settings = { ...DEFAULT_SETTINGS };
    await saveSettings();
    renderSettingsTab();
    renderControlTab();
    showToast('Settings reset to defaults', '', 'info');
  };

  // Selectors override editor
  $('btn-toggle-selectors').onclick = async () => {
    const box = $('selectors-editor-box');
    const hidden = box.classList.toggle('hidden');
    if (!hidden) {
      const current = await getSelectors();
      $('selectors-json').value = JSON.stringify(current, null, 2);
    }
  };
  $('btn-save-selectors').onclick = async () => {
    try {
      const parsed = JSON.parse($('selectors-json').value);
      await saveSelectorOverrides(parsed);
      showToast('Selectors saved', 'Flow V1 will use your custom selectors immediately.', 'success');
    } catch (err) {
      showToast('Invalid JSON', err.message, 'error');
    }
  };
  $('btn-reset-selectors').onclick = async () => {
    await resetSelectorOverrides();
    $('selectors-json').value = JSON.stringify(DEFAULT_SELECTORS, null, 2);
    showToast('Selectors reset', 'Restored built-in default selectors.', 'info');
  };

  // Debug logs
  $('log-filter').onchange = renderLogs;
  $('btn-copy-logs').onclick = async () => {
    const txt = state.logs
      .map((l) => `[${new Date(l.timestamp).toISOString()}] [${l.level.toUpperCase()}] ${l.message}`)
      .join('\n');
    await navigator.clipboard.writeText(txt);
    showToast('Logs copied', `${state.logs.length} entries copied.`, 'success');
  };
  $('btn-clear-logs').onclick = () => {
    state.logs = [];
    renderLogs();
  };

  // Spreadsheet Modal
  $('btn-close-sheet-modal').onclick = () => $('sheet-modal').classList.add('hidden');
  $('btn-cancel-sheet').onclick = () => $('sheet-modal').classList.add('hidden');
  $('sheet-select').onchange = renderSpreadsheetColumns;
  $('column-select').onchange = renderSpreadsheetPreview;
  $('btn-confirm-sheet').onclick = () => {
    const sIdx = Number($('sheet-select').value) || 0;
    const cIdx = Number($('column-select').value) || 0;
    const values = state.parsedSheets[sIdx]?.columns[cIdx]?.values || [];
    if (values.length > 0) {
      getCurrentForm().prompt = values.join('\n\n');
      renderControlTab();
      showToast('Imported prompts', `${values.length} prompt(s) loaded.`, 'success');
    }
    $('sheet-modal').classList.add('hidden');
  };
}

function openSpreadsheetModal() {
  const sSel = $('sheet-select');
  sSel.innerHTML = '';
  state.parsedSheets.forEach((s, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = s.name;
    sSel.appendChild(opt);
  });
  renderSpreadsheetColumns();
  $('sheet-modal').classList.remove('hidden');
}

function renderSpreadsheetColumns() {
  const sIdx = Number($('sheet-select').value) || 0;
  const cols = state.parsedSheets[sIdx]?.columns || [];
  const cSel = $('column-select');
  cSel.innerHTML = '';
  let bestCol = 0;
  let bestLen = -1;
  cols.forEach((c, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = `${c.header} (${c.values.length} rows)`;
    cSel.appendChild(opt);
    if (c.totalLength > bestLen) {
      bestLen = c.totalLength;
      bestCol = idx;
    }
  });
  cSel.value = String(bestCol);
  renderSpreadsheetPreview();
}

function renderSpreadsheetPreview() {
  const sIdx = Number($('sheet-select').value) || 0;
  const cIdx = Number($('column-select').value) || 0;
  const values = state.parsedSheets[sIdx]?.columns[cIdx]?.values || [];
  const prev = $('sheet-preview');
  if (values.length === 0) {
    prev.innerHTML = '<div class="empty-muted">No rows in this column.</div>';
    $('btn-confirm-sheet').disabled = true;
    return;
  }
  $('btn-confirm-sheet').disabled = false;
  prev.innerHTML = values
    .slice(0, 12)
    .map((v, i) => `<div class="sheet-preview-row">${i + 1}. ${escapeHtml(v.slice(0, 100))}</div>`)
    .join('');
  if (values.length > 12) {
    prev.innerHTML += `<div class="field-hint">+ ${values.length - 12} more rows...</div>`;
  }
  $('btn-confirm-sheet').textContent = `Import ${values.length} Prompts`;
}

// --- Runtime Messages ---

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg?.type) return;
  if (msg.type === MSG.ACTION_LOG && msg.data) {
    state.logs.push(msg.data);
    if (state.logs.length > 500) state.logs = state.logs.slice(-500);
    renderLogs();
  } else if (msg.type === MSG.VIDEO_GENERATION_PROGRESS && msg.data) {
    const { groupId, promptIndex, percentage, status } = msg.data;
    if (groupId) {
      state.progressMap.set(`${groupId}:${promptIndex}`, { percentage, status });
      renderQueue();
    }
  } else if (msg.type === MSG.CONTENT_SCRIPT_RESET) {
    state.promptGroups = [];
    state.progressMap.clear();
    renderQueue();
  } else if (msg.type === MSG.PROMPT_GROUP_STATUS && msg.data) {
    const g = msg.data;
    const idx = state.promptGroups.findIndex((x) => x.id === g.id);
    if (idx >= 0) {
      state.promptGroups[idx] = { ...state.promptGroups[idx], ...g };
    } else {
      state.promptGroups.push(g);
      state.expandedGroupId = g.id;
    }
    state.promptGroups.sort((a, b) => a.createdAt - b.createdAt);
    renderQueue();
  }
});

// --- Init ---

(async () => {
  chrome.runtime.connect(chrome.runtime.id, { name: 'side-panel' });
  await loadInitialState();
  bindEvents();
  renderControlTab();
  renderSettingsTab();
  checkFlowTab();
  setInterval(checkFlowTab, 2000);
})();
