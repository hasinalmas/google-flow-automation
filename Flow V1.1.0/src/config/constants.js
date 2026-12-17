/**
 * Shared constants, models, speakers, modes, and default settings for Flow V1.
 */

export const APP_INFO = {
  id: 'flow-v1',
  name: 'Google Flow',
  extensionName: 'Flow V1.1.0',
  version: '1.1.0',
  flowUrl: 'https://flow.google.com/',
  tabPatterns: ['*://flow.google.com/*'],
  storagePrefix: 'flow_v1',
};

export const STORAGE_KEYS = {
  SETTINGS: `${APP_INFO.storagePrefix}_settings`,
  SELECTORS_OVERRIDE: `${APP_INFO.storagePrefix}_selectors_override`,
  QUEUE_RECOVERY: `${APP_INFO.storagePrefix}_queue_recovery`,
  SCANNED_CHARACTERS: `${APP_INFO.storagePrefix}_scanned_characters`,
  WORKFLOW_INDEX: `${APP_INFO.storagePrefix}_workflow_index`,
  WORKFLOW_PREFIX: `${APP_INFO.storagePrefix}_workflow:`,
  WORKFLOW_RESULTS: `${APP_INFO.storagePrefix}_workflow_results`,
  USAGE_METRICS: `${APP_INFO.storagePrefix}_usage_metrics`,
  ENTITLEMENT_STATE: `${APP_INFO.storagePrefix}_entitlement_state`,
  BG_SHARE_HOLDERS: `${APP_INFO.storagePrefix}_bg_share_holders`,
  BG_SHARE_STOP: `${APP_INFO.storagePrefix}_bg_share_stop`,
};

export const MODES = [
  { id: 'textToVideo', label: 'Text to Video', kind: 'video', icon: 'video' },
  { id: 'imageToVideo', label: 'Frame to Video', kind: 'video', icon: 'frame' },
  { id: 'componentsToVideo', label: 'Ingredients to Video', kind: 'video', icon: 'layers' },
  { id: 'textToImage', label: 'Text to Image', kind: 'image', icon: 'image' },
  { id: 'imageToImage', label: 'Image to Image', kind: 'image', icon: 'wand' },
  { id: 'agentAutomation', label: 'Agent Automation', kind: 'agent', icon: 'bot' },
];

export const AGENT_TYPES = [
  { id: 'agentAutomationToImage', label: 'Create Images' },
  { id: 'agentAutomationToVideo', label: 'Create Videos' },
];

export const VIDEO_MODELS = [
  'Veo 3.1 - Lite',
  'Veo 3.1 - Lite [Lower Priority]',
  'Omni 1.2 Flash',
];

export const IMAGE_MODELS = [
  '\u{1F34C} Nano Banana 3',
  '\u{1F34C} Nano Banana 2.1',
  '\u{1F34C} Nano Banana 2 Lite',
];

export const ASPECT_RATIOS = [
  { value: '16:9', label: '16:9 (YouTube)' },
  { value: '9:16', label: '9:16 (Shorts / Reels)' },
  { value: 'square', label: '1:1 (Square)' },
  { value: 'portrait', label: '3:4 (Portrait)' },
  { value: 'landscape', label: '4:3 (Landscape)' },
];

export const VIDEO_DURATIONS = Array.from({ length: 13 }, (_, i) => i + 3); // 3s .. 15s

export const VIDEO_PROMPT_OPTIONS = [
  ...VIDEO_DURATIONS.map((sec) => ({ value: `${sec}s`, label: `${sec}s`, count: sec, concat: false })),
  ...VIDEO_DURATIONS.map((sec) => ({ value: `${sec}s-concat`, label: `${sec}s concat`, count: sec, concat: true })),
];

export const IMAGE_PROMPT_OPTIONS = [
  { value: 'new-image', label: 'Create new', concat: false },
  { value: 'new-image-concat', label: 'Reuse (last image)', concat: true },
];

export const VIDEO_DOWNLOAD_QUALITIES = [
  { value: 'no-download', label: 'No Download' },
  { value: '720', label: '720p' },
  { value: '1080', label: '1080p' },
  { value: '4k', label: '4K' },
];

export const IMAGE_DOWNLOAD_QUALITIES = [
  { value: 'no-download', label: 'No Download' },
  { value: '1k', label: '1K' },
  { value: '2k', label: '2K' },
  { value: '4k', label: '4K' },
];

