// Activity gallery automation.
//
// Run by .github/workflows/activity-gallery.yml. Two modes:
//   node add-photo.mjs add      -> reads the "[Gallery]" issue that triggered the run,
//                                  downloads the attached photo(s), optimises them and
//                                  adds them to activities/gallery.json
//   node add-photo.mjs remove   -> removes every slide that came from that issue
//
// The issue text is untrusted input: it is only ever parsed here in Node, never
// pasted into a shell command, and photos are only downloaded from GitHub's own
// attachment hosts.

import { promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import exifReader from "exif-reader";

const ROOT = process.env.GITHUB_WORKSPACE || process.cwd();
const GALLERY_DIR = path.join(ROOT, "activities");
const IMAGE_DIR = path.join(GALLERY_DIR, "images");
const DATA_FILE = path.join(GALLERY_DIR, "gallery.json");

const LARGE = 1920;          // longest side for desktop / full screen
const SMALL = 960;           // longest side for phones and Notion embeds
const QUALITY = 80;          // WebP quality: visually lossless for photos, ~5-10x smaller than camera JPEGs
const MAX_PHOTOS = 10;       // per issue
const MAX_BYTES = 40 * 1024 * 1024;

const ALLOWED_HOSTS = [
  "github.com",
  "user-images.githubusercontent.com",
  "private-user-images.githubusercontent.com",
  "objects.githubusercontent.com",
];

// ---------- parsing ----------

/** Splits an issue-form body ("### Label\n\nvalue") into { label: value }. */
export function parseIssueForm(body = "") {
  const out = {};
  const parts = body.replace(/\r\n/g, "\n").split(/^###\s+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    const label = (nl === -1 ? part : part.slice(0, nl)).trim().toLowerCase();
    let value = nl === -1 ? "" : part.slice(nl + 1).trim();
    if (value === "_No response_") value = "";
    out[label] = value;
  }
  const pick = (...keys) => {
    const k = Object.keys(out).find((l) => keys.some((key) => l.includes(key)));
    return k ? out[k] : "";
  };
  return {
    event: pick("event"),
    date: pick("date"),
    caption: pick("caption", "description"),
    photos: pick("photo", "image", "picture"),
  };
}

/** Pulls image URLs out of markdown / HTML that GitHub writes when you attach a file. */
export function extractImageUrls(text = "") {
  const urls = new Set();
  const patterns = [
    /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g,          // ![name](url)
    /<img[^>]*?\ssrc=["']([^"']+)["']/gi,            // <img src="url">
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) urls.add(m[1]);
  // Fallback: a plain attachment link (e.g. when the image was pasted as a link)
  if (!urls.size) {
    for (const m of text.matchAll(/(https:\/\/github\.com\/user-attachments\/assets\/[\w-]+)/g)) urls.add(m[1]);
  }
  return [...urls].filter(isAllowedUrl);
}

function isAllowedUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && ALLOWED_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Accepts 2026-12-04, 04/12/2026, 4-12-2026, 4.12.2026, "4 Dec 2026", "December 4, 2026". Returns YYYY-MM-DD or "". */
export function parseDate(input = "") {
  const s = input.trim();
  if (!s) return "";
  let y, m, d;
  let mt;
  if ((mt = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) [, y, m, d] = mt;
  else if ((mt = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) [, d, m, y] = mt; // day first
  else if ((mt = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?,?\s+(\d{4})$/i))) {
    d = mt[1]; m = MONTHS.indexOf(mt[2].slice(0, 3).toLowerCase()) + 1; y = mt[3];
  } else if ((mt = s.match(/^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i))) {
    m = MONTHS.indexOf(mt[1].slice(0, 3).toLowerCase()) + 1; d = mt[2]; y = mt[3];
  } else return "";
  const date = new Date(Date.UTC(+y, +m - 1, +d));
  if (!+m || date.getUTCDate() !== +d || date.getUTCMonth() !== +m - 1) return "";
  return date.toISOString().slice(0, 10);
}

export function slugify(s) {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "activity";
}

// ---------- download ----------

async function download(url, token) {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    const host = new URL(current).hostname;
    const headers = { "User-Agent": "activity-gallery-action" };
    // Only GitHub itself ever sees the token; the signed storage URL it redirects to does not.
    if (token && host === "github.com") headers.Authorization = `Bearer ${token}`;
    const res = await fetch(current, { headers, redirect: "manual" });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location"), current).toString();
      continue;
    }
    if (!res.ok) throw new Error(`Could not download the photo (HTTP ${res.status}).`);
    const len = Number(res.headers.get("content-length") || 0);
    if (len > MAX_BYTES) throw new Error("The photo is larger than 40 MB.");
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error("The photo is larger than 40 MB.");
    return buf;
  }
  throw new Error("Too many redirects while downloading the photo.");
}

