/**
 * Runs in the page's main world on flow.google.com.
 * Intercepts programmatic file-input clicks while Flow V1 is uploading media
 * and feeds the File object via DataTransfer without opening an OS dialog.
 */
(() => {
  let pendingFileInput = null;
  const nativeClick = HTMLInputElement.prototype.click;

  HTMLInputElement.prototype.click = function (...args) {
    const active = document.documentElement.getAttribute('data-flow-v1-active') === 'true';
    if (this.type === 'file' && active) {
      pendingFileInput = this;
      return;
    }
    return nativeClick.apply(this, args);
  };

  document.addEventListener('FLOW_V1_UPLOAD_FILE', (event) => {
    const detail = event.detail;
    if (!detail || !pendingFileInput) return;

    try {
      const { base64, filename, mimeType } = detail;
      let rawBase64 = base64 || '';
      if (rawBase64.includes(',')) {
        rawBase64 = rawBase64.split(',')[1];
      }
      const binary = atob(rawBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: mimeType || 'application/octet-stream' });
      const file = new File([blob], filename || 'upload.jpg', { type: mimeType || 'application/octet-stream' });
      const dt = new DataTransfer();
      dt.items.add(file);

      pendingFileInput.files = dt.files;
      pendingFileInput.dispatchEvent(new Event('input', { bubbles: true }));
      pendingFileInput.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (err) {
      console.error('[Flow V1] File upload interception error:', err);
    } finally {
      pendingFileInput = null;
    }
  });
})();
