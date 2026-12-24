/**
 * Opens the visualizer for the tab (or installed app window) whose extension
 * icon was clicked. The click is what lets the visualizer capture that tab
 * without a sharing prompt; the capture itself happens in audio-engine.js.
 */

const PAGE = chrome.runtime.getURL("index.html");

async function openVisualizer(sourceTab) {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
  const open = contexts.find((c) => c.documentUrl?.startsWith(PAGE));
  const url = `${PAGE}?tab=${sourceTab.id}`;

  if (!open) {
    // A separate window keeps drawing beside the music; a background tab
    // would be paused by the browser.
    await chrome.windows.create({ url, type: "popup", width: 1200, height: 860 });
    return;
  }

  await chrome.windows.update(open.windowId, { focused: true });
  if (sourceTab.id === open.tabId) return; // clicked on the visualizer itself

  const captured = await chrome.tabCapture.getCapturedTabs();
  const alreadyShown =
    open.documentUrl === url &&
    captured.some((c) => c.tabId === sourceTab.id && c.status === "active");
  if (!alreadyShown) await chrome.tabs.update(open.tabId, { url });
}

// One at a time, so a double click can't open two windows.
let queue = Promise.resolve();
chrome.action.onClicked.addListener((tab) => {
  queue = queue.then(() => openVisualizer(tab)).catch(console.error);
});
