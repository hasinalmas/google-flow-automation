# Flow V1 — Personal Google Flow Automation

A clean, self-contained Manifest V3 Chrome extension built from scratch for personal Google Flow batch generation, video/image chaining, and visual node-based workflows.

## Features

- **6 Automation Modes** in the Side Panel:
  - **Text to Video**
  - **Frame to Video** (Start frame, or Start + End frames)
  - **Ingredients to Video** (Reference images or videos for Omni models)
  - **Text to Image**
  - **Image to Image**
  - **Agent Automation** (Create Images / Create Videos)
- **Visual Node Workflow Editor**:
  - Drag-and-drop `Prompt`, `Image`, `Generate Image`, and `Generate Video` nodes.
  - Wire generated images and video last frames into downstream nodes automatically.
  - Undo/Redo, Auto-Arrange, Fit View, Multi-workflow Library, JSON Import/Export, and Background Tab Keep-Alive (`getDisplayMedia`).
- **Careful CDP Hover & Input Engine**:
  - Serialized via an async cursor mutex so concurrent prompts/downloads never collide.
  - Uses smooth Bézier mouse movement (`chrome.debugger` `Input.dispatchMouseEvent`) with viewport auto-scrolling, coordinate clamping, and tile re-hovering for video hydration and 1080p / 2K / 4K hover-menu downloads.
- **Unlimited in V1 (Future-Ready Quota Interface)**:
  - Personal V1 has **no daily or prompt limits** (`ENTITLEMENT_CONFIG.enforced = false` in `src/core/entitlements.js`).
  - Usage tracking and a clean `checkRunEntitlement()` / `verifyLicense()` hook are already wired in case you add subscriptions or limits in a future version.
- **100% Local & Private**:
  - No remote config servers, no external telemetry, no third-party media uploads.
  - Built-in **Settings → Advanced: DOM Selectors Override** lets you update any Google Flow selector locally if Google Flow updates its UI.

## Installation (Chrome Unpacked Extension)

1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select `C:\Extintion`.
4. Open [https://flow.google.com/](https://flow.google.com/) and click the **Flow V1** extension icon to open the Side Panel.
