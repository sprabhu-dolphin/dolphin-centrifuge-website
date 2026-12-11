// Build step: gives every <img> in dist a width and height, so the browser reserves the
// right space before the picture loads and the page does not jump (CLS).
// Only fills what is missing: an existing width or height is kept, and the missing one
// is worked out from the picture's own proportions. Pictures are read from public/.
// Never changes the image files themselves. Tailwind's base style (img { height: auto })
// keeps the displayed size as it was; these attributes only set the proportions.
// Usage: node scripts/add-img-dimensions.mjs [distDir]
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const dist = path.resolve(process.argv[2] || 'dist');
const pub = path.resolve('public');
const sizeCache = new Map();

async function intrinsicSize(src) {
  if (sizeCache.has(src)) return sizeCache.get(src);
  let size = null;
  try {
    let p = decodeURIComponent(src.split(/[?#]/)[0]).replace(/^https?:\/\/(www\.)?dolphincentrifuge\.com/i, '');
    if (p.startsWith('/') && !/\.svg$/i.test(p)) {
      const file = path.join(pub, p);
      if (file.startsWith(pub) && fs.existsSync(file)) {
        const m = await sharp(file).metadata();
        const h = m.pageHeight || m.height;
        if (m.width && h) size = { w: m.width, h };
      }
    }
  } catch {
    size = null;
  }
  sizeCache.set(src, size);
  return size;
}

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
};

export async function addDimensions(html) {
  const tags = [...html.matchAll(/<img\b[^>]*>/gi)];
  let out = '';
  let last = 0;
  let added = 0;
  for (const t of tags) {
    let tag = t[0];
    const src = attr(tag, 'src');
    const w = attr(tag, 'width');
    const h = attr(tag, 'height');
    if (src && (w === null || h === null)) {
      const size = await intrinsicSize(src);
      if (size) {
        let nw = w, nh = h;
        if (w === null && h === null) { nw = String(size.w); nh = String(size.h); }
        else if (h === null && /^\d+$/.test(w)) nh = String(Math.round((Number(w) * size.h) / size.w));
        else if (w === null && /^\d+$/.test(h)) nw = String(Math.round((Number(h) * size.w) / size.h));
        const extra = (w === null && nw ? ` width="${nw}"` : '') + (h === null && nh ? ` height="${nh}"` : '');
        if (extra) {
          tag = tag.replace(/^<img\b/i, `<img${extra}`);
          added++;
        }
      }
    }
    out += html.slice(last, t.index) + tag;
    last = t.index + t[0].length;
  }
  return { html: out + html.slice(last), added };
}

async function walk(dir, files = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, files);
    else if (e.name.endsWith('.html')) files.push(p);
  }
  return files;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let total = 0, pages = 0;
  for (const f of await walk(dist)) {
    const src = fs.readFileSync(f, 'utf8');
    const { html, added } = await addDimensions(src);
    if (added) { fs.writeFileSync(f, html); total += added; pages++; }
  }
  console.log(`add-img-dimensions: added width/height to ${total} images on ${pages} pages`);
}
