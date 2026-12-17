/* SPDX-License-Identifier: Apache-2.0 */
/**
 * report.js — a short PDF of the environment studies: pictures with their numbers. The pages are drawn on a canvas, so any script prints; each is one JPEG.
 *
 *   await reportPdf({ title, sub, notes: [text], figures: [{ title, cond, picture (Blob), rows: [[name, value]], lines: [text] }], table: { head, rows } | null, foot }) → Uint8Array
 *   pdfOfJpegs([{ bytes, w, h }]) → Uint8Array      A4 pages, upright (DOM-free)
 */
import { imageObjects, directJpeg } from '../picture-pdf.js';

const W = 1240, H = 1754, M = 90;   // A4 at 150 dots an inch
export function pdfOfJpegs(pages) {
  const enc = new TextEncoder(), parts = [], at = [], objs = [null, null];   // 1 catalog, 2 pages
  const kids = pages.map((p) => {
    const img = objs.length + 1, o = imageObjects({ kind: 'jpeg', bytes: p.bytes, w: p.w, h: p.h, comps: directJpeg(p.bytes)?.comps || 3 }, img);
    for (const x of o.objs) objs.push(x);
    const body = enc.encode('q 595.28 0 0 841.89 0 0 cm /Im0 Do Q'); objs.push({ dict: '', data: body }); const content = objs.length;
    objs.push({ raw: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im0 ${img} 0 R >> >> /Contents ${content} 0 R >>` });
    return objs.length;
  });
  objs[0] = { raw: '<< /Type /Catalog /Pages 2 0 R >>' }; objs[1] = { raw: `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] >>` };
  let size = 0; const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); size += b.length; };
  put('%PDF-1.4\n%âãÏÓ\n');
  objs.forEach((o, i) => { at.push(size); put(`${i + 1} 0 obj\n`); if (o.raw) put(o.raw + '\nendobj\n'); else { put(`<< ${String(o.dict).replace(/^<<|>>$/g, '')} /Length ${o.data.length} >>\nstream\n`); put(o.data); put('\nendstream\nendobj\n'); } });
  const xref = size; put(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map((x) => String(x).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size); let o = 0; for (const b of parts) { out.set(b, o); o += b.length; } return out;
}

export async function reportPdf({ title, sub = '', notes = [], figures = [], table = null, foot = '' }) {
  const pages = []; let c, g, y;
  const font = (px, b = '') => { g.font = `${b} ${px}px system-ui, "PingFang TC", "Microsoft JhengHei", sans-serif`; };   // i18n-ignore: a font
  const start = () => { c = document.createElement('canvas'); c.width = W; c.height = H; g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.textBaseline = 'top'; y = M; pages.push(c); font(16); g.fillStyle = '#5b626c'; g.fillText(foot, M, H - 62); g.textAlign = 'right'; g.fillText(String(pages.length), W - M, H - 62); g.textAlign = 'left'; };
  const room = (h) => { if (y + h > H - 100) start(); };
  const text = (s, px, { bold = '', color = '#16191d', gap = 1.45, width = W - 2 * M, x = M } = {}) => {
    font(px, bold); let line = '';
    const flush = () => { room(px * gap); font(px, bold); g.fillStyle = color; g.fillText(line.trim(), x, y); y += px * gap; line = ''; };
    for (const w of String(s).split(/(?<=[\s，、；。：])|(?=[一-鿿])/)) { if (line && g.measureText(line + w).width > width) flush(); line += w; }
    if (line.trim()) flush();
  };
  const grid = (head, rows) => {
    const n = head.length, cw = [0.4, ...Array(n - 1).fill(0.6 / Math.max(1, n - 1))].map((x) => x * (W - 2 * M));
    for (const [k, r] of [head, ...rows].entries()) { room(34); let x = M; r.forEach((v, i) => { font(17, k ? '' : '600'); g.fillStyle = '#16191d'; let s = String(v); while (s.length > 2 && g.measureText(s).width > cw[i] - 14) s = s.slice(0, -2) + '…'; if (i) { g.textAlign = 'right'; g.fillText(s, x + cw[i] - 6, y + 7); g.textAlign = 'left'; } else g.fillText(s, x, y + 7); x += cw[i]; }); y += 32; g.fillStyle = k ? '#d9dde2' : '#16191d'; g.fillRect(M, y, W - 2 * M, 1); }
    y += 14;
  };
  start();
  text(title, 38, { bold: '600' }); if (sub) text(sub, 19, { color: '#5b626c' }); y += 10;
  for (const s of notes) text(s, 18, { color: '#3b414a' });
  y += 20;
  if (table) grid(table.head, table.rows);
  for (const f of figures) {
    const bmp = await createImageBitmap(f.picture), w = W - 2 * M, h = Math.min(760, w * bmp.height / bmp.width), k = h * bmp.width / bmp.height;
    room(h + 120); text(f.title, 25, { bold: '600' }); text(f.cond, 16, { color: '#5b626c' }); y += 4;
    g.drawImage(bmp, M + (w - k) / 2, y, k, h); y += h + 14;
    if (f.rows?.length) grid([f.rowHead?.[0] || '', f.rowHead?.[1] || ''], f.rows);
    y += 22;
  }
  const out = [];
  for (const p of pages) { const b = await new Promise((ok) => p.toBlob(ok, 'image/jpeg', 0.88)); out.push({ bytes: new Uint8Array(await b.arrayBuffer()), w: W, h: H }); }
  return pdfOfJpegs(out);
}
