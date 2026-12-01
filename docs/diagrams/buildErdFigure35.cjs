/**
 * Figure 35, the paper's ERD on its landscape page: every table, in the MySQL Workbench look the
 * paper's figure has, at 1.43 wide to 1 tall. [1.205.0]
 *
 *   node docs/diagrams/buildErdFigure35.cjs
 *
 * The figure in the paper was pushed on a branch (tmp-erd-figure, commit af73d3d, 7 Nov 2026) as
 * the picture alone, with nothing that made it, and showed 38 tables. This draws the same kind of
 * picture from the live database, so it cannot drift from the schema: a blue header per table, a key
 * for the primary key, a red diamond for a foreign key and a teal one for a column (filled when
 * required), the "Indexes" foot, dashed lines for an ordinary foreign key and solid ones where the
 * foreign key is part of the primary key. As the paper's figure did, a column naming the member of
 * staff who recorded something says "-> users" instead of drawing a line to users; the account a row
 * belongs to (user_id) is drawn.
 *
 * Routing follows buildErdOverview.cjs: tables in columns, every line in a track of its own in the
 * corridor beside it, a line crossing several columns on a row clear of every table between. It fails
 * if a table is missing from the layout or a line runs through a table. Writes png/erd-figure-35.png
 * under 20 million pixels, which Google Docs accepts.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const BACKEND = path.join(ROOT, 'backend');

// Left to right, top to bottom. Tables that reference each other sit in the same or the next column;
// the last column holds the tables nothing points at but staff.
const LAYOUT = [
  ['hmo_providers', 'hmo_requests', 'hmo_request_tests', 'payment_methods', 'payment_refunds', 'payment_refund_tests'],
  ['payments', 'payment_submissions', 'appointments', 'visit_feedback_answers', 'feedback_questions'],
  ['patient_visits', 'discount_types', 'visit_tests', 'test_results'],
  ['patient_types', 'patients', 'patient_invitations', 'test_packages', 'test_package_items', 'tests', 'test_categories'],
  ['users', 'auth_codes', 'user_recovery_codes', 'notification_reads', 'notification_events', 'user_departments',
    'staff_licenses', 'staff_license_departments', 'window_booking_minutes'],
  ['roles', 'user_roles', 'role_permissions', 'permissions', 'user_permissions'],
  ['cash_counts', 'audit_log', 'announcements', 'clinic_settings', 'clinic_operating_hours', 'clinic_schedule_overrides', 'daily_counters'],
];

const TW = 222, HEAD = 22, ROW = 15.5, FOOT = 14, CORRIDOR = 74, MARGIN = 26;
const RATIO = 1.43, MAX_PIXELS = 19.8e6;
const W = MARGIN * 2 + LAYOUT.length * TW + (LAYOUT.length - 1) * CORRIDOR;
const H = Math.round(W / RATIO);
const TARGET_H = H - MARGIN * 2;

async function readSchema() {
  require(path.join(BACKEND, 'node_modules', 'dotenv')).config({ path: path.join(BACKEND, '.env') });
  const db = require(path.join(BACKEND, 'src', 'config', 'database'));
  const cols = await db.query(`SELECT table_name, column_name, is_nullable, data_type, character_maximum_length,
      numeric_precision, numeric_scale FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, ordinal_position`);
  const keys = await db.query(`
    SELECT con.contype, src.relname AS child, tgt.relname AS parent, array_agg(a.attname::text ORDER BY k.ord) AS columns
      FROM pg_constraint con
      JOIN pg_class src ON src.oid = con.conrelid
      LEFT JOIN pg_class tgt ON tgt.oid = con.confrelid
      JOIN unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON TRUE
      JOIN pg_attribute a ON a.attrelid = src.oid AND a.attnum = k.attnum
      JOIN pg_namespace n ON n.oid = src.relnamespace
     WHERE n.nspname='public' AND con.contype IN ('p','f')
     GROUP BY con.contype, src.relname, tgt.relname, con.conname`);
  const uniq = await db.query(`
    SELECT t.relname AS tbl, array_agg(a.attname::text) AS columns
      FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace
      JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=ANY(i.indkey)
     WHERE n.nspname='public' AND i.indisunique AND NOT i.indisprimary AND i.indpred IS NULL
     GROUP BY t.relname, i.indexrelid`);
  const schema = { columns: {}, pks: {}, fks: [], uniques: {} };
  cols.rows.forEach((c) => { (schema.columns[c.table_name] ||= []).push(c); });
  keys.rows.forEach((k) => {
    if (k.contype === 'p') schema.pks[k.child] = k.columns;
    else k.columns.forEach((column) => schema.fks.push({ child: k.child, column, parent: k.parent }));
  });
  uniq.rows.forEach((u) => { if (u.columns.length === 1) (schema.uniques[u.tbl] ||= []).push(u.columns[0]); });
  return schema;
}

const typeOf = (c) => {
  const t = c.data_type;
  if (t === 'integer') return 'INT';
  if (t === 'character varying') return c.character_maximum_length ? `VARCHAR(${c.character_maximum_length})` : 'VARCHAR';
  if (t === 'character') return `CHAR(${c.character_maximum_length})`;
  if (t === 'numeric') return c.numeric_precision ? `DECIMAL(${c.numeric_precision},${c.numeric_scale})` : 'DECIMAL';
  if (t.startsWith('timestamp')) return 'TIMESTAMP';
  if (t.startsWith('time')) return 'TIME';
  return t.toUpperCase();
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A staff column: who recorded or approved something. Drawn as "-> users", not as a line. */
const isStaff = (f) => f.parent === 'users' && f.column !== 'user_id';

