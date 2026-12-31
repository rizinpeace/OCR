// Runs the built extension in Chromium. Needs Playwright: npm run build && npm run test:browser
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import UTIF from "utif2";

const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url)("playwright");
const SHOTS = process.env.SHOTS;
const dir = mkdtempSync(join(tmpdir(), "itt-"));
let context, id, server, port, images;
const errors = [];

const LEFT = "The old house stood at the end of the lane, and nobody had lived there for many years. Children said that it was haunted, but their parents only laughed and told them to stay away from the broken steps.";
const RIGHT = "One morning in June a stranger arrived with two heavy suitcases and a small brown dog. She unlocked the front door as if she had always owned the key, and by evening there was a light in every window.";
const book = (left, right) => `<body style="margin:0;background:#f7f3e8"><div style="display:flex;font:27px/1.6 serif">
  <div style="width:50%;height:1000px;box-sizing:border-box;padding:80px 110px 80px 80px">${left}</div>
  <div style="width:50%;height:1000px;box-sizing:border-box;padding:80px 80px 80px 110px">${right}</div></div>`;

async function launch(permissions) {
  const path = join(mkdtempSync(join(dir, "ext-")), "x");
  cpSync(resolve("dist/image-to-text"), path, { recursive: true });
  if (permissions) {
    const file = join(path, "manifest.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file)), host_permissions: permissions }));
  }
  const c = await chromium.launchPersistentContext(mkdtempSync(join(dir, "profile-")), {
    channel: "chromium", viewport: { width: 1280, height: 800 }, acceptDownloads: true,
    args: [`--disable-extensions-except=${path}`, `--load-extension=${path}`, "--enable-unsafe-extension-debugging"],
  });
  const page = await c.newPage();
  await page.goto("chrome://extensions");
  const extension = await page.evaluate(() => document.querySelector("extensions-manager").shadowRoot
    .querySelector("extensions-item-list").shadowRoot.querySelector("extensions-item").id);
  await page.close();
  return { c, extension };
}

async function openApp(c = context, extension = id) {
  const page = await c.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(() => {
    window.print = () => {};
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("My Book");
  });
  await page.goto(`chrome-extension://${extension}/app.html`);
  await page.waitForSelector("body[data-ready]");
  return page;
}

const putFolder = (page, files) => page.evaluate(async (files) => {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry("My Book", { recursive: true }).catch(() => {});
  const folder = await root.getDirectoryHandle("My Book", { create: true });
  for (const [name, data] of Object.entries(files)) {
    const w = await (await folder.getFileHandle(name, { create: true })).createWritable();
    await w.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    await w.close();
  }
}, Object.fromEntries(Object.entries(files).map(([n, b]) => [n, Buffer.from(b).toString("base64")])));

const names = (page) => page.locator("#list .name").allTextContents();
const settled = (page) => page.waitForFunction(() => /^(Done|Stopped)/.test(document.querySelector("#status").textContent), null, { timeout: 120000 });
const shot = (page, name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) });

before(async () => {
  ({ c: context, extension: id } = await launch());
  const page = await context.newPage();
  const take = async (html, width, height, type = "png") => {
    await page.setViewportSize({ width, height });
    await page.setContent(html);
    return page.screenshot({ type });
  };
  const one = (text) => `<body style="margin:0;padding:80px;font:30px/1.6 serif">${text}`;
  images = {
    "page 1.png": await take(one("This is the very first page of the book, which stands alone."), 900, 1200),
    "page 2.jpg": await take(book(LEFT, RIGHT), 1600, 1000, "jpeg"),
    "page 10.png": await take(one("This is the tenth page and it comes last of all."), 900, 1200),
    "notes.txt": Buffer.from("not an image"),
  };
  const rgba = await page.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(900, 1200).getContext("2d");
    c.drawImage(bitmap, 0, 0);
    const { data } = c.getImageData(0, 0, 900, 300);
    let binary = "";
    for (let i = 0; i < data.length; i += 30000) binary += String.fromCharCode(...data.subarray(i, i + 30000));
    return btoa(binary);
  }, images["page 10.png"].toString("base64"));
  images.tiff = Buffer.from(UTIF.encodeImage(new Uint8Array(Buffer.from(rgba, "base64")), 900, 300));
  await page.close();
  server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.slice(1));
    if (images[path]) return res.writeHead(200, { "Content-Type": path.endsWith("jpg") ? "image/jpeg" : "image/png" }).end(images[path]);
    res.writeHead(200, { "Content-Type": "text/html" }).end(`<title>Old Book Online</title><h1>Reader</h1>
      <img src="/page 10.png" width="300"><img src="http://127.0.0.1:${port}/page 1.png" width="300">
      <a href="/page 2.jpg"><img src="/icon.png" width="60"></a>`);
  });
  images["icon.png"] = await (async () => { const p = await context.newPage(); await p.setViewportSize({ width: 60, height: 60 }); const b = await p.screenshot(); await p.close(); return b; })();
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
});
after(async () => { await context?.close(); server?.close(); });

