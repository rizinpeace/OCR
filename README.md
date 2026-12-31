# Image to Text

A Windows app that turns a folder of page images into one Word or PDF document.

- Puts images in order by the number in the file name, so page 10 comes after page 9.
- Cuts side-by-side book scans in two and reads the left page, then the right.
- Uses Google's Gemini AI to keep headings, lists, tables, bold, italics and footnotes.
- Has an offline mode that gives plain paragraphs, with no account or internet.
- Reads JPG, PNG, TIFF, BMP, WebP and HEIC (iPhone) images.

## Install

Open the latest passing run under **Actions > Windows app**, download **ImageToText-Setup**, unzip it and
run the installer. It is not code-signed, so Windows may show a "Windows protected your PC" notice; choose
**More info**, then **Run anyway**.

## Use

1. Choose the folder that holds your images. A dashed line shows where a book scan will be cut. Click the
   image to move the line, or change "Two pages" to "One page".
2. Add a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey), or pick **Offline**.
3. Press **Convert**, check the **Text** tab, then save as Word or PDF.

Pages already read are saved on your computer, so stopping and converting again does not pay for them twice.

## Privacy and cost

With Gemini, each page image is sent to Google. Google says it may use content from the free tier to improve its
products, but not content from the paid tier. See [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing).
Offline mode sends nothing. Your API key is kept in Windows Credential Manager.

Gemini sometimes refuses to repeat published text. Those pages are read with the offline engine and marked
"Done, check formatting".

## Develop

```
pip install -r requirements-dev.txt
python -m imagetotext
python -m pytest
```
