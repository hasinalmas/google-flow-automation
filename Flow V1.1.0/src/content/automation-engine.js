import { MSG } from '../config/constants.js';
import { queryAll } from '../core/dom-query.js';
import { findImageMentionSpans, findCharacterMentionSpans } from '../core/mentions.js';
import {
  sleep,
  attachDebugger,
  insertText,
  sendKey,
  moveCaretToEnd,
  hoverElement,
  clickElement,
  waitForElement,
  waitUntilHidden,
  hasConfigChanged,
  extractLastFrameFromVideo,
  sanitizeSlug,
  normalizeMediaPayload,
} from './dom-actions.js';

function emitLog(level, parts) {
  const message = parts
    .map((p) => (typeof p === 'string' ? p : p instanceof Error ? p.message : JSON.stringify(p)))
    .join(' ');
  try {
    chrome.runtime
      .sendMessage({
        type: MSG.ACTION_LOG,
        data: { level, message, timestamp: Date.now() },
      })
      .catch(() => {});
  } catch {
    // Ignore
  }
}

export const logInfo = (...args) => emitLog('info', args);
export const logWarn = (...args) => emitLog('warn', args);
export const logError = (...args) => emitLog('error', args);

let uiModeConfigured = false;

export function resetSessionFlags() {
  uiModeConfigured = false;
}

async function ensureMainProjectView(selectors, isCancelled) {
  if (window.location.href.includes('/trash') || window.location.href.includes('/characters')) {
    await clickElement(selectors.backProjectButton, 'Back to main project page', isCancelled);
    await sleep(1000, isCancelled);
  }
}

async function createFlowProject(selectors, isCancelled) {
  try {
    const btns = await waitForElement(selectors.createProjectButton, isCancelled);
    if (!btns || btns.length === 0) {
      logWarn('Could not find create project button');
      return false;
    }
    await clickElement(selectors.createProjectButton, 'Create project button', isCancelled);
    await sleep(2500, isCancelled);
    await waitForElement(selectors.configButton, isCancelled, 10000);
    return true;
  } catch (err) {
    if (String(err).includes('Cancelled')) throw err;
    logError('Error creating Flow project:', err);
    return false;
  }
}

async function preconfigureUIMode(selectors, isCancelled) {
  if (queryAll(selectors.selectAllItemMode).length > 0) {
    await clickElement(selectors.selectAllItemMode, 'Select all items mode', isCancelled);
  }
  if (uiModeConfigured) return true;

  if (queryAll(selectors.configureUIModeButton).length > 0) {
    await clickElement(selectors.configureUIModeButton, 'Open UI View Settings', isCancelled);
  }
  if (queryAll(selectors.selectGridModeOption).length > 0) {
    await clickElement(selectors.selectGridModeOption, 'Select Grid Mode', isCancelled);
  }
  if (queryAll(selectors.selectSizeGridModeOption).length > 0) {
    await clickElement(selectors.selectSizeGridModeOption, 'Select Grid Size', isCancelled);
  }
  if (queryAll(selectors.selectShowTextModeOption).length > 0) {
    await clickElement(selectors.selectShowTextModeOption, 'Enable Show Text', isCancelled);
  }
  if (queryAll(selectors.selectClearPromptModeOption).length > 0) {
    await clickElement(selectors.selectClearPromptModeOption, 'Enable Clear Prompt', isCancelled);
  }
  if (queryAll(selectors.closeConfigureUIModeButton).length > 0) {
    await clickElement(selectors.closeConfigureUIModeButton, 'Close UI View Settings', isCancelled);
  }
  uiModeConfigured = true;
  return true;
}

async function selectSpeakerVoice(payload, selectors, isCancelled) {
  await clickElement(selectors.addImageButton, 'Open speaker menu', isCancelled);
  if (queryAll(selectors.selectSpeakerType).length > 0) {
    await clickElement(selectors.selectSpeakerType, 'Select speaker category', isCancelled);
  }

  const speakerName = payload.speaker ?? '';
  const firstRowSel = `${selectors.virtuosoItemList}:eq(0)`;
  await clickElement(selectors.searchUploadedImage, 'Focus speaker search input', isCancelled);
  const input = queryAll(selectors.searchUploadedImage)[0];
  if (input) {
    input.value = speakerName;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(500, isCancelled);
  }

  if (queryAll(firstRowSel).length > 0) {
    logInfo(`Selected speaker "${speakerName}"`);
    await clickElement(`${firstRowSel} > div > div > div:eq(1)`, `Speaker "${speakerName}"`, isCancelled);
    return true;
  }
  return false;
}

