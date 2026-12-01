/**
 * The paper's Appendix B code figures, drawn from the code as it is now. [1.205.0]
 *
 *   SHIKI_DIR=<folder with shiki installed> node scripts/renderCodeFigures.mjs [B.1,B.6,...]
 *
 * The existing figures are VS Code screenshots: the Dark Modern window, its Dark+ colours, Consolas,
 * a tab with the file name, the breadcrumb ending in the function, comment lines hidden with the real
 * line numbers kept, and a "..." pill where a stretch of code is folded away. This draws the same thing
 * in a browser so a figure can be redrawn whenever its code changes. Shiki tokenises with VS Code's own
 * JavaScript grammar and Dark+ theme; it is not a dependency of the app, so it is loaded from SHIKI_DIR
 * (`npm install shiki@3` in any empty folder). Writes docs/paper-figures/<figure>.png.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import pw from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = path.join(ROOT, 'docs', 'paper-figures');
const SHIKI_DIR = process.env.SHIKI_DIR || path.resolve(HERE, '..');
const shikiEntry = createRequire(path.join(SHIKI_DIR, 'package.json')).resolve('shiki');
const { codeToTokens } = await import(pathToFileURL(shikiEntry).href);

// Each figure: the file, the symbol the breadcrumb ends in, and the line ranges shown, in order.
// 'fold' draws the pill VS Code shows for a folded stretch. Comment lines inside a range are hidden
// and the real numbers kept, as the existing figures do.
const FIGURES = [
  { fig: 'B.1', file: 'backend/src/services/authService.js', symbol: 'login',
    parts: [[418, 467], 'fold', [481, 485]] },
  { fig: 'B.6', file: 'backend/src/services/appointmentService.js', symbol: 'createAppointment',
    parts: [[408, 412], 'fold', [426, 473], 'fold', [477, 492]] },
  { fig: 'B.7', file: 'backend/src/services/appointmentService.js', symbol: 'createAppointment',
    parts: [[494, 502], 'fold', [577, 595], 'fold', [618, 665]] },
  { fig: 'B.9', file: 'backend/src/constants/slotHold.js', symbol: null, parts: [[39, 106]] },
  { fig: 'B.31', file: 'backend/src/services/overdueResultService.js', symbol: 'sweep', parts: [[52, 101]] },
  { fig: 'B.32', file: 'backend/src/utils/closingNotice.js', symbol: 'closingWindow', parts: [[14, 21]] },
  { fig: 'B.33', file: 'backend/src/jobs/overdueResultScheduler.js', symbol: null, parts: [[7, 17]] },
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Which lines are comment only: //, or anywhere inside a block comment. */
function commentLines(lines) {
  const out = new Set();
  let inBlock = false;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (inBlock) { out.add(i); if (t.includes('*/')) inBlock = false; return; }
    if (t.startsWith('//')) { out.add(i); return; }
    if (t.startsWith('/*')) { out.add(i); if (!t.includes('*/')) inBlock = true; }
  });
  return out;
}

async function figureHtml({ file, symbol, parts }) {
  const source = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
  const lines = source.split('\n');
  const { tokens } = await codeToTokens(source, { lang: 'javascript', theme: 'dark-plus' });
  const hidden = commentLines(lines);
  const rows = [];
  for (const part of parts) {
    if (part === 'fold') { rows.push('<div class="row fold"><span class="num"></span><span class="pill">&middot;&middot;&middot;</span></div>'); continue; }
    const [from, to] = part;
    let lastBlank = false;
    for (let n = from; n <= to; n += 1) {
      const i = n - 1;
      if (hidden.has(i)) continue;
      const blank = lines[i].trim() === '';
      if (blank && lastBlank) continue;               // a run of blank lines reads as one
      lastBlank = blank;
      const indent = lines[i].match(/^ */)[0].length;
      let skip = indent;
      const html = tokens[i].map((t) => {
        let text = t.content;
        if (skip > 0) { const cut = Math.min(skip, text.match(/^ */)[0].length); text = text.slice(cut); skip -= cut; }
        if (!text) return '';
        const style = [`color:${t.color}`];
        if (t.fontStyle & 1) style.push('font-style:italic');
        return `<span style="${style.join(';')}">${esc(text)}</span>`;
      }).join('');
      rows.push(`<div class="row"><span class="num">${n}</span><span class="code" style="padding-left:${indent}ch">${html || '&nbsp;'}</span></div>`);
    }
    // A blank line on its own at the very end of a range says nothing.
    if (lastBlank) rows.pop();
  }
  const crumbs = [...file.split('/'), ...(symbol ? [symbol] : [])]
    .map((c) => `<span>${esc(c)}</span>`).join('<span class="sep">&rsaquo;</span>');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; }
    body { background: #1f1f1f; width: 860px; }
    .win { background: #1f1f1f; padding-bottom: 8px; }
    .tabs { background: #181818; height: 35px; display: flex; }
    .tab { background: #1f1f1f; border-top: 1px solid #0078d4; height: 35px; padding: 0 22px 0 12px; display: flex; align-items: center; gap: 6px;
      font: 13px 'Segoe UI', system-ui, sans-serif; color: #ffffff; }
    .tab b { color: #cbcb41; font: bold 10px 'Segoe UI', sans-serif; letter-spacing: .5px; margin-right: 2px; }
    .crumbs { height: 26px; display: flex; align-items: center; gap: 4px; padding-left: 15px; font: 13px 'Segoe UI', system-ui, sans-serif; color: #a9a9a9; }
    .sep { color: #8b8b8b; padding: 0 2px; }
    .code-area { font: 14px/20px Consolas, 'Courier New', monospace; color: #cccccc; }
    .row { display: flex; align-items: flex-start; }
    .num { flex: 0 0 52px; text-align: right; color: #6e7681; padding-right: 26px; box-sizing: content-box; width: 26px; }
    .code { flex: 1; white-space: pre-wrap; overflow-wrap: anywhere; padding-right: 16px; }
    .fold { height: 26px; align-items: center; }
    .pill { margin-left: -12px; background: #3c3c3c; color: #c5c5c5; border-radius: 3px; padding: 0 9px; font: bold 12px/16px Consolas, monospace; letter-spacing: 2px; }
  </style></head><body><div class="win">
    <div class="tabs"><div class="tab"><b>JS</b>${esc(path.basename(file))}</div></div>
    <div class="crumbs">${crumbs}</div>
    <div class="code-area">${rows.join('')}</div>
  </div></body></html>`;
}

const only = process.argv[2] ? new Set(process.argv[2].split(',')) : null;
fs.mkdirSync(OUT, { recursive: true });
const browser = await pw.chromium.launch();
const page = await browser.newPage({ viewport: { width: 860, height: 600 }, deviceScaleFactor: 2 });
for (const f of FIGURES) {
  if (only && !only.has(f.fig)) continue;
  await page.setContent(await figureHtml(f));
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.win').screenshot({ path: path.join(OUT, `${f.fig}.png`) });
  console.log(`${f.fig}  ${f.file}${f.symbol ? `  ${f.symbol}()` : ''}`);
}
await browser.close();