function layout(schema) {
  const inLayout = LAYOUT.flat();
  const missing = Object.keys(schema.columns).filter((t) => !inLayout.includes(t));
  const extra = inLayout.filter((t) => !schema.columns[t]);
  if (missing.length || extra.length) throw new Error(`Layout does not match the database. Missing: ${missing}. Unknown: ${extra}.`);

  const tables = {};
  LAYOUT.forEach((column, ci) => {
    const built = column.map((name) => {
      const cols = schema.columns[name];
      const pk = schema.pks[name] || [];
      const fks = schema.fks.filter((f) => f.child === name);
      const uq = schema.uniques[name] || [];
      // Every key column, then up to two more that say what the row is: the paper's figure showed
      // users by their names and tests by name and price, not by their timestamps.
      const keyed = (c) => pk.includes(c.column_name) || fks.some((f) => f.column === c.column_name) || uq.includes(c.column_name);
      const plain = cols.filter((c) => !keyed(c) && !/(_at|_date)$/.test(c.column_name) && c.data_type !== 'boolean').slice(0, 2);
      const rows = cols.filter((c) => keyed(c) || plain.includes(c)).map((c) => {
        const fk = fks.find((f) => f.column === c.column_name);
        return {
          name: c.column_name,
          pk: pk.includes(c.column_name),
          fk: Boolean(fk),
          staff: Boolean(fk && isStaff(fk)),
          req: c.is_nullable === 'NO',
          type: typeOf(c),
        };
      });
      return { name, rows, h: HEAD + rows.length * ROW + 6 + FOOT, column: ci };
    });
    const used = built.reduce((s, t) => s + t.h, 0);
    const gap = (TARGET_H - used) / Math.max(1, built.length - 1);
    if (gap < 18) throw new Error(`Column ${ci} is too full: gap ${gap.toFixed(1)}`);
    let y = MARGIN;
    built.forEach((t) => {
      t.x = MARGIN + ci * (TW + CORRIDOR);
      t.y = Math.round(y);
      y += t.h + gap;
      tables[t.name] = t;
    });
  });
  return tables;
}

const rowY = (t, name) => {
  const i = t.rows.findIndex((r) => r.name === name);
  return t.y + HEAD + (Math.max(i, 0) + 0.5) * ROW + 3;
};