function collectDomDiagnostics(mode) {
  try {
    if (typeof document === 'undefined') return '';
    const cleanText = (el) => String(el?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (mode === 'page') {
      const flowTags = [...new Set(
        [...document.querySelectorAll('*')]
          .map((e) => e.tagName.toLowerCase())
          .filter((t) => t.startsWith('flow-'))
      )].slice(0, 25);
      const visBtns = [...document.querySelectorAll('button, [role="button"]')]
        .slice(0, 30)
        .map((b) => `"${cleanText(b)}"(aria="${b.getAttribute('aria-label') || ''}")`);
      const overlays = [...document.querySelectorAll('[popover], .cdk-overlay-pane, [role="menu"], [role="listbox"], [role="dialog"]')]
        .slice(0, 12)
        .map((o) => `${o.tagName.toLowerCase()}(${cleanText(o)})`);
      return `flowTags=[${flowTags.join(', ')}] btns=[${visBtns.join(', ')}] overlays=[${overlays.join(', ')}]`;
    }
    if (mode === 'settings') {
      const settingsBtns = [...document.querySelectorAll('flow-prompt-box-settings button, flow-prompt-box-settings mat-button-toggle')].map(
        (b) => `${b.tagName.toLowerCase()}("${cleanText(b)}")`
      );
      const menuItems = [
        ...document.querySelectorAll(
          'div[popover], .cdk-overlay-pane, [role="menu"], [role="listbox"], flow-menu-item, mat-option, [role="menuitem"], [role="option"]'
        ),
      ]
        .slice(0, 20)
        .map((m) => `${m.tagName.toLowerCase()}${m.getAttribute('role') ? `[role=${m.getAttribute('role')}]` : ''}("${cleanText(m)}")`);
      const extra = settingsBtns.length === 0 && menuItems.length === 0 ? ` | ${collectDomDiagnostics('page')}` : '';
      return `settings=[${settingsBtns.join(', ')}] menus=[${menuItems.join(', ')}]${extra}`;
    }
    if (mode === 'media') {
      const pop = document.querySelector('flow-add-menu-popover-content');
      if (!pop) return `no flow-add-menu-popover-content found | ${collectDomDiagnostics('page')}`;
      const imgs = pop.querySelectorAll('img').length;
      const btns = [...pop.querySelectorAll('button, [role="button"]')].map(
        (b) => `"${cleanText(b)}"(d=${Boolean(b.disabled)},ad=${b.getAttribute('aria-disabled')})`
      );
      const list = pop.querySelector('flow-add-menu-asset-list, cdk-virtual-scroll-viewport, div.cdk-virtual-scroll-content-wrapper');
      const listKids = list
        ? [...list.querySelectorAll(':scope > *')].slice(0, 6).map((k) => `${k.tagName.toLowerCase()}("${cleanText(k)}")`)
        : [];
      return `imgs=${imgs} hasShadow=${Boolean(pop.shadowRoot)} btns=[${btns.join(', ')}] listTag=${list?.tagName?.toLowerCase() || 'none'} kids=[${listKids.join(', ')}]`;
    }
  } catch {
    return '';
  }
  return '';
}

const ASPECT_RATIO_ALIASES = {
  '16:9': ['Landscape', 'crop_16_9'],
  '9:16': ['Portrait', 'crop_9_16'],
  landscape: ['Landscape', '16:9', 'crop_16_9'],
  portrait: ['Portrait', '9:16', 'crop_9_16'],
  square: ['Square', '1:1', 'crop_square'],
};

export async function selectAspectRatio(payload, selectors, isCancelled) {
  let clickedDropdown = false;
  if (selectors.aspectRatioButton && queryAll(selectors.aspectRatioButton).length > 0) {
    await clickElement(selectors.aspectRatioButton, 'Aspect ratio dropdown', isCancelled);
    clickedDropdown = true;
  }
  const rawRatio = String(payload.aspectRatio ?? '');
  const candidates = [
    rawRatio,
    rawRatio.includes(':') ? rawRatio.replaceAll(':', '_') : null,
    ...(ASPECT_RATIO_ALIASES[rawRatio.toLowerCase()] || []),
  ].filter((v, idx, arr) => v && arr.indexOf(v) === idx);

  for (let i = 0; i < candidates.length; i++) {
    const candSel = selectors.aspectRatioTemplate.replaceAll('{aspectRatio}', candidates[i]);
    const found = await waitForElement(candSel, isCancelled, i === 0 ? 1800 : 700, 150);
    if (found && found.length > 0) {
      await clickElement(candSel, `Aspect ratio: ${payload.aspectRatio}`, isCancelled);
      return;
    }
  }
  logWarn(`Aspect ratio option not found: ${payload.aspectRatio} | [DIAG] ${collectDomDiagnostics('settings')}`);
  if (clickedDropdown) {
    await sendKey('Escape', 'Escape', 27);
    await sleep(150, isCancelled);
  }
}

export async function selectModelOption(payload, selectors, isCancelled, logLabel = 'Model') {
  await clickElement(selectors.modelSelectButton, 'Model selector dropdown', isCancelled);
  const rawModel = String(payload.model ?? '');
  const stripped = rawModel.replace(/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\s]+/gu, '').trim();
  const candidates = [rawModel, stripped].filter((v, idx, arr) => v && arr.indexOf(v) === idx);

  for (let i = 0; i < candidates.length; i++) {
    const modelSel = selectors.modelTemplate.replaceAll('{model}', candidates[i]);
    const found = await waitForElement(modelSel, isCancelled, i === 0 ? 2500 : 1000, 150);
    if (found && found.length > 0) {
      await clickElement(modelSel, `${logLabel}: ${payload.model}`, isCancelled);
      return;
    }
  }
  logWarn(`${logLabel} option not found: ${payload.model} | [DIAG] ${collectDomDiagnostics('settings')}`);
  await sendKey('Escape', 'Escape', 27);
  await sleep(150, isCancelled);
}

async function configureVideo(payload, selectors, isCancelled) {
  try {
    if (isCancelled?.()) return false;

    if (payload.outputPreviousPrompt?.extractedFrame) {
      payload.mode = 'imageToVideo';
      payload.images = payload.images || [];
      payload.images.unshift({
        base64: payload.outputPreviousPrompt.extractedFrame,
        name: `extracted-frame-${Date.now()}.jpg`,
      });
      logInfo('Injected last frame from previous video as start frame');
    }

    logInfo('Configuring video generation settings...');
    await waitForElement(selectors.configButton, isCancelled, 8000);
    await clickElement(selectors.configButton, 'Configuration button', isCancelled);
    await sleep(250, isCancelled);

    if (
      hasConfigChanged([
        ['mode', payload.mode],
        ['extractedFrame', payload.outputPreviousPrompt?.extractedFrame || 'no'],
      ])
    ) {
      await clickElement(selectors.selectVideoMode, 'Select Video mode', isCancelled);
      if (payload.mode === 'textToVideo') {
        await clickElement(selectors.textToVideoModeOption, 'Text to Video option', isCancelled);
      } else if (payload.mode === 'imageToVideo' || payload.mode === 'componentsToVideo') {
        await clickElement(selectors.componentToVideoModeOption, 'Components/Image to Video option', isCancelled);
      }
    }

    if (hasConfigChanged([['aspectRatio', payload.aspectRatio]], true)) {
      await selectAspectRatio(payload, selectors, isCancelled);
    }

    if (hasConfigChanged([['outputCount', payload.outputCount]], true)) {
      const countSel = selectors.outputCountTemplate.replaceAll('{outputCount}', `${payload.outputCount}`);
      const found = await waitForElement(countSel, isCancelled);
      if (found && found.length > 0) {
        await clickElement(countSel, `Output count: ${payload.outputCount}`, isCancelled);
      } else {
        logWarn(`Output count option not found: ${payload.outputCount}`);
      }
    }

    if (hasConfigChanged([['model', payload.model]], true)) {
      await selectModelOption(payload, selectors, isCancelled, 'Model');
    }

    if (payload.model.includes('Omni 1.1 Flash') && hasConfigChanged([['videoOption', payload.videoOption]], true)) {
      await sleep(1000, isCancelled);
      const sec = String(payload.videoOption || '8s').split('s')[0];
      const lenSel = selectors.videoLengthTemplate.replaceAll('{videoLength}', sec);
      if (queryAll(lenSel).length > 0) {
        await clickElement(lenSel, `Video duration: ${sec}s`, isCancelled);
      } else {
        logWarn(`Video duration option not found: ${payload.videoOption}`);
      }
    } else if (
      payload.model.includes('Omni 1.2 Flash') &&
      hasConfigChanged([['videoOption', payload.videoOption]], true)
    ) {
      const seconds = Math.min(15, Math.max(3, parseInt(payload.videoOption, 10) || 8));
      if (queryAll(selectors.videoLengthTrack).length > 0) {
        await clickElement(
          selectors.videoLengthTrack,
          `Video duration slider: ${seconds}s`,
          isCancelled,
          5000,
          100,
          (rect) => ({
            x: Math.round(rect.left + ((seconds - 3) / 12) * rect.width),
            y: Math.round(rect.top + rect.height / 2),
          })
        );
      } else {
        logWarn(`Video duration slider not found: ${payload.videoOption}`);
      }
    }

    await clickElement(selectors.configButtonActived, 'Close configuration panel', isCancelled);

    if (hasConfigChanged([['speaker', payload.speaker]], true) && payload.speaker) {
      const ok = await selectSpeakerVoice(payload, selectors, isCancelled);
      if (!ok) logWarn(`Failed to select speaker: ${payload.speaker}`);
    }

    return true;
  } catch (err) {
    if (String(err).includes('Cancelled')) throw err;
    logError('Error in configureVideo:', err, `| [DIAG] ${collectDomDiagnostics('settings')}`);
    return false;
  }
}