test("folder to Word and PDF with the offline reader", async () => {
  const page = await openApp();
  await shot(page, "empty");
  await putFolder(page, { "page 1.png": images["page 1.png"], "page 2.jpg": images["page 2.jpg"], "page 10.png": images["page 10.png"], "notes.txt": images["notes.txt"] });
  await page.selectOption("#engine", "offline");
  await page.click("#folder");
  await page.waitForFunction(() => document.querySelectorAll("#list li").length === 3);
  assert.deepEqual(await names(page), ["page 1.png", "page 2.jpg", "page 10.png"]);
  assert.match(await page.textContent("#notice"), /number 3, 4, 5, 6, 7, 8, 9/);
  await page.waitForFunction(() => document.querySelectorAll("#list .state")[1].textContent === "Two pages");
  await page.click("#list li:nth-child(2) button");
  await page.waitForFunction(() => document.querySelector("#hint").textContent.includes("left page"));
  await shot(page, "image");
  await page.click("#convert");
  await settled(page);
  await shot(page, "text");
  const text = await page.textContent("#text-panel");
  assert.ok(text.includes("(left)") && text.indexOf("old house") < text.indexOf("a stranger arrived"), text);

  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#word")]);
  assert.equal(download.suggestedFilename(), "My Book.docx");
  const docx = join(dir, "My Book.docx");
  await download.saveAs(docx);
  const xml = execFileSync("unzip", ["-p", docx, "word/document.xml"], { encoding: "utf8" });
  const order = ["very first page", "old house", "a stranger arrived", "tenth page"].map((s) => xml.indexOf(s));
  assert.ok(order.every((x, i) => x > (order[i - 1] ?? 0)), String(order));

  await page.selectOption("#paper", "Letter");
  const [print] = await Promise.all([context.waitForEvent("page"), page.click("#pdf")]);
  await print.waitForSelector("body[data-ready]");
  assert.equal(await print.title(), "My Book");
  assert.ok((await print.textContent("main")).includes("stranger arrived"));
  await page.close();
  await print.close();
});

test("TIFF and HEIC images", async () => {
  const page = await openApp();
  await putFolder(page, { "1.tif": images.tiff, "2.heic": readFileSync("test/photo.heic") });
  await page.selectOption("#engine", "offline");
  await page.click("#folder");
  await page.waitForFunction(() => document.querySelectorAll("#list li").length === 2);
  await page.click("#convert");
  await settled(page);
  assert.match(await page.textContent("#text-panel"), /tenth page/);
  await page.click("#list li:nth-child(2) button");
  assert.match(await page.textContent("#text-panel"), /came from a phone/);
  await page.close();
});

test("Gemini: formatting, refusal, bad key, saved pages", async () => {
  const page = await openApp();
  let calls = 0, bodies = [], mode = "ok";
  await context.route("https://generativelanguage.googleapis.com/**", (route) => {
    const request = route.request();
    if (request.url().includes("/models?")) return route.fulfill({ json: { models: [{ name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] }] } });
    calls++;
    bodies.push(request.postDataJSON());
    if (mode === "bad") return route.fulfill({ status: 400, json: { error: { message: "x", details: [{ reason: "API_KEY_INVALID" }] } } });
    if (mode === "refuse") return route.fulfill({ json: { candidates: [{ finishReason: "RECITATION" }] } });
    return route.fulfill({ json: { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ continues_previous: false, blocks: [
      { type: "heading", level: 1, text: "Kabanata 1" }, { type: "paragraph", text: "Si **Señor** Peñaflor ay may ₱500 & <b>." },
      { type: "numbered", marker: "7.", text: "item" }, { type: "table", text: "", rows: [["Name", "Age"], ["Ana", "31"]] },
      { type: "footnote", marker: "2", text: "a note" }] }) }] } }] } });
  });
  await putFolder(page, { "1.png": images["page 1.png"], "2.jpg": images["page 2.jpg"] });
  await page.selectOption("#engine", "gemini");
  await page.click("#folder");
  await page.waitForFunction(() => document.querySelectorAll("#list li").length === 2);
  await page.click("#convert"); // No key yet, so it asks for one.
  await page.fill("#key-input", "test-key");
  await page.click("#key-save");
  await page.waitForSelector("#key-dialog", { state: "hidden" });
  await page.click("#convert");
  await settled(page);
  assert.equal(calls, 3);
  assert.equal(bodies[0].generationConfig.responseMimeType, "application/json");
  assert.match(await page.innerHTML("#text-panel"), /<strong>Señor<\/strong> Peñaflor ay may ₱500 &amp; &lt;b&gt;/);
  await shot(page, "gemini");
  await page.reload();
  await page.waitForSelector("body[data-ready]");
  await page.click("#folder");
  await page.waitForFunction(() => document.querySelectorAll("#list li").length === 2);
  await page.waitForFunction(() => document.querySelectorAll("#list .state")[1].textContent === "Two pages");
  await page.click("#convert");
  await settled(page);
  assert.equal(calls, 3, "pages already read are not paid for twice");
  mode = "refuse";
  await page.click("#again");
  await settled(page);
  assert.match(await page.textContent("#text-panel"), /declined this page.*first page of the book/s);
  mode = "bad";
  await page.click("#again");
  await page.waitForFunction(() => document.querySelector("#notice").textContent.includes("did not accept"));
  await page.close();
});

