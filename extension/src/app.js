import * as gemini from "./gemini.js";
import * as store from "./store.js";
import { convertAll } from "./convert.js";
import { assemble } from "./document.js";
import { exportDocx } from "./export-docx.js";
import { cutOf, detectSplit, frameCount, load } from "./images.js";
import { isImageName, missingNumbers, sortByName } from "./ordering.js";
import { renderBlock } from "./render.js";
import { fetchDirectly, fetchImage, nameFor, siteOf } from "./web.js";

const $ = (id) => document.getElementById(id);
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

let items = [];
let current = null;
let title = "Converted pages";
let running = null; // AbortController while converting.
let tab = "image";
let settings = { engine: "gemini", model: gemini.DEFAULT_MODEL, key: "", language: "eng", paper: "A4", breaks: false };

// ---- Settings ----

async function loadSettings() {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  settings = { ...settings, ...(await chrome.storage.local.get("settings")).settings };
  for (const id of ["engine", "language", "paper"]) $(id).value = settings[id];
  $("breaks").checked = settings.breaks;
  showModels(gemini.MODELS);
  showSettings();
}

function showModels(names) {
  $("model").replaceChildren(...new Set([settings.model, ...names]).values().map((n) => new Option(n, n)));
  $("model").value = settings.model;
}

function showSettings() {
  for (const el of document.querySelectorAll("header .gemini")) el.hidden = settings.engine !== "gemini";
  for (const el of document.querySelectorAll("header .offline")) el.hidden = settings.engine !== "offline";
  $("key").textContent = settings.key ? "Change API key…" : "Add API key…";
}

function change(values) {
  Object.assign(settings, values);
  showSettings();
  return chrome.storage.local.set({ settings });
}

for (const id of ["engine", "model", "language", "paper"]) $(id).onchange = () => change({ [id]: $(id).value });
$("breaks").onchange = () => change({ breaks: $("breaks").checked });

$("key").onclick = () => {
  $("key-input").value = settings.key;
  $("key-status").textContent = "";
  $("key-dialog").showModal();
};
$("key-cancel").onclick = () => $("key-dialog").close();
$("key-dialog").querySelector("form").onsubmit = async (e) => {
  e.preventDefault();
  const key = $("key-input").value.trim();
  if (key) {
    $("key-status").textContent = "Checking the key…";
    $("key-save").disabled = true;
    try {
      showModels(await gemini.listModels(key));
    } catch (error) {
      $("key-status").textContent = error.message;
      return;
    } finally {
      $("key-save").disabled = false;
    }
  }
  await change({ key });
  $("key-dialog").close();
};

// ---- Adding images ----

function newItem(file, name, extra) {
  return { file, name, frame: 0, layout: "auto", split: null, rotation: 0, include: true, detected: null, analysed: false,
    pages: null, state: "", ...extra };
}

async function addFiles(files, name) {
  const known = new Set(items.map((i) => i.fingerprint));
  const added = [];
  for (const file of sortByName(files.filter((f) => isImageName(f.name)), (f) => f.name)) {
    const fingerprint = `${name}|${file.name}|${file.size}|${file.lastModified}`;
    if (known.has(fingerprint)) continue;
    const frames = await frameCount(file);
    for (let frame = 0; frame < frames; frame++)
      added.push(newItem(file, file.name + (frames > 1 ? ` [${frame + 1}]` : ""), { frame, fingerprint, fromFile: true }));
  }
  if (!added.length) {
    notice(files.some((f) => isImageName(f.name)) ? "Those images are already in the list." : "There are no images there.");
    return;
  }
  if (!items.length && name) title = name;
  const gaps = missingNumbers([...new Set(added.map((i) => i.file.name))]);
  notice(gaps.length ? `No image found for number ${gaps.slice(0, 12).join(", ")}${gaps.length > 12 ? ` (and ${gaps.length - 12} more)` : ""}.` : "");
  append(added);
}

function append(added) {
  items.push(...added);
  for (const item of added) $("list").append(row(item));
  if (!current) select(added[0]);
  refresh();
  prepare();
}