// ---------- image processing ----------

function exifDate(exifBuf) {
  if (!exifBuf) return "";
  try {
    const exif = exifReader(exifBuf);
    const d = exif?.Photo?.DateTimeOriginal || exif?.Image?.DateTime;
    if (d instanceof Date && !isNaN(d)) return d.toISOString().slice(0, 10);
  } catch { /* no usable EXIF */ }
  return "";
}

/**
 * Turns any photo into the formats the slider uses:
 *  - corrected rotation (phones store it in EXIF), metadata (GPS etc.) stripped
 *  - <id>.webp      longest side 1920 px
 *  - <id>-sm.webp   longest side 960 px (phones / Notion embeds)
 *  - a tiny blurred preview, inlined in gallery.json, used for the backdrop and while loading
 */
export async function processImage(buf, id) {
  const meta = await sharp(buf, { failOn: "error" }).metadata();
  if (!meta.width || !meta.height) throw new Error("That attachment is not a readable image.");
  const takenOn = exifDate(meta.exif);

  const base = () => sharp(buf, { failOn: "error" }).rotate(); // .rotate() = apply EXIF orientation
  await fs.mkdir(IMAGE_DIR, { recursive: true });

  const large = await base()
    .resize(LARGE, LARGE, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: QUALITY, effort: 5 })
    .toFile(path.join(IMAGE_DIR, `${id}.webp`));

  await base()
    .resize(SMALL, SMALL, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: QUALITY - 4, effort: 5 })
    .toFile(path.join(IMAGE_DIR, `${id}-sm.webp`));

  const tiny = await base()
    .resize(24, 24, { fit: "inside" })
    .blur(0.6)
    .webp({ quality: 40 })
    .toBuffer();

  return {
    src: `images/${id}.webp`,
    srcSmall: `images/${id}-sm.webp`,
    width: large.width,
    height: large.height,
    blur: `data:image/webp;base64,${tiny.toString("base64")}`,
    takenOn,
  };
}

// ---------- gallery.json ----------

async function readGallery() {
  try {
    const data = JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
    return Array.isArray(data.items) ? data : { items: [] };
  } catch {
    return { items: [] };
  }
}