/**
 * Presses the real toolbar button, which is what gives the extension access to the page. Playwright can't
 * reach the popup that opens, so the same popup is opened in a tab and told which page it belongs to.
 */
async function openPopup(site, c = context, extension = id) {
  await site.bringToFront();
  const root = await c.browser().newBrowserCDPSession();
  const { targetInfos } = await root.send("Target.getTargets", { filter: [{ type: "tab" }] });
  await root.send("Extensions.triggerAction", { id: extension, targetId: targetInfos.find((t) => t.url === site.url()).targetId });
  const popup = await c.newPage();
  popup.setDefaultTimeout(12000);
  await popup.goto(`chrome-extension://${extension}/popup.html`);
  await popup.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
    chrome.tabs.query = async () => [tab];
    window.close = () => {};
  }, site.url());
  return popup;
}

test("images from a website", async () => {
  const site = await context.newPage();
  await site.goto(`http://localhost:${port}/`);
  const popup = await openPopup(site);
  await popup.setViewportSize({ width: 290, height: 300 });
  await shot(popup, "popup");
  const appReady = context.waitForEvent("page");
  await popup.click("#grab");
  const page = await appReady;
  page.setDefaultTimeout(12000);
  await page.waitForSelector("body[data-ready]");
  await page.waitForSelector("#grab-list label");
  assert.equal(await page.locator("#grab-list label").count(), 3);
  await shot(page, "grab");
  await page.click("#grab-add");
  await page.waitForSelector("#grab-allow:visible");
  assert.match(await page.textContent("#grab-status"), /2 of 3 images ready.*127\.0\.0\.1/);
  await shot(page, "allow");
  await page.click("#grab-cancel");
  await page.waitForFunction(() => document.querySelectorAll("#list li").length === 2);
  assert.deepEqual(await names(page), ["Web 1 - page 10.png", "Web 2 - page 2.jpg"]);
  await page.close();
});

test("images on another site, once access is allowed", async () => {
  const { c, extension } = await launch(["http://127.0.0.1/*"]); // Chrome's own question can't be answered in a test.
  try {
    const site = await c.newPage();
    await site.goto(`http://localhost:${port}/`);
    const popup = await openPopup(site, c, extension);
    const appReady = c.waitForEvent("page");
    await popup.click("#grab");
    const page = await appReady;
    await page.waitForSelector("#grab-list label");
    await page.click("#grab-add");
    await page.waitForFunction(() => document.querySelectorAll("#list li").length === 3, null, { timeout: 12000 });
    assert.deepEqual(await names(page), ["Web 1 - page 10.png", "Web 2 - page 1.png", "Web 3 - page 2.jpg"]);
  } finally {
    await c.close();
  }
});

test("capturing what is on screen", async () => {
  const site = await context.newPage();
  await site.goto(`http://localhost:${port}/`);
  const popup = await openPopup(site);
  await site.bringToFront();
  await popup.evaluate(() => document.querySelector("#capture").click());
  await popup.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Captured."));
  const page = await openApp();
  await page.waitForFunction(() => [...document.querySelectorAll("#list .name")].some((n) => /^Capture \d+ - Old Book Online/.test(n.textContent)));
  await page.evaluate(() => new Promise((started) => { // Keep the database busy, so that clearing takes a while.
    const opening = indexedDB.open("image-to-text");
    opening.onsuccess = () => {
      const store = opening.result.transaction("web", "readwrite").objectStore("web"), end = Date.now() + 700;
      const spin = () => { if (Date.now() < end) store.count().onsuccess = spin; };
      spin();
      started();
    };
  }));
  await page.click("#clear");
  await page.waitForSelector("#empty:visible");
  await page.reload();
  await page.waitForSelector("body[data-ready]");
  assert.equal(await page.locator("#list li").count(), 0);
  await page.close();
});

test("the console stayed clean", () => assert.deepEqual(errors.filter((e) => !/status of 400/.test(e)), []));