export const SPEAKERS = [
  { name: 'Achernar', gender: 'Female', description: 'Soft, high pitch' },
  { name: 'Achird', gender: 'Male', description: 'Friendly, mid pitch' },
  { name: 'Algenib', gender: 'Male', description: 'Gravelly, low pitch' },
  { name: 'Algieba', gender: 'Male', description: 'Easy-going, mid-low pitch' },
  { name: 'Alnilam', gender: 'Male', description: 'Firm, mid-low pitch' },
  { name: 'Aoede', gender: 'Female', description: 'Breezy, mid pitch' },
  { name: 'Autonoe', gender: 'Female', description: 'Bright, mid pitch' },
  { name: 'Callirrhoe', gender: 'Female', description: 'Easy-going, mid pitch' },
  { name: 'Charon', gender: 'Male', description: 'Informative, lower pitch' },
  { name: 'Despina', gender: 'Female', description: 'Smooth, mid pitch' },
  { name: 'Enceladus', gender: 'Male', description: 'Breathy, lower pitch' },
  { name: 'Erinome', gender: 'Female', description: 'Clear, mid pitch' },
  { name: 'Fenrir', gender: 'Male', description: 'Excitable, younger pitch' },
  { name: 'Gacrux', gender: 'Female', description: 'Mature, mid pitch' },
  { name: 'Iapetus', gender: 'Male', description: 'Clear, mid-low pitch' },
  { name: 'Kore', gender: 'Female', description: 'Firm, mid pitch' },
  { name: 'Laomedeia', gender: 'Female', description: 'Upbeat, mid-high pitch' },
  { name: 'Leda', gender: 'Female', description: 'Youthful, mid-high pitch' },
  { name: 'Orus', gender: 'Male', description: 'Firm, mid-low pitch' },
  { name: 'Puck', gender: 'Male', description: 'Upbeat, mid pitch' },
  { name: 'Pulcherrima', gender: 'Ungendered', description: 'Forward, mid-high pitch' },
  { name: 'Rasalgethi', gender: 'Male', description: 'Informative, mid pitch' },
  { name: 'Sadachbia', gender: 'Male', description: 'Lively, low pitch' },
  { name: 'Sadaltager', gender: 'Male', description: 'Knowledgeable, mid pitch' },
];

export const DEFAULT_SETTINGS = {
  schemaVersion: 1,
  defaultMode: 'textToVideo',
  defaultAgentMode: 'agentAutomationToImage',
  aspectRatio: '16:9',
  concurrentPrompts: 1,
  outputCount: 2,
  agentOutputCount: 2,
  promptDelaySecondsMin: 0,
  promptDelaySecondsMax: 20,
  model: 'Veo 3.1 - Lite',
  imageModel: '\u{1F34C} Nano Banana 3',
  defaultVideoOption: '8s',
  defaultImageOption: 'new-image',
  imageToVideoMaxImagesPerPrompt: 1,
  componentsToVideoMaxImagesPerPrompt: 3,
  imageToImageMaxImagesPerPrompt: 3,
  maxRetries: 2,
  autoDownloadVideoQuality: '720',
  autoDownloadImageQuality: '1k',
  autoAddCharacterImages: false,
  autoAddVoiceBySpeaker: false,
  defaultSpeaker: 'none',
  enableCharacterControl: false,
  defaultCharacters: [],
  autoChangeFileName: true,
  folderName: 'flow-v1',
  automationZoom: 0.5,
};

export const MSG = {
  // Debugger & Input (Content -> Background)
  CDP_ATTACH: 'FLOW_V1_CDP_ATTACH',
  CDP_DETACH: 'FLOW_V1_CDP_DETACH',
  CDP_HOVER: 'FLOW_V1_CDP_HOVER',
  CDP_CLICK: 'FLOW_V1_CDP_CLICK',
  CDP_INSERT_TEXT: 'FLOW_V1_CDP_INSERT_TEXT',
  CDP_KEY: 'FLOW_V1_CDP_KEY',
  // Tab, Media & Download (Content/UI -> Background)
  SET_ZOOM: 'FLOW_V1_SET_ZOOM',
  GET_ZOOM: 'FLOW_V1_GET_ZOOM',
  FETCH_MEDIA_AS_DATA_URL: 'FLOW_V1_FETCH_MEDIA_AS_DATA_URL',
  DOWNLOAD_RESOURCE: 'FLOW_V1_DOWNLOAD_RESOURCE',
  SET_DOWNLOAD_CONFIG: 'FLOW_V1_SET_DOWNLOAD_CONFIG',
  // Automation (UI -> Content)
  PREPARE_IMAGE: 'FLOW_V1_PREPARE_IMAGE',
  PREPARE_IMAGE_CHUNK: 'FLOW_V1_PREPARE_IMAGE_CHUNK',
  AUTO_FILL_FLOW: 'FLOW_V1_AUTO_FILL_FLOW',
  CANCEL_PROMPT_GROUP: 'FLOW_V1_CANCEL_PROMPT_GROUP',
  CANCEL_PROMPT_GROUPS: 'FLOW_V1_CANCEL_PROMPT_GROUPS',
  CHECK_FLOW_PAGE: 'FLOW_V1_CHECK_FLOW_PAGE',
  SCAN_CHARACTERS: 'FLOW_V1_SCAN_CHARACTERS',
  // Events (Content -> UI/Background)
  ACTION_LOG: 'FLOW_V1_ACTION_LOG',
  PROMPT_GROUP_STATUS: 'FLOW_V1_PROMPT_GROUP_STATUS',
  VIDEO_GENERATION_PROGRESS: 'FLOW_V1_GENERATION_PROGRESS',
  WORKFLOW_GENERATION_RESULT: 'FLOW_V1_WORKFLOW_GENERATION_RESULT',
  CONTENT_SCRIPT_RESET: 'FLOW_V1_CONTENT_SCRIPT_RESET',
  // Side panel <-> Workflow bridge
  WORKFLOW_IMPORT_READY: 'FLOW_V1_WORKFLOW_IMPORT_READY',
  WORKFLOW_IMPORT_REQUEST: 'FLOW_V1_WORKFLOW_IMPORT_REQUEST',
};

export function isFlowUrl(url) {
  const target = url || (typeof window !== 'undefined' ? window.location.href : '');
  return Boolean(target && target.includes('flow.google.com'));
}

export function isConcatOption(opt) {
  return typeof opt === 'string' && opt.endsWith('-concat');
}

export function stripConcatOption(opt) {
  return isConcatOption(opt) ? opt.slice(0, -7) : opt;
}
