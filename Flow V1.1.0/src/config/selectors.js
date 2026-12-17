import { STORAGE_KEYS } from './constants.js';

/**
 * Local-first selector definitions for Google Flow.
 * Users can override any selector in Settings -> Advanced Selectors without waiting for remote updates.
 */
export const DEFAULT_SELECTORS = {
  charactersTabButton:
    "mat-list-item:has(mat-icon:contains('accessibility_new')), button:has(mat-icon:contains('accessibility_new'))",
  charactersNameSelector: 'flow-character-tile:has(img) span.character-tile-name',
  createProjectButton:
    'button:has(mat-icon:contains("add_2")):first(), button:has(mat-icon:contains("add")):first()',
  backProjectButton: 'button:has(mat-icon:contains("arrow_back"))',
  selectAllItemMode:
    'flow-project-nav-list mat-list-item:has(mat-icon:contains("dashboard")), flow-project-nav-list button:has(mat-icon:contains("dashboard"))',
  configureUIModeButton: 'button:has(mat-icon:contains("settings_2"))',
  selectGridModeOption: 'flow-tile-view-settings flow-toggles:eq(0) button:eq(0)',
  selectSizeGridModeOption: 'flow-tile-view-settings flow-toggles:eq(1) button:eq(0)',
  selectShowTextModeOption:
    'flow-tile-view-settings div.toggle-container:eq(2) mat-slide-toggle:has(button[aria-checked="false"])',
  selectClearPromptModeOption:
    'flow-tile-view-settings div.toggle-container:eq(3) mat-slide-toggle:has(button[aria-checked="false"])',
  closeConfigureUIModeButton: 'button:has(mat-icon:contains("settings_2"))',
  configButton:
    'div.submit-controls button:has(mat-icon:contains("crop")), div.submit-controls button:has(mat-icon:contains("tune"))',
  configButtonActived:
    'div.submit-controls button:has(mat-icon:contains("crop")), div.submit-controls button:has(mat-icon:contains("tune"))',
  disableAgentModeButton:
    'flow-agent-mode-switch button[aria-pressed="true"], button:has(mat-icon:contains("right_panel_close"))',
  enableAgentModeButton:
    'flow-agent-mode-switch button:not([aria-pressed="true"]), button:has(mat-icon:contains("right_panel_open"))',
  neverAskAgentSettingButton: 'flow-settings-view mat-radio-button:eq(1)',
  saveAgentSettings: 'flow-settings-view button:last()',
  modelSelectButton:
    'flow-prompt-box-settings button:has(mat-icon:contains("arrow_drop_down")):contains("Banana"), flow-prompt-box-settings button:has(mat-icon:contains("arrow_drop_down")):contains("Veo"), flow-prompt-box-settings button:has(mat-icon:contains("arrow_drop_down")):contains("Imagen"), flow-prompt-box-settings button:has(mat-icon:contains("arrow_drop_down")):contains("Omni"), flow-prompt-box-settings button:has(mat-icon:contains("arrow_drop_down")):last()',
  selectVideoMode: 'flow-prompt-box-settings button:has(mat-icon:contains("videocam"))',
  selectImageMode: 'flow-prompt-box-settings button:has(mat-icon:contains("image"))',
  textToVideoModeOption: 'flow-prompt-box-settings button:has(mat-icon:contains("chrome_extension"))',
  imageToVideoModeOption: 'flow-prompt-box-settings button:has(mat-icon:contains("crop_free"))',
  componentToVideoModeOption:
    'flow-prompt-box-settings button:has(mat-icon:contains("chrome_extension"))',
  aspectRatioButton:
    'flow-prompt-box-settings button:has(mat-icon:contains("crop_")):has(mat-icon:contains("arrow_drop_down")), flow-prompt-box-settings flow-select:has(mat-icon:contains("crop_")) button, flow-prompt-box-settings button:has(mat-icon:contains("crop"))',
  aspectRatioTemplate:
    'flow-prompt-box-settings flow-toggles:has(span:contains("crop_")) button:has(mat-icon:contains("{aspectRatio}")), flow-prompt-box-settings flow-toggles button:contains("{aspectRatio}"), flow-prompt-box-settings mat-button-toggle:contains("{aspectRatio}"), div[popover] button:contains("{aspectRatio}"), div[popover] [role="option"]:contains("{aspectRatio}"), div[popover] [role="menuitem"]:contains("{aspectRatio}"), div[popover] mat-option:contains("{aspectRatio}"), flow-menu-item button:contains("{aspectRatio}"), flow-menu-item:contains("{aspectRatio}"), [role="menuitem"]:contains("{aspectRatio}"), [role="option"]:contains("{aspectRatio}"), div[role="menu"] button:contains("{aspectRatio}"), mat-option:contains("{aspectRatio}")',
  outputCountTemplate:
    'flow-prompt-box-settings flow-toggles:has(button:contains("x4")) button:contains("{outputCount}")',
  modelTemplate:
    'flow-menu-item button:has(span:contains("{model}")):last(), flow-menu-item button:contains("{model}"):last(), flow-menu-item:contains("{model}"):last(), div[popover] button:contains("{model}"):last(), div[popover] [role="option"]:contains("{model}"):last(), div[popover] [role="menuitem"]:contains("{model}"):last(), div[popover] mat-option:contains("{model}"):last(), [role="menuitem"]:contains("{model}"):last(), [role="option"]:contains("{model}"):last(), div[role="menu"] button:contains("{model}"):last(), mat-option:contains("{model}"):last()',
  videoLengthTemplate:
    'flow-prompt-box-settings flow-toggles:contains("8") mat-button-toggle:contains("{videoLength}")',
  videoLengthTrack: 'mat-slider.duration-slider .mdc-slider__track',
  addImageButton:
    'flow-base-prompt-box button:has(mat-icon:contains("add")), flow-ingredient-bar button.empty-chip:eq(0)',
  promptTextarea: 'div[role="textbox"], flow-rich-text-editor',
  submitButton:
    'div.submit-controls button:has(mat-icon:contains("arrow_forward")), flow-generate-icon-button button:has(mat-icon:contains("arrow_forward"))',
  stopButton: 'button:has(i:contains("stop_circle_should_not_have"))',
  uploadMediaButton: 'button:has(mat-icon:contains("upload")):last()',
  selectUploadImageType:
    'flow-add-menu-popover-content mat-list-item mat-icon:contains("drive_folder_upload"), flow-add-menu-popover-content button mat-icon:contains("drive_folder_upload")',
  selectUploadVideoType:
    'flow-add-menu-popover-content mat-list-item mat-icon:contains("drive_folder_upload"), flow-add-menu-popover-content button mat-icon:contains("drive_folder_upload")',
  agreeTermUploadedVideoButton: 'div.agree-actions-group button:eq(-1)',
  selectUploadCharacterType:
    'flow-add-menu-popover-content mat-list-item mat-icon:contains("accessibility_new"), flow-add-menu-popover-content button mat-icon:contains("accessibility_new")',
  selectSpeakerType:
    'flow-add-menu-popover-content mat-list-item mat-icon:contains("voice_selection"), flow-add-menu-popover-content button mat-icon:contains("voice_selection")',
  sortOptionsButton: 'flow-add-menu-popover-content header mat-select:last()',
  sortLatestOption: 'div[popover="manual"] mat-option:eq(0)',
  virtuosoItemList:
    'flow-add-menu-popover-content flow-add-menu-asset-list div.cdk-virtual-scroll-content-wrapper > div',
  firstFoundedItemSelector:
    'flow-add-menu-popover-content flow-add-menu-asset-list div.cdk-virtual-scroll-content-wrapper > *:has(img):first(), flow-add-menu-popover-content flow-add-menu-asset-list div.cdk-virtual-scroll-content-wrapper > div:first(), flow-add-menu-popover-content div.cdk-virtual-scroll-content-wrapper > *:contains("{shortFilename}"):first(), flow-add-menu-popover-content [role="option"]:contains("{shortFilename}"):first(), flow-add-menu-popover-content [role="listitem"]:contains("{shortFilename}"):first(), flow-add-menu-popover-content [role="button"]:contains("{shortFilename}"):first(), flow-add-menu-popover-content [role="option"]:has(img):first(), flow-add-menu-popover-content [role="listitem"]:has(img):first(), flow-add-menu-popover-content mat-list-item:contains("{shortFilename}"):first(), flow-add-menu-popover-content button:has(img):contains("{shortFilename}"):first(), flow-add-menu-popover-content div.cdk-virtual-scroll-content-wrapper > div:contains("{filename}"):first()',
  addToPromptButton:
    'flow-add-menu-popover-content button:contains("Add to prompt"), flow-add-menu-popover-content [role="button"]:contains("Add to prompt"), button:contains("Add to prompt"), [role="button"]:contains("Add to prompt")',
  searchUploadedImage: 'flow-add-menu-popover-content input.search-input',
  outputItems: 'cdk-virtual-scroll-viewport div.virtual-item-container flow-grid-tile-container',
  tileOnQueue: 'flow-pending-tile',
  tileOnGenerating: 'flow-pending-tile div:contains("%")',
  tileByIdTemplate:
    'cdk-virtual-scroll-viewport div.virtual-item-container flow-grid-tile-container:eq("{tileId}")',
  tileByIdTemplate2:
    'cdk-virtual-scroll-viewport div.virtual-item-container flow-grid-tile-container:eq("{tileId}")',
  moreOptionsButtonInHoverTile: 'button:has(mat-icon:contains("more_vert"))',
  downloadButtonInHoverTile: 'flow-menu-item:has(mat-icon:contains("download")) polygon',
  downloadButtonInHoverTileFallback: 'flow-menu-item:has(mat-icon:contains("download"))',
  quality1080Option: 'button:has(span:contains("1080p"))',
  quality2KOption: 'button:has(span:contains("2K"))',
  quality4KOption: 'button:has(span:contains("4K"))',
  downloadDoneButton: 'div.editor-buttons-group button:last()',
  outputDetail: {
    image: 'img',
    video: 'video',
  },
};

export async function getSelectors() {
  try {
    const res = await chrome.storage.local.get(STORAGE_KEYS.SELECTORS_OVERRIDE);
    const overrides = res?.[STORAGE_KEYS.SELECTORS_OVERRIDE];
    if (overrides && typeof overrides === 'object') {
      return {
        ...DEFAULT_SELECTORS,
        ...overrides,
        outputDetail: {
          ...DEFAULT_SELECTORS.outputDetail,
          ...(overrides.outputDetail || {}),
        },
      };
    }
  } catch {
    // Fall back to defaults
  }
  return structuredClone(DEFAULT_SELECTORS);
}

export async function saveSelectorOverrides(overrides) {
  await chrome.storage.local.set({ [STORAGE_KEYS.SELECTORS_OVERRIDE]: overrides });
}

export async function resetSelectorOverrides() {
  await chrome.storage.local.remove(STORAGE_KEYS.SELECTORS_OVERRIDE);
}
