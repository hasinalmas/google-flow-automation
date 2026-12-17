(function () {
  'use strict';

  (async () => {
    const mod = await import(chrome.runtime.getURL('src/content/index.js'));
    mod.onExecute?.();
  })().catch((err) => {
    console.error('[Flow V1] Content script bootstrap failed:', err);
  });
})();
