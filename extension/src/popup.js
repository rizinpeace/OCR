import * as store from "./store.js";
import { scanPage } from "./web.js";

const status = document.querySelector("#status");
const tell = (type) => chrome.runtime.sendMessage({ type }).catch(() => {}); // No converter open.

async function openApp() {
  const [open] = await chrome.runtime.getContexts({ contextTypes: ["TAB"], documentUrls: [chrome.runtime.getURL("app.html")] });
  if (open) {
    await chrome.tabs.update(open.tabId, { active: true });
    await chrome.windows.update(open.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: "app.html" });
  }
  window.close();
}

async function attempt(action) {
  status.textContent = "Working…";
  try {
    await action();
  } catch {
    status.textContent = "Chrome doesn't let extensions use this page. Try it on a normal website.";
  }
}

const currentTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];

document.querySelector("#open").onclick = openApp;

document.querySelector("#grab").onclick = () => attempt(async () => {
  const tab = await currentTab();
  const frames = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: scanPage });
  const images = frames.flatMap((f) => (f.result ?? []).map((image) => ({ ...image, frameId: f.frameId })));
  if (!images.length) {
    status.textContent = "No images found on this page. Try “Capture what I see”.";
    return;
  }
  await store.put("misc", { tabId: tab.id, title: tab.title, url: tab.url, images }, "grab");
  await tell("grab");
  await openApp();
});

document.querySelector("#capture").onclick = () => attempt(async () => {
  const tab = await currentTab();
  const file = await (await fetch(await chrome.tabs.captureVisibleTab({ format: "png" }))).blob();
  const id = await store.put("web", { file, name: "", title: tab.title, screenshot: true });
  await store.put("web", { id, file, name: `Capture ${id} - ${(tab.title || "page").slice(0, 60)}.png`, screenshot: true });
  await tell("web");
  const count = (await store.all("web")).filter((w) => w.screenshot).length;
  status.textContent = `Captured. ${count} ${count === 1 ? "capture is" : "captures are"} waiting in the converter.`;
});