// The overview's router (buildErdOverview.cjs), on this figure's columns.
function route(schema, tables) {
  const corridorX = (i) => MARGIN + TW + i * (TW + CORRIDOR);
  const tracks = {};
  const trackFor = (corridor, parent) => {
    const list = (tracks[corridor] ||= []);
    if (!list.includes(parent)) list.push(parent);
    const k = list.indexOf(parent);
    const step = 7, mid = CORRIDOR / 2;
    const off = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * step;
    if (Math.abs(off) > mid - 14) throw new Error(`Corridor ${corridor} is out of tracks at ${parent}`);
    return corridorX(corridor) + mid + off;
  };
  const fks = schema.fks.filter((f) => !isStaff(f))
    .sort((a, b) => (a.parent === 'users' ? -1 : 0) - (b.parent === 'users' ? -1 : 0));
  const boxes = Object.values(tables);
  const freeY = (columns, near) => {
    const blocked = columns.flatMap((c) => boxes.filter((t) => t.column === c).map((t) => [t.y - 8, t.y + t.h + 8]));
    const candidates = [];
    for (let y = MARGIN; y < MARGIN + TARGET_H; y += 3) {
      if (!blocked.some(([a, b]) => y > a && y < b)) candidates.push(y);
    }
    if (!candidates.length) throw new Error(`No clear row across columns ${columns}`);
    return candidates.sort((a, b) => Math.abs(a - near) - Math.abs(b - near));
  };
  const bands = {};
  const usedY = [];
  return fks.map((f) => {
    const c = tables[f.child], p = tables[f.parent];
    const yc = rowY(c, f.column);
    const yp = rowY(p, (schema.pks[f.parent] || [])[0]);
    const pkCols = schema.pks[f.child] || [];
    const identifying = pkCols.includes(f.column);
    const unique = (schema.uniques[f.child] || []).includes(f.column) || (pkCols.length === 1 && pkCols[0] === f.column);
    const required = (schema.columns[f.child].find((col) => col.column_name === f.column) || {}).is_nullable === 'NO';
    let pts;
    if (c.column === p.column) {
      const last = c.column === LAYOUT.length - 1;
      const cor = last ? c.column - 1 : c.column;
      const side = last ? c.x : c.x + TW;
      const tx = trackFor(cor, f.parent);
      pts = [[side, yc], [tx, yc], [tx, yp], [side, yp]];
    } else {
      const right = p.column > c.column;
      const near = right ? c.column : c.column - 1;
      const far = right ? p.column - 1 : p.column;
      const cx = right ? c.x + TW : c.x;
      const px = right ? p.x : p.x + TW;
      if (near === far) {
        const tx = trackFor(near, f.parent);
        pts = [[cx, yc], [tx, yc], [tx, yp], [px, yp]];
      } else {
        const between = [];
        for (let k = Math.min(c.column, p.column) + 1; k < Math.max(c.column, p.column); k += 1) between.push(k);
        const t1 = trackFor(near, f.parent), t2 = trackFor(far, f.parent);
        const key = `${f.parent}|${near}|${far}`;
        if (bands[key] === undefined) {
          const y = freeY(between, (yc + yp) / 2).find((v) => !usedY.some((u) => Math.abs(u - v) < 6));
          if (y === undefined) throw new Error(`No free row for ${key}`);
          usedY.push(y);
          bands[key] = y;
        }
        const by = bands[key];
        pts = [[cx, yc], [t1, yc], [t1, by], [t2, by], [t2, yp], [px, yp]];
      }
    }
    return { ...f, pts, identifying, unique, required,
      childSide: pts[1][0] > pts[0][0] ? 1 : -1, parentSide: pts[pts.length - 2][0] > pts[pts.length - 1][0] ? 1 : -1 };
  });
}

function checkLines(edges, tables) {
  const problems = [];
  edges.forEach((e) => {
    for (let i = 0; i + 1 < e.pts.length; i += 1) {
      const [x1, y1] = e.pts[i], [x2, y2] = e.pts[i + 1];
      Object.values(tables).forEach((t) => {
        const ax = t.x + 1, bx = t.x + TW - 1, ay = t.y + 1, by = t.y + t.h - 1;
        if (Math.max(x1, x2) > ax && Math.min(x1, x2) < bx && Math.max(y1, y2) > ay && Math.min(y1, y2) < by) {
          problems.push(`${e.child}.${e.column} -> ${e.parent} passes through ${t.name}`);
        }
      });
    }
  });
  return problems;
}

