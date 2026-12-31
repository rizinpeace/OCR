# Image to Text for Chrome

A Chrome extension that turns page images from a folder or a website into one Word or PDF document. It works on
Windows, Mac, Linux and Chromebook, and is separate from the Windows app in this repository.

## Install

1. Unzip `image-to-text-chrome.zip` into a folder you will keep. Chrome runs the extension from there.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Press **Load unpacked** and choose the unzipped `image-to-text` folder.
4. Press the puzzle icon in Chrome's toolbar and pin **Image to Text**.

## Use

- **Images on your computer:** press the toolbar button, then **Open the converter** and **Choose image folder**.
  Pages are ordered by the number in the file name, and book spreads are read left page first.
- **Images on a website:** open the page, press the toolbar button, then **Get images from this page**.
- **Online book viewers:** press **Capture what I see**, turn the page, and repeat. This saves what is visible, so
  zoom so that the page fills the window.

Press **Convert**, check the **Text** tab, then save. For PDF, Chrome's print window opens; choose **Save as PDF** as
the destination. Keep the converter tab open while it works. Pages already read are kept, so converting again after an
interruption does not pay for them twice.

## Privacy

With Gemini, each page image is sent to Google, which may use free-tier content to improve its products. The offline
reader (English and Filipino) sends nothing. The API key is stored unencrypted in the Chrome profile. The extension can
only see a website when you press its button there.

## Develop

```
npm ci
npm run build          # dist/image-to-text and dist/image-to-text-chrome.zip
npm test
npm i --no-save playwright && npx playwright install chromium && npm run test:browser
```
