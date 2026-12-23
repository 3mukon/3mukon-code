import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { settingsOf, type AppSettings } from '../../settings/shared/settings';
import { channels, settingsSwitch } from '../shared/bridge';
import { createBridge } from './bridge';

// The preload script, which runs in the sandboxed page before it loads and gives it the bridge as
// window.bridge. webUtils finds a dropped file's path, which the page itself cannot see, and the
// window's command line holds the settings it opened with.
contextBridge.exposeInMainWorld(
  'bridge',
  createBridge(ipcRenderer, (file) => webUtils.getPathForFile(file), openingSettings()),
);

// Focus can move straight from one opaque frame to another without a second
// blur on the parent. Follow the active element only while a preview has focus.
let previous: HTMLIFrameElement | null = null;
let checking: number | undefined;
function focusedPreview() {
  const active = document.activeElement;
  const frame =
    active instanceof HTMLIFrameElement && active.hasAttribute('srcdoc') ? active : null;
  if (frame !== previous) {
    previous = frame;
    frame?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  }
  return frame;
}
function followPreview() {
  window.clearTimeout(checking);
  if (focusedPreview()) checking = window.setTimeout(followPreview, 100);
}
window.addEventListener('blur', followPreview);
window.addEventListener('focus', () => {
  window.clearTimeout(checking);
  previous = null;
});

// Dispatch on the frame element in the app document. The document inside it
// keeps its opaque origin and cannot send shortcuts or reach the bridge.
ipcRenderer.on(channels.previewShortcut, (_event, shortcut: KeyboardEventInit) => {
  const frame = focusedPreview();
  if (!frame) return;
  setTimeout(() => {
    if (document.activeElement !== frame) return;
    frame.dispatchEvent(
      new KeyboardEvent('keydown', { ...shortcut, bubbles: true, cancelable: true }),
    );
  }, 0);
});

// The settings the main process gave the window as it opened, or the defaults.
function openingSettings(): AppSettings {
  const given = process.argv.find((argument) => argument.startsWith(settingsSwitch));
  try {
    return settingsOf(
      given === undefined ? {} : JSON.parse(decodeURIComponent(given.slice(settingsSwitch.length))),
    );
  } catch {
    return settingsOf({});
  }
}