async function configureImage(payload, selectors, isCancelled) {
  try {
    if (isCancelled?.()) return false;
    let editingPrevious = false;
    const doneBtn = queryAll(selectors.downloadDoneButton);

    if (payload.outputPreviousPrompt?.tileIds?.length > 0) {
      const tileSel = resolveTileSelector(payload.outputPreviousPrompt.tileIds[0], selectors);
      const found = await waitForElement(tileSel, isCancelled);
      if (found && found.length > 0) {
        await clickElement(tileSel, 'Open previous image to edit', isCancelled);
        editingPrevious = true;
      }
    } else if (doneBtn.length > 0) {
      await clickElement(selectors.downloadDoneButton, 'Exit image editor', isCancelled);
    }

    if (!editingPrevious) {
      logInfo('Configuring image generation settings...');
      await waitForElement(selectors.configButton, isCancelled, 8000);
      await clickElement(selectors.configButton, 'Configuration button', isCancelled);
      await sleep(250, isCancelled);

      if (hasConfigChanged([['mode', payload.mode]], true)) {
        await clickElement(selectors.selectImageMode, 'Select Image mode', isCancelled);
      }

      if (hasConfigChanged([['aspectRatio', payload.aspectRatio]], true)) {
        await selectAspectRatio(payload, selectors, isCancelled);
      }

      if (hasConfigChanged([['outputCount', payload.outputCount]], true)) {
        const countSel = selectors.outputCountTemplate.replaceAll('{outputCount}', `${payload.outputCount}`);
        const found = await waitForElement(countSel, isCancelled);
        if (found && found.length > 0) {
          await clickElement(countSel, `Image count: ${payload.outputCount}`, isCancelled);
        } else {
          logWarn(`Image count option not found: ${payload.outputCount}`);
        }
      }

      if (hasConfigChanged([['model', payload.model]], true)) {
        await selectModelOption(payload, selectors, isCancelled, 'Image model');
      }

      await clickElement(selectors.configButtonActived, 'Close configuration panel', isCancelled);
    }
    return true;
  } catch (err) {
    if (String(err).includes('Cancelled')) throw err;
    logError('Error in configureImage:', err, `| [DIAG] ${collectDomDiagnostics('settings')}`);
    return false;
  }
}

async function configureAgentAutomation(payload, selectors, isCancelled) {
  try {
    if (isCancelled?.()) return false;
    let editingPrevious = false;
    const doneBtn = queryAll(selectors.downloadDoneButton);

    if (payload.outputPreviousPrompt?.tileIds?.length > 0) {
      const tileSel = resolveTileSelector(payload.outputPreviousPrompt.tileIds[0], selectors);
      const found = await waitForElement(tileSel, isCancelled);
      if (found && found.length > 0) {
        await clickElement(tileSel, 'Open previous image to edit', isCancelled);
        editingPrevious = true;
      }
    } else if (doneBtn.length > 0) {
      await clickElement(selectors.downloadDoneButton, 'Exit image editor', isCancelled);
    }

    if (!editingPrevious) {
      await clickElement(selectors.configButton, 'Configuration button', isCancelled);
      await clickElement(selectors.neverAskAgentSettingButton, 'Select Never Ask setting', isCancelled);
      await clickElement(selectors.saveAgentSettings, 'Save agent settings', isCancelled);
    }
    return true;
  } catch (err) {
    if (String(err).includes('Cancelled')) throw err;
    logError('Error in configureAgentAutomation:', err);
    return false;
  }
}

async function confirmSelectedAsset(selectors, isCancelled = null, timeoutMs = 1200) {
  if (!selectors.addToPromptButton) return;
  const btn = await waitForElement(selectors.addToPromptButton, isCancelled, timeoutMs, 100);
  if (btn && btn.length > 0) {
    await clickElement(selectors.addToPromptButton, 'Add to prompt', isCancelled);
    await sleep(300, isCancelled);
  }
}