async function writeGallery(data) {
  data.items.sort((a, b) => b.date.localeCompare(a.date) || b.added.localeCompare(a.added));
  data.updated = new Date().toISOString();
  await fs.mkdir(GALLERY_DIR, { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(data, null, 2) + "\n");
}

const formatDate = (iso) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// ---------- modes ----------

export async function addFromIssue(issue, { token, downloader = download, pagesUrl = "" } = {}) {
  const form = parseIssueForm(issue.body || "");
  const event = form.event.replace(/\s+/g, " ").trim().slice(0, 120);
  const caption = form.caption.trim().slice(0, 600);
  if (!event) throw new Error("The **Event name** field is empty.");

  const urls = extractImageUrls(form.photos || issue.body || "").slice(0, MAX_PHOTOS);
  if (!urls.length) throw new Error("I couldn't find a photo. Drag the image into the **Photo** box so it shows as an image.");

  // A single date, or a range such as "27/06/2026 to 02/07/2026" or "2026-11-09 – 2026-11-20"
  const [startText, endText = ""] = form.date.split(/\s+(?:to|–|—|-)\s+/i);
  const typedDate = parseDate(startText || "");
  const typedEnd = parseDate(endText);
  if (form.date && (!typedDate || (endText && !typedEnd))) {
    throw new Error(`I couldn't read the date "${form.date}". Use a format like 2026-12-04, 04/12/2026, or a range like 27/06/2026 to 02/07/2026.`);
  }

  const data = await readGallery();
  const added = [];
  for (const [i, url] of urls.entries()) {
    const buf = await downloader(url, token);
    const id = `${new Date().toISOString().slice(0, 10)}-${slugify(event)}-${crypto.randomBytes(3).toString("hex")}`;
    const img = await processImage(buf, id);
    const date = typedDate || img.takenOn || (issue.created_at || new Date().toISOString()).slice(0, 10);
    const item = {
      id, event, date, ...(typedDate && typedEnd > typedDate ? { dateEnd: typedEnd } : {}), caption,
      src: img.src, srcSmall: img.srcSmall, width: img.width, height: img.height, blur: img.blur,
      issue: issue.number ?? null,
      added: new Date(Date.now() + i).toISOString(),
    };
    added.push(item);
  }

  // Reopening an issue re-runs it: replace whatever that issue added before.
  if (issue.number != null) {
    for (const old of data.items.filter((x) => x.issue === issue.number)) {
      for (const f of [old.src, old.srcSmall]) await fs.rm(path.join(GALLERY_DIR, f), { force: true });
    }
    data.items = data.items.filter((x) => x.issue !== issue.number);
  }
  data.items.push(...added);
  await writeGallery(data);

  const first = added[0];
  const comment = [
    `✅ Added **${added.length} photo${added.length > 1 ? "s" : ""}** to the activity slider.`,
    "",
    `**${first.event}** · ${formatDate(first.date)}${first.caption ? `\n> ${first.caption.replace(/\n/g, "\n> ")}` : ""}`,
    "",
    `It will appear on the slider${pagesUrl ? ` (${pagesUrl})` : ""} within a minute or two, once GitHub Pages has republished.`,
    "",
    "To take it down again, comment `/remove` on this issue.",
  ].join("\n");
  return { added, comment };
}

export async function removeIssue(issueNumber) {
  const data = await readGallery();
  const gone = data.items.filter((x) => x.issue === issueNumber);
  data.items = data.items.filter((x) => x.issue !== issueNumber);
  for (const item of gone) {
    for (const f of [item.src, item.srcSmall]) {
      await fs.rm(path.join(GALLERY_DIR, f), { force: true });
    }
  }
  await writeGallery(data);
  return {
    removed: gone,
    comment: gone.length
      ? `🗑️ Removed ${gone.length} photo${gone.length > 1 ? "s" : ""} from the slider.`
      : "There were no slider photos from this issue to remove.",
  };
}

// ---------- entry point ----------

async function main() {
  const mode = process.argv[2] || "add";
  const event = JSON.parse(await fs.readFile(process.env.GITHUB_EVENT_PATH, "utf8"));
  const issue = event.issue;
  const commentFile = path.join(process.env.RUNNER_TEMP || "/tmp", "gallery-comment.md");
  const [owner, repo] = (process.env.GITHUB_REPOSITORY || "/").split("/");
  const pagesUrl = owner && repo ? `https://${owner}.github.io/${repo}/activities/` : "";

  try {
    const result = mode === "remove"
      ? await removeIssue(issue.number)
      : await addFromIssue(issue, { token: process.env.GITHUB_TOKEN, pagesUrl });
    await fs.writeFile(commentFile, result.comment);
    console.log(result.comment);
  } catch (err) {
    const msg = `⚠️ The photo wasn't added: ${err.message}\n\nEdit the issue to fix it, then close and reopen it to try again.`;
    await fs.writeFile(commentFile, msg);
    console.error(err);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