// ── Drawing, in the Workbench look ──────────────────────────────────────────────────────────────
function draw(tables, edges) {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Tahoma, Verdana, Arial, sans-serif">`,
    `<defs>
      <pattern id="grid" width="14" height="14" patternUnits="userSpaceOnUse"><path d="M14 0H0V14" fill="none" stroke="#e7ebf0" stroke-width="0.7"/></pattern>
      <linearGradient id="head" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a9d2f3"/><stop offset="1" stop-color="#5f9fd8"/></linearGradient>
      <linearGradient id="foot" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d4d8dd"/><stop offset="1" stop-color="#b6bcc4"/></linearGradient>
    </defs>`,
    `<rect width="${W}" height="${H}" fill="#ffffff"/><rect width="${W}" height="${H}" fill="url(#grid)"/>`];
  const INK = '#2b2b2b';
  const line = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${INK}" stroke-width="1.05"/>`;
  const crow = (x, y, s) => line(x, y - 4.5, x + s * 9, y) + line(x, y + 4.5, x + s * 9, y);
  const bar = (x, y) => line(x, y - 4.5, x, y + 4.5);
  const ring = (x, y) => `<circle cx="${x}" cy="${y}" r="3" fill="#ffffff" stroke="${INK}" stroke-width="1.05"/>`;

  edges.forEach((e) => {
    out.push(`<polyline fill="none" stroke="${INK}" stroke-width="1.05"${e.identifying ? '' : ' stroke-dasharray="6 4"'} points="${e.pts.map((p) => p.join(',')).join(' ')}"/>`);
    const [x0, y0] = e.pts[0];
    const [xn, yn] = e.pts[e.pts.length - 1];
    const cs = e.childSide, ps = e.parentSide;
    out.push(e.unique ? bar(x0 + cs * 6, y0) + bar(x0 + cs * 10, y0) : crow(x0, y0, cs) + bar(x0 + cs * 12, y0));
    out.push(e.required ? bar(xn + ps * 6, yn) + bar(xn + ps * 10, yn) : bar(xn + ps * 6, yn) + ring(xn + ps * 13, yn));
  });

  const key = (x, y) => `<g fill="#e8a915" stroke="#a47400" stroke-width="0.6"><circle cx="${x}" cy="${y - 2}" r="2.6"/><rect x="${x - 0.9}" y="${y}" width="1.8" height="4.6"/><rect x="${x}" y="${y + 2.6}" width="2" height="1.2"/></g>`;
  const diamond = (x, y, fill, filled) => `<path d="M${x} ${y - 3.8}L${x + 3.8} ${y}L${x} ${y + 3.8}L${x - 3.8} ${y}Z" fill="${filled ? fill : '#ffffff'}" stroke="${fill}" stroke-width="1.1"/>`;
  const tableIcon = (x, y) => `<g stroke="#2c4a66" stroke-width="0.7" fill="#ffffff"><rect x="${x}" y="${y}" width="11" height="9"/><line x1="${x}" y1="${y + 3}" x2="${x + 11}" y2="${y + 3}"/><line x1="${x}" y1="${y + 6}" x2="${x + 11}" y2="${y + 6}"/><line x1="${x + 4}" y1="${y + 3}" x2="${x + 4}" y2="${y + 9}"/></g>`;

  Object.values(tables).forEach((t) => {
    out.push(`<rect x="${t.x + 2}" y="${t.y + 2}" width="${TW}" height="${t.h}" rx="3" fill="#9fb3c8" opacity="0.35"/>`);
    out.push(`<rect x="${t.x}" y="${t.y}" width="${TW}" height="${t.h}" rx="3" fill="#ffffff" stroke="#5f9fd8" stroke-width="1.2"/>`);
    out.push(`<path d="M${t.x + 3} ${t.y}h${TW - 6}a3 3 0 0 1 3 3v${HEAD - 3}h${-TW}v${-(HEAD - 3)}a3 3 0 0 1 3 -3z" fill="url(#head)" stroke="#4a8cc8" stroke-width="1"/>`);
    out.push(tableIcon(t.x + 7, t.y + 6.5));
    out.push(`<text x="${t.x + 24}" y="${t.y + 15}" font-size="10.5" font-weight="700" fill="#0f2235">${esc(t.name)}</text>`);
    out.push(`<path d="M${t.x + TW - 15} ${t.y + 9}h7l-3.5 4.5z" fill="#1f3a55"/>`);
    t.rows.forEach((r, i) => {
      const y = t.y + HEAD + i * ROW + 3 + ROW / 2;
      if (r.pk) out.push(key(t.x + 10, y - 1));
      else if (r.fk) out.push(diamond(t.x + 10, y, '#d23f3f', r.req));
      else out.push(diamond(t.x + 10, y, '#27a3b5', r.req));
      out.push(`<text x="${t.x + 21}" y="${y + 3.4}" font-size="9.6" fill="#111111">${esc(r.name)} ${esc(r.type)}${r.staff ? '<tspan font-style="italic"> &#8594; users</tspan>' : ''}</text>`);
    });
    const fy = t.y + t.h - FOOT;
    out.push(`<path d="M${t.x} ${fy}h${TW}v${FOOT - 3}a3 3 0 0 1 -3 3h${-(TW - 6)}a3 3 0 0 1 -3 -3z" fill="url(#foot)"/>`);
    out.push(`<text x="${t.x + 8}" y="${fy + 10}" font-size="8.4" fill="#ffffff">Indexes</text>`);
    out.push(`<path d="M${t.x + TW - 12} ${fy + 4}l4 3l-4 3z" fill="#3b3b3b"/>`);
  });
  out.push('</svg>');
  return out.join('\n');
}

(async () => {
  const schema = await readSchema();
  const tables = layout(schema);
  const edges = route(schema, tables);
  const problems = checkLines(edges, tables);
  problems.forEach((p) => console.log(`CROSSING ${p}`));
  const text = draw(tables, edges);
  const scale = Math.floor(Math.sqrt(MAX_PIXELS / (W * H)) * 100) / 100;
  const { chromium } = require(path.join(ROOT, 'frontend', 'node_modules', 'playwright'));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: scale });
  await page.setContent(`<!doctype html><html><body style="margin:0">${text}</body></html>`);
  await page.screenshot({ path: path.join(__dirname, 'png', 'erd-figure-35.png') });
  await browser.close();
  console.log(`${Object.keys(tables).length} tables, ${edges.length} lines, ${problems.length} through a table, `
    + `${W}x${H} at ${scale}x = ${Math.round(W * scale)}x${Math.round(H * scale)}`);
  process.exit(problems.length ? 1 : 0);
})().catch((e) => { console.error(e.message); process.exit(1); });