export async function trySelectOrConfirmAsset(
  firstItemSel,
  shortPrefix,
  selectors,
  isCancelled,
  allowImgOnlyConfirm = false
) {
  if (queryAll(firstItemSel).length > 0) {
    await clickElement(firstItemSel, 'Select uploaded asset', isCancelled);
    await confirmSelectedAsset(selectors, isCancelled);
    return true;
  }

  const addSel =
    selectors.addToPromptButton ||
    'flow-add-menu-popover-content button:contains("Add to prompt"), button:contains("Add to prompt")';
  let readyAddButtons = queryAll(addSel).filter(
    (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true'
  );
  let targetClickSel = addSel;

  if (readyAddButtons.length === 0) {
    const ciButtons = queryAll('flow-add-menu-popover-content button, flow-add-menu-popover-content [role="button"], button').filter(
      (btn) =>
        !btn.disabled &&
        btn.getAttribute('aria-disabled') !== 'true' &&
        String(btn.textContent || '').toLowerCase().includes('add to prompt')
    );
    if (ciButtons.length > 0) {
      readyAddButtons = ciButtons;
      const exactLabel = String(ciButtons[0].textContent || '').replace(/\s+/g, ' ').trim();
      targetClickSel = `button:contains("${exactLabel}"), [role="button"]:contains("${exactLabel}")`;
    }
  }
  if (readyAddButtons.length === 0) return false;

  const escapedPrefix = shortPrefix.replaceAll('"', '\\"');
  const hasPrefixMatch =
    escapedPrefix.length > 0 &&
    queryAll(`flow-add-menu-popover-content:contains("${escapedPrefix}")`).length > 0;
  const hasPreviewImg = queryAll('flow-add-menu-popover-content img').length > 0;

  if (hasPrefixMatch || (allowImgOnlyConfirm && hasPreviewImg)) {
    await clickElement(targetClickSel, 'Add to prompt', isCancelled);
    await sleep(300, isCancelled);
    return true;
  }
  return false;
}

async function uploadSingleMedia(payload, idx, selectors, isCancelled) {
  if (queryAll(selectors.addImageButton).length === 0) {
    logWarn('Add image button not found, skipping upload');
    return false;
  }

  document.documentElement.setAttribute('data-flow-v1-active', 'true');
  try {
    await clickElement(selectors.addImageButton, `Open media picker (${idx + 1})`, isCancelled);
    const media = payload.images?.[idx];
    const isVideo =
      media &&
      (media.base64?.startsWith('data:video/') ||
        /\.(mp4|webm|mov|avi|mkv|3gp|flv|wmv)$/i.test(media.name || ''));

    if (isVideo) {
      if (queryAll(selectors.selectUploadVideoType).length > 0) {
        await clickElement(selectors.selectUploadVideoType, 'Select upload video option', isCancelled);
      }
    } else if (queryAll(selectors.selectUploadImageType).length > 0) {
      await clickElement(selectors.selectUploadImageType, 'Select upload image option', isCancelled);
    }

    const sortFound = await waitForElement(selectors.sortOptionsButton, isCancelled, 3000, 150);
    if (sortFound && sortFound.length > 0) {
      await clickElement(selectors.sortOptionsButton, 'Sort options', isCancelled);
      await clickElement(selectors.sortLatestOption, 'Sort by latest', isCancelled);
    }

    const baseName = (media?.name ?? '').replace(/\.[^/.]+$/, '');
    const shortPrefix = baseName.slice(0, Math.min(16, baseName.length));
    const firstItemSel = selectors.firstFoundedItemSelector
      .replaceAll('{filename}', baseName)
      .replaceAll('{shortFilename}', shortPrefix);

    await clickElement(selectors.searchUploadedImage, 'Search media input', isCancelled);
    const searchEl = queryAll(selectors.searchUploadedImage)[0];
    if (searchEl) {
      searchEl.value = baseName;
      searchEl.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(500, isCancelled);
    }

    if (await trySelectOrConfirmAsset(firstItemSel, shortPrefix, selectors, isCancelled, false)) {
      logInfo(`Reusing existing uploaded asset "${baseName}"`);
      return true;
    }

    await clickElement(selectors.uploadMediaButton, 'Upload media button', isCancelled);

    if (media?.base64) {
      const normalized = normalizeMediaPayload(media);
      let mimeType = 'image/jpeg';
      if (normalized.base64.startsWith('data:')) {
        const m = normalized.base64.match(/^data:([^;]+);/);
        if (m) mimeType = m[1];
      }
      document.dispatchEvent(
        new CustomEvent('FLOW_V1_UPLOAD_FILE', {
          detail: {
            base64: normalized.base64,
            filename: normalized.name,
            mimeType,
          },
        })
      );
    }

    await sleep(2000, isCancelled);

    if (queryAll(selectors.agreeTermUploadedVideoButton).length > 0) {
      await clickElement(selectors.agreeTermUploadedVideoButton, 'Agree uploaded video terms', isCancelled);
      await sleep(1000, isCancelled);
      await clickElement(selectors.addImageButton, `Re-open media picker (${idx + 1})`, isCancelled);
      if (queryAll(selectors.selectUploadVideoType).length > 0) {
        await clickElement(selectors.selectUploadVideoType, 'Select upload video option', isCancelled);
      }
    }

    for (let sec = 0; sec < 180; sec++) {
      await sleep(1000, isCancelled);
      if (await trySelectOrConfirmAsset(firstItemSel, shortPrefix, selectors, isCancelled, sec >= 2)) {
        logInfo(`Uploaded "${baseName}" ready after ${sec + 1}s`);
        return true;
      }
      if (sec === 9) {
        logWarn(`[DIAG] Media popover at 10s: ${collectDomDiagnostics('media')}`);
      }
      if ((sec + 1) % 5 === 0) {
        logInfo(`Waiting for upload "${baseName}" (${sec + 1}/180s)...`);
      }
    }
    return false;
  } finally {
    document.documentElement.removeAttribute('data-flow-v1-active');
  }
}

async function mentionAssetInline(cleanName, categorySelector, kindLabel, selectors) {
  logInfo(`Mentioning ${kindLabel} @${cleanName}`);
  await sendKey('@', 'Digit2', 50);
  await sleep(300);
  if (categorySelector && queryAll(categorySelector).length > 0) {
    await clickElement(categorySelector, `Select ${kindLabel} mention category`);
  }
  await insertText(cleanName);
  await sleep(1000);
  const shortPrefix = cleanName.slice(0, Math.min(16, cleanName.length));
  const resolvedItemSel = selectors.firstFoundedItemSelector
    .replaceAll('{filename}', cleanName)
    .replaceAll('{shortFilename}', shortPrefix);
  if (await trySelectOrConfirmAsset(resolvedItemSel, shortPrefix, selectors, null, true)) {
    await sleep(300);
    if (queryAll(resolvedItemSel).length > 0) {
      await clickElement(selectors.promptTextarea, 'Refocus prompt textarea');
    }
  } else {
    await clickElement(selectors.promptTextarea, 'Refocus prompt textarea');
  }
}

async function mentionImageInline(imageName, selectors) {
  const cleanName = String(imageName || '').replace(/\.[^/.]+$/, '');
  await mentionAssetInline(cleanName, selectors.selectUploadImageType, 'reference image', selectors);
}

async function mentionCharacterInline(charName, selectors) {
  await mentionAssetInline(String(charName || ''), selectors.selectUploadCharacterType, 'character', selectors);
}

async function fillAndSubmitPrompt(payload, selectors, isCancelled) {
  try {
    const editor = await waitForElement(selectors.promptTextarea, isCancelled);
    if (!editor || editor.length === 0) {
      logError('Could not find prompt editor');
      return false;
    }

    await sleep(1000 + 3500 * Math.random(), isCancelled);
    await clickElement(selectors.promptTextarea, 'Prompt textarea', isCancelled);
    await sleep(1000, isCancelled, true);

    const isFrameMode =
      payload.mode === 'imageToVideo' || Boolean(payload.outputPreviousPrompt?.extractedFrame);
    const isAgentImage =
      payload.mode === 'agentAutomationToImage' || payload.mode === 'agentAutomation';
    const isAgentVideo = payload.mode === 'agentAutomationToVideo';
    const agentKind = isAgentVideo ? 'videos' : 'images';

    const promptText =
      isAgentImage || isAgentVideo
        ? `Create for me ${payload.outputCount} ${agentKind}, aspect ratio ${payload.aspectRatio}, model: ${payload.model} with prompt: ${payload.prompt}`
        : payload.prompt;

    const imageSpans = isFrameMode ? [] : findImageMentionSpans(promptText, payload.images);
    const charSpans = findCharacterMentionSpans(promptText, payload.characters);

    const allMentions = [
      ...imageSpans.map((m) => ({
        index: m.index,
        length: m.length,
        type: 'image',
        targetIndex: m.imageIndex,
      })),
      ...charSpans.map((m) => ({
        index: m.index,
        length: m.length,
        type: 'character',
        targetIndex: m.characterIndex,
      })),
    ].sort((a, b) => a.index - b.index);

    const nonOverlapping = [];
    let cursor = 0;
    for (const m of allMentions) {
      if (m.index >= cursor) {
        nonOverlapping.push(m);
        cursor = m.index + m.length;
      }
    }

    if (nonOverlapping.length > 0) {
      logInfo(`Typing prompt with ${nonOverlapping.length} inline @ mention(s)`);
      let pos = 0;
      for (const m of nonOverlapping) {
        const chunk = promptText.slice(pos, m.index + m.length);
        if (chunk) {
          await insertText(chunk);
          await sleep(100, isCancelled);
        }
        await moveCaretToEnd();
        await sleep(100, isCancelled);
        await insertText(' ');
        await sleep(100, isCancelled);

        if (m.type === 'image') {
          await mentionImageInline(payload.images[m.targetIndex].name, selectors);
        } else {
          await mentionCharacterInline(payload.characters[m.targetIndex], selectors);
        }
        pos = m.index + m.length;
      }
      if (pos < promptText.length) {
        await moveCaretToEnd();
        await sleep(100, isCancelled);
        await insertText(promptText.slice(pos));
        await sleep(100, isCancelled);
      }
    } else {
      if (!isFrameMode && payload.images?.length > 0) {
        for (const img of payload.images) {
          if (img.name) {
            await mentionImageInline(img.name, selectors);
            await insertText(' ');
            await sleep(200, isCancelled);
          }
        }
      }
      if (payload.characters?.length > 0) {
        for (const charName of payload.characters) {
          if (charName) {
            await mentionCharacterInline(charName, selectors);
            await insertText(' ');
            await sleep(200, isCancelled);
          }
        }
      }
      await insertText(promptText);
    }

    logInfo(`Filled prompt: "${promptText.slice(0, 60)}${promptText.length > 60 ? '...' : ''}"`);
    await sleep(1000, isCancelled, true);

    const submitBtns = await waitForElement(selectors.submitButton, isCancelled);
    if (!submitBtns || submitBtns.length === 0) {
      logWarn('Could not find submit button');
      return false;
    }

    await sleep(1000 + 3000 * Math.random(), isCancelled);
    if (Math.random() < 0.2) {
      await clickElement(selectors.submitButton, 'Submit prompt button', isCancelled);
    } else {
      await sendKey('Enter', 'Enter', 13);
    }

    if (payload.outputPreviousPrompt?.tileIds?.length > 0) {
      const doneBtn = queryAll(selectors.downloadDoneButton);
      if (doneBtn.length > 0) {
        await clickElement(selectors.downloadDoneButton, 'Exit image editor', isCancelled);
      }
    }

    await sleep(2000, isCancelled);
    await waitUntilHidden(selectors.stopButton, isCancelled, 900_000);
    return true;
  } catch (err) {
    if (String(err).includes('Cancelled')) throw err;
    logError('Error filling prompt:', err);
    return false;
  }
}

function getTileMediaSrc(tileEl, selectors) {
  if (!tileEl) return null;
  const video = queryAll(selectors.outputDetail.video, tileEl)[0];
  if (video?.src) return video.src;
  const img = queryAll(selectors.outputDetail.image, tileEl)[0];
  if (img?.src) return img.src;
  return null;
}

function inspectTileState(tileEl, selectors) {
  const tileVideos = queryAll(selectors.outputDetail.video, tileEl);
  const tileImages = queryAll(selectors.outputDetail.image, tileEl);
  const hasResource = tileVideos.length > 0 || tileImages.length > 0;

  const percentDivs = Array.from(tileEl.querySelectorAll('div')).filter((d) =>
    /^\d+%$/.test((d.textContent || '').trim())
  );
  const queuedNodes = queryAll(selectors.tileOnQueue, tileEl);
  const hasPercentage = percentDivs.length > 0 || queuedNodes.length > 0;

  let percentValue = 0;
  if (percentDivs.length > 0) {
    const m = (percentDivs[0].textContent || '').trim().match(/^(\d+)%$/);
    if (m) percentValue = parseInt(m[1], 10);
  }

  return {
    tileVideos,
    tileImages,
    hasResource,
    hasPercentage,
    percentValue,
    isGenerating: hasPercentage || !hasResource,
  };
}

export function resolveTileSelector(tileId, selectors) {
  const items = queryAll(selectors.outputItems);
  const total = items.length;
  const template = selectors.tileByIdTemplate2 || selectors.tileByIdTemplate;
  const marker = '_flow_tile_';
  if (String(tileId).includes(marker)) {
    const splitAt = tileId.lastIndexOf(marker);
    const anchorSrc = tileId.slice(0, splitAt);
    const offset = Number(tileId.slice(splitAt + marker.length));
    let anchorIdx = -1;
    for (let i = 0; i < total; i++) {
      const src = getTileMediaSrc(items[i], selectors);
      if (src && src === anchorSrc) {
        anchorIdx = i;
        break;
      }
    }
    if (anchorIdx !== -1 && !Number.isNaN(offset)) {
      const resolvedIdx = anchorIdx - offset;
      if (resolvedIdx >= 0) {
        return template.replaceAll('"{tileId}"', String(resolvedIdx));
      }
    }
  }
  const numId = Number(tileId);
  const fallbackIdx = Number.isNaN(numId) ? 0 : Math.max(0, total - numId);
  return template.replaceAll('"{tileId}"', String(fallbackIdx));
}

async function waitForTileIds(payload, isCancelled, selectors) {
  const expectedCount = payload.outputCount;
  const maxAttempts = 60;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (isCancelled?.()) return { success: false, tileIds: [] };

    const tiles = queryAll(selectors.outputItems);
    const total = tiles.length;
    let firstPendingIdx = 0;
    while (firstPendingIdx < total && getTileMediaSrc(tiles[firstPendingIdx], selectors)) {
      firstPendingIdx++;
    }

    let generatingStreak = 0;
    for (let i = firstPendingIdx; i < total; i++) {
      const state = inspectTileState(tiles[i], selectors);
      const src = getTileMediaSrc(tiles[i], selectors);
      if (!state.isGenerating && src) break;
      generatingStreak++;
    }

    if (payload.mode.includes('agentAutomation') && generatingStreak < expectedCount) {
      await sleep(500, isCancelled);
      continue;
    }

    const batch = tiles.slice(firstPendingIdx, firstPendingIdx + expectedCount);
    if (batch.length > 0) {
      let anchorSrc = null;
      let anchorIdx = -1;
      if (total < 30) {
        for (let i = total - 1; i >= firstPendingIdx + batch.length; i--) {
          const src = getTileMediaSrc(tiles[i], selectors);
          if (src) {
            anchorSrc = src;
            anchorIdx = i;
            break;
          }
        }
      } else {
        for (let i = Math.max(firstPendingIdx + batch.length, 29); i < total; i++) {
          const src = getTileMediaSrc(tiles[i], selectors);
          if (src) {
            anchorSrc = src;
            anchorIdx = i;
            break;
          }
        }
        if (!anchorSrc) {
          for (let i = firstPendingIdx + batch.length; i < total; i++) {
            const src = getTileMediaSrc(tiles[i], selectors);
            if (src) {
              anchorSrc = src;
              anchorIdx = i;
              break;
            }
          }
        }
      }

      const tileIds = [];
      batch.forEach((_, idx) => {
        const absIdx = firstPendingIdx + idx;
        if (anchorSrc && anchorIdx !== -1) {
          tileIds.push(`${anchorSrc}_flow_tile_${anchorIdx - absIdx}`);
        } else {
          tileIds.push(String(total - absIdx));
        }
      });

      if (tileIds.length > 0) {
        return { success: true, tileIds };
      }
    }

    logInfo(`Waiting for output tiles (${attempt + 1}/${maxAttempts})...`);
    await sleep(500, isCancelled);
  }

  logWarn('Timed out waiting for new tile IDs');
  return { success: false, tileIds: [] };
}