$("folder").onclick = async () => {
  let folder;
  try {
    folder = await showDirectoryPicker();
  } catch (e) {
    if (e.name !== "AbortError") notice(`This folder could not be opened. ${e.message}`);
    return;
  }
  const files = [];
  for await (const entry of folder.values())
    if (entry.kind === "file" && isImageName(entry.name)) files.push(await entry.getFile());
  await addFiles(files, folder.name);
};
$("files").onclick = () => $("file-input").click();
$("file-input").onchange = async (e) => {
  await addFiles([...e.target.files], "");
  e.target.value = "";
};
addEventListener("dragover", (e) => { e.preventDefault(); $("view").classList.add("drop"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("view").classList.remove("drop"); });
addEventListener("drop", async (e) => {
  e.preventDefault();
  $("view").classList.remove("drop");
  if (running) return;
  const loose = [...e.dataTransfer.files];
  const handles = await Promise.all([...e.dataTransfer.items].filter((i) => i.kind === "file").map((i) => i.getAsFileSystemHandle()));
  for (const folder of handles.filter((h) => h?.kind === "directory")) {
    const files = [];
    for await (const entry of folder.values())
      if (entry.kind === "file" && isImageName(entry.name)) files.push(await entry.getFile());
    await addFiles(files, folder.name);
  }
  const images = loose.filter((f) => isImageName(f.name));
  if (images.length) await addFiles(images, "");
});

// ---- Images from websites. They are kept until removed, since getting them again is slow. ----

let syncing = Promise.resolve();
const syncWeb = () => (syncing = syncing.then(async () => {
  const known = new Set(items.map((i) => i.webId));
  const added = (await store.all("web")).filter((w) => w.name && !known.has(w.id))
    .map((w) => newItem(w.file, w.name, { webId: w.id, screenshot: w.screenshot }));
  if (added.length) append(added);
}));

let grab = null;

async function openGrab() {
  if (running) return notice("Images from the website will be offered when this conversion ends.");
  grab = await store.get("misc", "grab");
  if (!grab) return;
  await store.remove("misc", "grab");
  $("grab-page").textContent = `${grab.title || ""} ${grab.url || ""}`;
  $("grab-status").textContent = "";
  $("grab-small").checked = false;
  $("grab-allow").hidden = true;
  $("grab-add").hidden = false;
  $("grab-list").replaceChildren(...grab.images.map((image) => {
    const label = document.createElement("label");
    const box = Object.assign(document.createElement("input"), { type: "checkbox" });
    const picture = Object.assign(new Image(), { src: image.thumb, alt: "", loading: "lazy", referrerPolicy: "no-referrer" });
    const text = document.createElement("span");
    const describe = (w, h) => {
      image.small = w > 0 && (w < 300 || h < 300) && image.thumb === image.url;
      text.textContent = image.thumb !== image.url ? "Full-size version" : w ? `${w} × ${h}` : "";
      box.checked = !image.small;
      label.hidden = image.small && !$("grab-small").checked;
      grabCount();
    };
    picture.onload = () => { if (!image.width) describe(picture.naturalWidth, picture.naturalHeight); };
    label.append(picture, box, text);
    image.box = box;
    image.label = label;
    describe(image.width, image.height);
    box.onchange = grabCount;
    return label;
  }));
  grabCount();
  if (!$("grab-dialog").open) $("grab-dialog").showModal();
}

function grabCount() {
  const n = grab.images.filter((i) => i.box?.checked).length;
  $("grab-add").textContent = `Add ${count(n, "image")}`;
  $("grab-add").disabled = !n;
}
const tick = (value) => { for (const i of grab.images) if (!i.label.hidden) i.box.checked = value; grabCount(); };
$("grab-all").onclick = () => tick(true);
$("grab-none").onclick = () => tick(false);
$("grab-small").onchange = () => {
  for (const i of grab.images) {
    i.label.hidden = i.small && !$("grab-small").checked;
    if (i.label.hidden) i.box.checked = false;
  }
  grabCount();
};
$("grab-cancel").onclick = () => $("grab-dialog").close();
$("grab-dialog").onclose = async () => {
  // Images go in together so that they keep the order of the page, even when some needed permission.
  const got = grab?.images.filter((i) => i.blob) ?? [];
  if (grab && !items.length && got.length && grab.title) title = grab.title;
  grab = null;
  let number = (await store.all("web")).reduce((n, w) => Math.max(n, w.number ?? 0), 0);
  for (const { url, blob } of got) {
    number++;
    await store.put("web", { file: blob, name: nameFor(url, blob, number), number });
  }
  await syncWeb();
};

async function getImages(wanted, fetcher) {
  for (const id of ["grab-add", "grab-allow"]) $(id).disabled = true;
  const queue = [...wanted];
  let done = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length && grab) {
      const image = queue.shift();
      image.blob = await fetcher(image);
      $("grab-status").textContent = `Getting images: ${++done} of ${wanted.length}`;
    }
  }));
  for (const id of ["grab-add", "grab-allow"]) $(id).disabled = false;
}