/**
 * Executes a single prompt end-to-end (Project -> UI setup -> Config -> Upload -> Prompt -> Tile IDs).
 */
export async function executeSinglePrompt(payload, isCancelled, selectors) {
  const steps = [
    { name: 'Create Project', status: 'pending' },
    { name: 'Configure Generation', status: 'pending' },
    { name: 'Fill & Submit Prompt', status: 'pending' },
    { name: 'Locate Output Tiles', status: 'pending' },
  ];

  try {
    await attachDebugger();

    if (window.location.href.includes('/project/')) {
      steps[0].status = 'completed';
      steps[0].name = 'Create Project (Skipped)';
      await ensureMainProjectView(selectors, isCancelled);
    } else {
      logInfo('Creating new Google Flow project...');
      steps[0].status = 'running';
      const created = await createFlowProject(selectors, isCancelled);
      if (!created) {
        steps[0].status = 'error';
        return { success: false, steps, error: 'Failed to create project' };
      }
      steps[0].status = 'completed';
    }

    if (!payload.mode.includes('agentAutomation') && queryAll(selectors.disableAgentModeButton).length > 0) {
      await clickElement(selectors.disableAgentModeButton, 'Disable Agent Mode', isCancelled);
      await sleep(1000, isCancelled);
      if (queryAll(selectors.disableAgentModeButton).length > 0) {
        await clickElement(selectors.disableAgentModeButton, 'Disable Agent Mode', isCancelled);
      }
    } else if (payload.mode.includes('agentAutomation') && queryAll(selectors.enableAgentModeButton).length > 0) {
      await clickElement(selectors.enableAgentModeButton, 'Enable Agent Mode', isCancelled);
      await sleep(1000, isCancelled);
      if (queryAll(selectors.enableAgentModeButton).length > 0) {
        await clickElement(selectors.enableAgentModeButton, 'Enable Agent Mode', isCancelled);
      }
    }

    if (hasConfigChanged([['uiMode', 'open']], true)) {
      await preconfigureUIMode(selectors, isCancelled);
    }

    if (payload.mode.includes('agentAutomation') && hasConfigChanged([['neverAskAgent', 'true']], true)) {
      steps[1].status = 'running';
      const ok = await configureAgentAutomation(payload, selectors, isCancelled);
      if (!ok) {
        steps[1].status = 'error';
        return { success: false, steps, error: 'Failed to configure agent automation' };
      }
      steps[1].status = 'completed';
    } else if (
      (payload.mode.includes('ToVideo') &&
        hasConfigChanged([
          ['mode', payload.mode],
          ['aspectRatio', payload.aspectRatio],
          ['model', payload.model],
          ['videoOption', payload.videoOption],
          ['outputCount', payload.outputCount],
          ['extractedFrame', payload.outputPreviousPrompt?.extractedFrame || 'no'],
        ])) ||
      payload.outputPreviousPrompt?.extractedFrame ||
      payload.mode === 'imageToVideo'
    ) {
      steps[1].status = 'running';
      const ok = await configureVideo(payload, selectors, isCancelled);
      if (!ok) {
        steps[1].status = 'error';
        return { success: false, steps, error: 'Failed to configure video' };
      }
      steps[1].status = 'completed';
    } else if (
      (payload.mode.includes('ToImage') &&
        hasConfigChanged([
          ['mode', payload.mode],
          ['aspectRatio', payload.aspectRatio],
          ['model', payload.model],
          ['outputCount', payload.outputCount],
        ])) ||
      payload.outputPreviousPrompt?.nextPromptEditImage
    ) {
      steps[1].status = 'running';
      const ok = await configureImage(payload, selectors, isCancelled);
      if (!ok) {
        steps[1].status = 'error';
        return { success: false, steps, error: 'Failed to configure image' };
      }
      steps[1].status = 'completed';
    } else {
      steps[1].status = 'completed';
    }

    if (payload.images && payload.images.length > 0) {
      for (let i = 0; i < payload.images.length; i++) {
        logInfo(`Uploading media ${i + 1}/${payload.images.length}: ${payload.images[i].name}`);
        const ok = await uploadSingleMedia(payload, i, selectors, isCancelled);
        if (!ok) logWarn(`Media ${i + 1} upload did not confirm, continuing...`);
      }
    }

    if (payload.images?.length > 0 && payload.mode === 'imageToVideo') {
      await clickElement(selectors.configButton, 'Configuration button', isCancelled);
      await clickElement(selectors.imageToVideoModeOption, 'Frame to Video mode option', isCancelled);
      await clickElement(selectors.configButtonActived, 'Close configuration button', isCancelled);
    }

    steps[2].status = 'running';
    const filled = await fillAndSubmitPrompt(payload, selectors, isCancelled);
    if (!filled) {
      steps[2].status = 'error';
      return { success: false, steps, error: 'Failed to fill prompt' };
    }
    steps[2].status = 'completed';

    await sleep(2000, isCancelled);
    steps[3].status = 'running';
    const located = await waitForTileIds(payload, isCancelled, selectors);
    if (!located.success) {
      steps[3].status = 'error';
      return { success: false, steps, error: 'Could not find tile IDs' };
    }
    steps[3].status = 'completed';
    return { success: true, steps, tileIds: located.tileIds };
  } catch (err) {
    if (String(err).includes('Cancelled')) {
      logInfo('Automation cancelled by user');
      return { success: false, steps, cancelled: true, error: 'Cancelled' };
    }
    logError('Automation failed:', err, `| [DIAG] ${collectDomDiagnostics('page')}`);
    return { success: false, steps, error: String(err) };
  }
}

async function fetchBlobFromPageOrBg(url) {
  if (!/^https?:/i.test(url)) {
    return (await fetch(url)).blob();
  }
  const res = await chrome.runtime.sendMessage({ type: MSG.FETCH_MEDIA_AS_DATA_URL, url });
  if (!res?.success || !res.dataUrl) {
    throw new Error(res?.error || 'Background media fetch failed');
  }
  const [header, b64] = res.dataUrl.split(',');
  const mime = header.match(/^data:([^;]+)/)?.[1] || 'application/octet-stream';
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function drawPreviewDataUrl(source, width, height) {
  const scale = Math.min(1, 480 / Math.max(width || 1, height || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8);
}

async function createImageCapture(blob) {
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext('2d')?.drawImage(bmp, 0, 0);
    return {
      preview: drawPreviewDataUrl(bmp, bmp.width, bmp.height),
      full: canvas.toDataURL('image/png'),
    };
  } finally {
    bmp.close();
  }
}

function createVideoThumbnail(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    let timer = null;
    const finish = (val) => {
      if (timer) clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(val);
    };
    timer = setTimeout(() => finish(undefined), 15_000);
    video.muted = true;
    video.preload = 'auto';
    video.addEventListener(
      'loadeddata',
      () => {
        video.currentTime = Math.min(1, (video.duration || 0) / 2);
      },
      { once: true }
    );
    video.addEventListener(
      'seeked',
      () => {
        try {
          finish(drawPreviewDataUrl(video, video.videoWidth, video.videoHeight));
        } catch {
          finish(undefined);
        }
      },
      { once: true }
    );
    video.addEventListener('error', () => finish(undefined), { once: true });
    video.src = url;
  });
}