$("grab-add").onclick = async () => {
  const chosen = grab.images.filter((i) => i.box.checked);
  const { tabId } = grab;
  await getImages(chosen, (image) => fetchImage(image, tabId));
  if (!grab) return;
  const missing = chosen.filter((i) => !i.blob);
  if (!missing.length) return $("grab-dialog").close();
  const sites = [...new Set(missing.filter((i) => /^https?:/.test(i.url)).map((i) => siteOf(i.url)))];
  $("grab-status").textContent = `${chosen.length - missing.length} of ${count(chosen.length, "image")} ready. `;
  if (!sites.length) {
    $("grab-status").textContent += "The rest can't be copied from this website. Use “Capture what I see” for them.";
    $("grab-add").hidden = true;
    return;
  }
  $("grab-status").textContent += `The rest are stored on ${sites.map((s) => new URL(s.replace("*", "")).hostname).join(", ")}, so Chrome will ask you to allow access. The access is given back once the images are copied.`;
  $("grab-add").hidden = true;
  $("grab-allow").hidden = false;
  $("grab-allow").onclick = async () => {
    if (!(await chrome.permissions.request({ origins: sites }))) {
      $("grab-status").textContent = "Access was not allowed. Close this window to add the images that are ready.";
      return;
    }
    try {
      await getImages(missing, fetchDirectly);
    } finally {
      await chrome.permissions.remove({ origins: sites }).catch(() => {});
    }
    if (!grab) return;
    const left = missing.filter((i) => !i.blob).length;
    if (!left) return $("grab-dialog").close();
    $("grab-allow").hidden = true;
    $("grab-status").textContent = `${count(left, "image")} could not be copied. Use “Capture what I see” for ${left === 1 ? "it" : "them"}. Close this window to add the others.`;
  };
};

chrome.runtime.onMessage.addListener(({ type }) => {
  if (type === "grab") openGrab();
  if (type === "web") syncWeb();
});

// ---- The list ----

function row(item) {
  const li = document.createElement("li");
  const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: true, title: "Include in the document" });
  box.setAttribute("aria-label", `Include ${item.name}`);
  box.onchange = () => { item.include = box.checked; refresh(); };
  const button = document.createElement("button");
  const thumb = Object.assign(document.createElement("canvas"), { width: 112, height: 112 });
  const words = Object.assign(document.createElement("span"), { className: "words" });
  const name = Object.assign(document.createElement("span"), { className: "name", textContent: item.name, title: item.name });
  const state = Object.assign(document.createElement("span"), { className: "state" });
  words.append(name, state);
  button.append(thumb, words);
  button.onclick = () => select(item);
  li.append(box, button);
  Object.assign(item, { li, box, thumb, stateLabel: state });
  return li;
}

function describe(item) {
  if (item.state) return [item.state, ""];
  if (!item.pages) return [cutOf(item) === null ? "One page" : "Two pages", ""];
  if (item.pages.some((p) => p.error)) return ["Could not be read", "bad"];
  if (item.pages.some((p) => p.note)) return ["Done, check the text", "warn"];
  if (item.pages.every((p) => !p.blocks.length)) return ["Done, no text found", "warn"];
  return ["Done", "good"];
}

function refresh() {
  for (const item of items) {
    const [text, kind] = describe(item);
    item.stateLabel.textContent = text;
    item.stateLabel.className = `state ${kind}`;
    item.li.classList.toggle("chosen", item === current);
  }
  const busy = Boolean(running), index = items.indexOf(current);
  $("empty").hidden = items.length > 0;
  $("detail").hidden = !current;
  $("summary").textContent = items.length ? count(items.length, "image") : "";
  for (const id of ["folder", "files", "engine", "model", "key", "language"]) $(id).disabled = busy;
  for (const id of ["layout", "rotate", "same", "again", "remove"]) $(id).disabled = busy || !current;
  for (const id of ["sort", "clear"]) $(id).disabled = busy || !items.length;
  $("up").disabled = busy || index < 1;
  $("down").disabled = busy || index < 0 || index === items.length - 1;
  $("convert").disabled = !items.some((i) => i.include);
  $("convert").hidden = busy;
  $("stop").hidden = $("progress").hidden = !busy;
  for (const id of ["word", "pdf"]) $(id).disabled = busy || !items.some((i) => i.include && i.pages);
  if (current) {
    $("layout").value = current.layout;
    $("again").hidden = !current.pages;
  }
}

function select(item) {
  current = item;
  item?.li.scrollIntoView({ block: "nearest" });
  refresh();
  showDetail();
}

function reorder(list) {
  items = list;
  $("list").append(...items.map((i) => i.li));
  current?.li.scrollIntoView({ block: "nearest" });
  refresh();
}