async function emitWorkflowResults(payload, elements) {
  if (!payload.fromWorkflow || !payload.groupId) return;
  const kind = payload.mode.includes('ToVideo') ? 'video' : 'image';
  const items = [];

  for (const el of elements) {
    const src = el.currentSrc || el.src;
    if (!src) continue;
    const entry = { url: src };
    try {
      const blob = await fetchBlobFromPageOrBg(src);
      if (kind === 'image') {
        Object.assign(entry, await createImageCapture(blob));
      } else {
        entry.preview = await createVideoThumbnail(blob);
        if (blob.size <= 40 * 1024 * 1024) {
          entry.playable = await blobToDataUrl(blob);
        }
      }
    } catch {
      // Even if data capture fails, preserve URL preview
    }
    if (entry.preview || entry.playable || entry.url) {
      items.push(entry);
    }
  }

  chrome.runtime
    .sendMessage({
      type: MSG.WORKFLOW_GENERATION_RESULT,
      data: {
        groupId: payload.groupId,
        promptIndex: payload.promptIndex,
        kind,
        items,
      },
    })
    .catch(() => {});
}

async function waitForResourcesInTiles(tileIds, payload, isCancelled, selectors) {
  const isVideo = payload.mode.includes('ToVideo');
  const expectedCount = payload.outputCount;
  const maxAttempts = 90;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (isCancelled?.()) return { success: false, resourceElements: [], tileIdsError: [] };

    const resolvedTiles = tileIds
      .map((id) => queryAll(resolveTileSelector(id, selectors))[0])
      .filter(Boolean);

    if (resolvedTiles.length === 0) {
      logInfo(`Attempt ${attempt + 1}/${maxAttempts} - tiles not mounted in DOM yet`);
      await sleep(2000, isCancelled);
      continue;
    }

    let videoEls = [];
    let imageEls = [];
    let sumPercent = 0;
    const errorTileIds = [];

    for (let i = 0; i < tileIds.length; i++) {
      const id = tileIds[i];
      let tileSel = resolveTileSelector(id, selectors);
      let tileEl = queryAll(tileSel)[0];

      // Video tiles require careful hover+rehover so Google Flow hydrates progress and <video>
      if (tileEl && isVideo) {
        await hoverElement(tileSel, `Tile ${i + 1}`, isCancelled, 5000, 100, true);
      }

      let state = tileEl ? inspectTileState(tileEl, selectors) : { hasPercentage: false, hasResource: false };

      for (let retry = 0; retry < 3 && !state.hasPercentage && !state.hasResource; retry++) {
        if (retry > 0) await sleep(1000, isCancelled);
        tileSel = resolveTileSelector(id, selectors);
        tileEl = queryAll(tileSel)[0];
        if (!tileEl) continue;
        if (isVideo) {
          await hoverElement(tileSel, `Tile ${i + 1}`, isCancelled, 5000, 100, true);
        }
        state = inspectTileState(tileEl, selectors);
      }

      if (!state.hasPercentage && !state.hasResource) {
        logWarn(`Tile ${i + 1} has no progress and no media after retries`);
        errorTileIds.push(id);
      } else if (state.hasPercentage) {
        sumPercent += state.percentValue;
      } else if (state.hasResource) {
        videoEls = videoEls.concat(state.tileVideos);
        imageEls = imageEls.concat(state.tileImages);
        sumPercent += 100;
      }
    }

    const avgPercent = Math.round(sumPercent / resolvedTiles.length);
    const readyEls = (isVideo ? videoEls : imageEls).slice(0, expectedCount);
    const finishedCount = readyEls.length + errorTileIds.length;

    logInfo(
      `Prompt #${payload.promptIndex}: ${avgPercent}% (${readyEls.length}/${expectedCount} ready${
        errorTileIds.length > 0 ? `, ${errorTileIds.length} errored` : ''
      })`
    );

    if (finishedCount >= expectedCount) {
      chrome.runtime
        .sendMessage({
          type: MSG.VIDEO_GENERATION_PROGRESS,
          data: {
            groupId: payload.groupId,
            promptIndex: payload.promptIndex,
            percentage: 100,
            status: 'completed',
            prompt: payload.prompt,
          },
        })
        .catch(() => {});
      return { success: true, resourceElements: readyEls, tileIdsError: errorTileIds };
    }

    chrome.runtime
      .sendMessage({
        type: MSG.VIDEO_GENERATION_PROGRESS,
        data: {
          groupId: payload.groupId,
          promptIndex: payload.promptIndex,
          percentage: avgPercent,
          status: 'generating',
          prompt: payload.prompt,
        },
      })
      .catch(() => {});

    await sleep(2000, isCancelled);
  }

  logWarn('Generation did not complete within timeout');
  return { success: false, resourceElements: [], tileIdsError: [] };
}

export async function monitorAndDownloadTileIds(tileIds, payload, isCancelled, selectors) {
  try {
    const result = await waitForResourcesInTiles(tileIds, payload, isCancelled, selectors);
    if (!result.success) {
      if (isCancelled?.()) return { success: false, cancelled: true };
      logWarn(`Generation failed for prompt ${payload.promptIndex}`);
      return { success: false, error: 'Prompt generation failed' };
    }

    const errorIds = result.tileIdsError || [];
    const validTileIds = tileIds.filter((id) => !errorIds.includes(id));
    if (validTileIds.length === 0) {
      logWarn(`All tiles failed for prompt ${payload.promptIndex}`);
      return queryAll(selectors.tileOnGenerating).length > 0
        ? { success: false, error: 'All tiles failed while another tile is generating' }
        : { success: false, error: 'All tiles failed, reload recommended', shouldReload: true };
    }

    const buildChainOutput = async () => {
      if (payload.isConcat && payload.mode.includes('ToVideo')) {
        if (result.resourceElements.length > 0) {
          const extracted = await extractLastFrameFromVideo(result.resourceElements);
          if (extracted) return { extractedFrame: extracted };
        }
        return {};
      }
      if (payload.isConcat && payload.mode.includes('ToImage')) {
        return { nextPromptEditImage: true, tileIds: validTileIds };
      }
      return {};
    };

    if (!payload.mode.includes('ToText')) {
      await emitWorkflowResults(payload, result.resourceElements);
    }

    if (payload.autoDownloadResourceQuality === 'no-download') {
      logInfo(`Skipping download for prompt ${payload.promptIndex} (no-download)`);
      return { success: true, ...(await buildChainOutput()) };
    }

    const indexStr = String(payload.promptIndex).padStart(3, '0');
    const prefix = `${indexStr}_${sanitizeSlug(payload.prompt)}_`;
    const folderName = (payload.folderName || '').trim();

    chrome.runtime.sendMessage({
      type: MSG.SET_DOWNLOAD_CONFIG,
      folderName,
      prefix,
      autoChangeFileName: payload.autoChangeFileName !== false,
    });

    const quality = payload.autoDownloadResourceQuality;
    if (quality === '1080' || quality === '2k' || quality === '4k') {
      const qualitySel =
        quality === '2k'
          ? selectors.quality2KOption
          : quality === '4k'
          ? selectors.quality4KOption
          : selectors.quality1080Option;

      const maxRetries = payload.maxRetries ?? 3;
      for (let i = 0; i < validTileIds.length; i++) {
        const tileId = validTileIds[i];
        let downloaded = false;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
          try {
            logInfo(`Tile ${i + 1}/${validTileIds.length}: hover-menu download in ${quality} (attempt ${attempt}/${maxRetries})`);
            const tileSel = resolveTileSelector(tileId, selectors);

            // Step 1: Hover tile to reveal the 3-dot overlay button
            await hoverElement(tileSel, `Tile ${i + 1} hover`, isCancelled);

            // Step 2: Click 3-dot more options menu
            const moreSel = `${tileSel} ${selectors.moreOptionsButtonInHoverTile}`;
            const moreFound = await waitForElement(moreSel, isCancelled);
            if (moreFound) {
              await clickElement(moreSel, `Tile ${i + 1} more options`, isCancelled);
            }

            // Step 3: Hover the "Download" menu item to open the resolution submenu
            let dlItem = await waitForElement(selectors.downloadButtonInHoverTile, isCancelled, 5000);
            let dlHoverSel = selectors.downloadButtonInHoverTile;
            if (!dlItem && selectors.downloadButtonInHoverTileFallback) {
              dlItem = await waitForElement(selectors.downloadButtonInHoverTileFallback, isCancelled, 2000);
              dlHoverSel = selectors.downloadButtonInHoverTileFallback;
            }
            if (dlItem) {
              await hoverElement(dlHoverSel, `Tile ${i + 1} download submenu`, isCancelled);
            }

            // Step 4: Verify quality option appeared; if not, re-hover download item once
            let optReady = await waitForElement(qualitySel, isCancelled, 2500);
            if (!optReady && dlItem) {
              await hoverElement(dlHoverSel, `Tile ${i + 1} download submenu (re-hover)`, isCancelled, 3000, 100, true);
              optReady = await waitForElement(qualitySel, isCancelled, 2500);
            }

            // Step 5: Click quality option
            await clickElement(qualitySel, `Tile ${i + 1} ${quality} option`, isCancelled);
            logInfo(`Initiated ${quality} download for tile ${i + 1}`);
            downloaded = true;
            await sleep(500, isCancelled);
            break;
          } catch (err) {
            if (String(err).includes('Cancelled')) throw err;
            logWarn(`Tile ${i + 1} download attempt ${attempt}/${maxRetries} failed:`, err);
            if (attempt < maxRetries) await sleep(1000, isCancelled);
          }
        }
        if (!downloaded) {
          logError(`Tile ${i + 1}: all ${maxRetries} download attempts failed`);
        }
      }
      return { success: true, ...(await buildChainOutput()) };
    }

    // Standard quality (720p video / 1K image) direct download
    const els = result.resourceElements;
    const isVideo = payload.mode.includes('ToVideo');
    const suffixes = 'abcdefghijklmnopqrstuvwxyz'.split('');

    for (let i = 0; i < els.length; i++) {
      const src = els[i].src;
      if (!src) continue;
      const letter = suffixes[i] || `_${i + 1}`;
      try {
        const autoRename = payload.autoChangeFileName !== false;
        const ext = isVideo ? 'mp4' : 'jpg';
        const filename = autoRename
          ? `${indexStr}_${sanitizeSlug(payload.prompt)}${els.length > 1 ? `_${letter}` : ''}.${ext}`
          : new URL(src).pathname.split('/').pop() || `${indexStr}_resource_${letter}`;
        const folder = autoRename ? folderName : '';
        const resolvedUrl = isVideo ? src : src.replace(/=s\d+[^/=]*$/, '=s0');

        let downloadUrl = resolvedUrl;
        if (!isVideo && autoRename) {
          const fetched = await chrome.runtime.sendMessage({
            type: MSG.FETCH_MEDIA_AS_DATA_URL,
            url: resolvedUrl,
          });
          if (fetched?.success && fetched.dataUrl) {
            downloadUrl = fetched.dataUrl.replace(/^data:[^;,]*/, 'data:image/jpeg');
          }
        }

        const dlRes = await chrome.runtime.sendMessage({
          type: MSG.DOWNLOAD_RESOURCE,
          url: downloadUrl,
          filename,
          folder,
          autoChangeFileName: autoRename,
        });
        if (!dlRes?.success) throw new Error(dlRes?.error || 'Download rejected');
        logInfo(`Downloaded ${folder ? `${folder}/` : ''}${filename}`);
        await sleep(500, isCancelled);
      } catch (err) {
        if (String(err).includes('Cancelled')) throw err;
        logError(`Error downloading resource ${payload.promptIndex}${letter}:`, err);
      }
    }

    return { success: true, ...(await buildChainOutput()) };
  } catch (err) {
    if (String(err).includes('Cancelled')) {
      return { success: false, cancelled: true, error: 'Cancelled' };
    }
    logError('Error in monitorAndDownloadTileIds:', err);
    return { success: false, error: String(err) };
  }
}