function move(by) {
  const list = [...items], i = list.indexOf(current);
  list.splice(i + by, 0, ...list.splice(i, 1));
  reorder(list);
}
$("up").onclick = () => move(-1);
$("down").onclick = () => move(1);
$("sort").onclick = () => reorder(sortByName(items, (i) => i.file.name ?? i.name));
$("remove").onclick = async () => {
  const i = items.indexOf(current), [gone] = items.splice(i, 1);
  gone.li.remove();
  if (gone.webId) await store.remove("web", gone.webId);
  select(items[i] ?? items[i - 1] ?? null);
};
$("clear").onclick = async () => {
  await store.clear("web"); // First, so that an empty list means they are really gone.
  items = [];
  title = "Converted pages";
  $("list").replaceChildren();
  notice("");
  $("status").textContent = "";
  select(null);
};

/** Draw thumbnails and look for book spreads in the background. */
let preparing = false;
async function prepare() {
  if (preparing) return;
  preparing = true;
  let item;
  while ((item = items.find((i) => !i.prepared))) {
    item.prepared = true;
    try {
      await measure(item);
    } catch { /* Reported when it is converted. */ }
    refresh();
    if (item === current && tab === "image") showDetail();
  }
  preparing = false;
}

async function measure(item) {
  const canvas = await load(item, 1600);
  if (!item.analysed) {
    item.detected = detectSplit(canvas);
    item.analysed = true;
  }
  const c = item.thumb.getContext("2d"), scale = 112 / Math.max(canvas.width, canvas.height);
  c.clearRect(0, 0, 112, 112);
  c.drawImage(canvas, (112 - canvas.width * scale) / 2, (112 - canvas.height * scale) / 2, canvas.width * scale, canvas.height * scale);
}

// ---- The selected image ----

let showing = 0;
async function showDetail() {
  $("tab-image").setAttribute("aria-selected", tab === "image");
  $("tab-text").setAttribute("aria-selected", tab === "text");
  $("image-panel").hidden = tab !== "image";
  $("text-panel").hidden = tab !== "text";
  const item = current, job = ++showing;
  if (!item) return;
  if (tab === "text") return showText(item);
  try {
    const canvas = await load(item, 1600);
    if (job !== showing) return;
    const preview = $("preview"), c = preview.getContext("2d");
    preview.width = canvas.width;
    preview.height = canvas.height;
    c.drawImage(canvas, 0, 0);
    const cut = cutOf(item);
    if (cut !== null) {
      const x = canvas.width * cut, size = canvas.width / 400;
      c.strokeStyle = "#d6336c";
      c.lineWidth = Math.max(2, size);
      c.setLineDash([size * 6, size * 4]);
      c.beginPath();
      c.moveTo(x, 0);
      c.lineTo(x, canvas.height);
      c.stroke();
    }
    preview.hidden = false;
    $("hint").textContent = cut === null ? "Read as one page." : "The left page is read first, then the right. Click the image to move the cut line.";
  } catch (e) {
    if (job !== showing) return;
    $("preview").hidden = true;
    $("hint").textContent = `This image could not be opened: ${e.message}`;
  }
}

function showText(item) {
  const say = (text, className) => Object.assign(document.createElement("p"), { textContent: text, className });
  if (!item.pages) return $("text-panel").replaceChildren(say("This image has not been converted yet.", "source"));
  $("text-panel").replaceChildren(...item.pages.map((page) => {
    const el = Object.assign(document.createElement("div"), { className: "page" });
    el.append(say(page.source, "source"));
    if (page.note || page.error) el.append(say(page.error || page.note, "note"));
    el.append(...page.blocks.map(renderBlock));
    if (!page.blocks.length && !page.error) el.append(say("No text found.", "source"));
    return el;
  }));
}

for (const name of ["image", "text"]) $(`tab-${name}`).onclick = () => { tab = name; showDetail(); };

/** Old text no longer applies once an image's settings change. */
function edited(item) {
  item.pages = null;
}
$("layout").onchange = () => {
  current.layout = $("layout").value;
  if (current.layout !== "spread") current.split = null;
  edited(current);
  refresh();
  showDetail();
};
$("preview").onclick = (e) => {
  if (running || cutOf(current) === null) return;
  const box = $("preview").getBoundingClientRect();
  current.split = Math.min(Math.max((e.clientX - box.left) / box.width, 0.05), 0.95);
  current.layout = "spread";
  edited(current);
  refresh();
  showDetail();
};
async function turn(item, rotation) {
  if (item.rotation === rotation) return;
  Object.assign(item, { rotation, split: null, analysed: false, detected: null });
  edited(item);
  await measure(item).catch(() => {});
}
$("rotate").onclick = async () => {
  await turn(current, (current.rotation + 90) % 360);
  refresh();
  showDetail();
};
$("same").onclick = () => {
  const { rotation, layout, split } = current;
  for (const item of items) {
    if (item === current) continue;
    if (item.rotation !== rotation) {
      Object.assign(item, { rotation, analysed: false, detected: null, prepared: false });
      edited(item);
    }
    if (item.layout !== layout || item.split !== split) {
      Object.assign(item, { layout, split });
      edited(item);
    }
  }
  refresh();
  prepare();
};
$("again").onclick = () => { if (ready()) convert([current], true); };

// ---- Converting ----

function notice(text) {
  $("notice").textContent = text;
  $("notice").hidden = !text;
}

function ready() {
  if (settings.engine === "gemini" && !settings.key) {
    $("key").click();
    return false;
  }
  return true;
}

$("convert").onclick = () => {
  if (!ready()) return;
  const wanted = items.filter((i) => i.include && (!i.pages || i.pages.some((p) => p.error)));
  if (!wanted.length) {
    $("status").textContent = "Every selected image is already converted. Save it as Word or PDF, or use “Read again”.";
    return;
  }
  convert(wanted, false);
};
$("stop").onclick = () => {
  running?.abort(new Error("Stopped"));
  $("status").textContent = "Stopping…";
};

async function convert(wanted, fresh) {
  running = new AbortController();
  const { signal } = running;
  let done = 0;
  notice("");
  $("progress").max = wanted.length;
  $("progress").value = 0;
  $("status").textContent = `0 of ${count(wanted.length, "image")}`;
  for (const item of wanted) item.state = "Waiting";
  refresh();
  // Chrome may otherwise put a background tab to sleep to save memory.
  const own = await chrome.tabs.getCurrent();
  if (own) await chrome.tabs.update(own.id, { autoDiscardable: false });
  let problem = "";
  try {
    await convertAll(wanted, { ...settings, signal }, {
      fresh,
      onStart: (item) => { item.state = "Reading…"; refresh(); },
      onDone: (item, pages) => {
        item.state = "";
        if (pages) {
          item.pages = pages;
          $("progress").value = ++done;
          if (!signal.aborted) $("status").textContent = `${done} of ${count(wanted.length, "image")}`;
        }
        refresh();
        if (item === current && tab === "text") showDetail();
      },
    });
  } catch (e) {
    problem = e.message;
  }
  for (const item of wanted) item.state = "";
  running = null;
  if (own) await chrome.tabs.update(own.id, { autoDiscardable: true });
  const failed = wanted.filter((i) => i.pages?.some((p) => p.error)).length;
  if (problem) notice(problem);
  $("status").textContent = signal.aborted || problem ? `Stopped after ${count(done, "image")}.`
    : failed ? `Done, but ${count(failed, "image")} could not be read. Convert again to retry.`
      : `Done. ${count(done, "image")} converted.`;
  if (done && !problem) tab = "text";
  refresh();
  showDetail();
  openGrab();
}
addEventListener("beforeunload", (e) => { if (running) e.preventDefault(); });

// ---- Saving ----

function documentBlocks() {
  const wanted = items.filter((i) => i.include);
  const waiting = wanted.filter((i) => !i.pages).length;
  const failed = wanted.filter((i) => i.pages?.some((p) => p.error)).length;
  const parts = [];
  if (failed) parts.push(`${count(failed, "image")} could not be read, and ${failed === 1 ? "is" : "are"} marked in the text`);
  if (waiting) parts.push(`${count(waiting, "image")} not converted yet, and left out`);
  notice(parts.length ? `The saved document is incomplete: ${parts.join("; ")}.` : "");
  return assemble(wanted.flatMap((i) => i.pages ?? []), settings.breaks);
}

const fileTitle = () => title.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 100) || "Converted pages";

$("word").onclick = async () => {
  try {
    const blob = await exportDocx(documentBlocks(), title, settings.paper);
    const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${fileTitle()}.docx` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    $("status").textContent = `Saved ${link.download} to your downloads.`;
  } catch (e) {
    notice(`The file could not be saved. ${e.message}`);
  }
};
$("pdf").onclick = async () => {
  await store.put("misc", { title: fileTitle(), pageSize: settings.paper, blocks: documentBlocks() }, "print");
  await chrome.tabs.create({ url: "print.html" });
};

await loadSettings();
refresh();
await syncWeb();
await openGrab();
document.body.dataset.ready = "true";
