// Campaigns: a level above products. A campaign (e.g. "Veggie Deli") has its own public page /boutique/<slug>, its own
// catalogue and its own orders. A campaign has delivery dates; orders are taken for the next one, until `lead_days` days
// before it. With no delivery ahead, or a next delivery closer than that, the shop stays visible but cannot take orders.
const db = require('./db');
const { parseEuros } = require('./catalog');

const slugify = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'campagne';

function uniqueSlug(base, exceptId = null) {
  let slug = base, n = 2;
  while (db.prepare('SELECT id FROM campaigns WHERE slug = ? AND id IS NOT ?').get(slug, exceptId)) slug = `${base.slice(0, 55)}-${n++}`;
  return slug;
}

// ---- delivery dates and the open/closed state they imply (all dates are YYYY-MM-DD, days counted in Paris time)
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s) => DATE_RE.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const parisToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(now);
const dayNumber = (s) => Math.round(Date.parse(s + 'T00:00:00Z') / 864e5);
const addDays = (s, n) => new Date((dayNumber(s) + n) * 864e5).toISOString().slice(0, 10);
const deliveries = (campaignId) => db.prepare('SELECT date FROM deliveries WHERE campaign_id = ? ORDER BY date').all(campaignId).map((r) => r.date);

// The campaign's minimum (a weight, a volume or an amount) against what has been paid for the next delivery:
// { kind: 'weight' | 'volume' | 'money', value, current, reached } (grams / millilitres / cents), or null without a minimum (0)
const MEASURE_COLUMN = { weight: 'grams', volume: 'ml' };
function threshold(c, next) {
  if (!next || !c.min_kind || !(c.min_value > 0)) return null;
  const current = c.min_kind === 'money'
    ? db.prepare("SELECT COALESCE(SUM(total_cents), 0) AS n FROM orders WHERE campaign_id = ? AND status = 'paid' AND delivery_date = ?").get(c.id, next).n
    : db.prepare(`SELECT COALESCE(SUM(oi.qty * oi.${MEASURE_COLUMN[c.min_kind] || 'grams'}), 0) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.campaign_id = ? AND o.status = 'paid' AND o.delivery_date = ?`).get(c.id, next).n;
  return { kind: c.min_kind, value: c.min_value, current, reached: current >= c.min_value };
}

// { open, reason: 'none' | 'late' | null, next, deadline, dates, threshold }
// next = next delivery (today counts), deadline = last day to order for it
function shopState(c, now = new Date()) {
  const today = parisToday(now), dates = deliveries(c.id), lead = Number(c.lead_days) || 0;
  const next = dates.find((d) => d >= today) || null;
  if (!next) return { open: false, reason: 'none', next: null, deadline: null, dates, threshold: null };
  const deadline = addDays(next, -lead), open = dayNumber(next) - dayNumber(today) >= lead;
  return { open, reason: open ? null : 'late', next, deadline, dates, threshold: threshold(c, next) };
}

const list = () => db.prepare(`SELECT c.*,
  (SELECT COUNT(*) FROM products p WHERE p.campaign_id = c.id) AS products,
  (SELECT COUNT(*) FROM orders o WHERE o.campaign_id = c.id) AS orders,
  (SELECT COUNT(*) FROM orders o WHERE o.campaign_id = c.id AND o.status = 'paid') AS paid_orders,
  (SELECT COALESCE(SUM(o.total_cents), 0) FROM orders o WHERE o.campaign_id = c.id AND o.status = 'paid') AS paid_cents
  FROM campaigns c ORDER BY c.id`).all().map((c) => ({ ...c, state: shopState(c) }));
// The campaign's checkout options: [{ title, description }] (what the customer picks one of before paying), and their question
const optionsOf = (c) => { try { const a = JSON.parse(c.options_json || '[]'); return Array.isArray(a) ? a.filter((o) => o && o.title) : []; } catch { return []; } };
const DEFAULT_QUESTION = 'Votre choix';
const optionsQuestion = (c) => c.options_title || DEFAULT_QUESTION;
// rows typed in the admin form: empty rows are dropped; a title is needed, and must be unique, for every other row
function checkOptions(rows) {
  const out = [], seen = new Set();
  for (const r of rows || []) {
    const title = String(r.title ?? '').trim(), description = String(r.description ?? '').trim();
    if (!title && !description) continue;
    if (!title) return { error: 'Chaque option du paiement doit avoir un titre.' };
    if (title.length > 80) return { error: `Option « ${title.slice(0, 20)}… » : titre trop long (80 caractères maximum).` };
    if (description.length > 300) return { error: `Option « ${title} » : description trop longue (300 caractères maximum).` };
    if (seen.has(title.toLowerCase())) return { error: `L’option « ${title} » existe deux fois.` };
    seen.add(title.toLowerCase()); out.push({ title, description });
  }
  if (out.length > 100) return { error: 'Trop d’options (100 maximum).' };
  return { options: out };
}
const byId = (id) => db.prepare('SELECT * FROM campaigns WHERE id = ?').get(Number(id) || 0);
const bySlug = (slug) => db.prepare('SELECT * FROM campaigns WHERE slug = ?').get(String(slug));

function check({ name }) {
  const n = String(name ?? '').trim();
  if (!n) return { error: 'Le nom de la campagne est obligatoire.' };
  if (n.length > 80) return { error: 'Nom trop long (80 caractères maximum).' };
  return { name: n };
}

// Copies every product (with variants, sizes, picture, link, description) from one campaign to another.
function copyCatalog(fromId, toId) {
  const nv = db.prepare('INSERT INTO variants (product_id, name, sort, active) VALUES (?,?,?,?)');
  const ns = db.prepare('INSERT INTO sizes (product_id, label, name, grams, ml, units, cost_e4, price_cents, sort, active) VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (const p of db.prepare('SELECT * FROM products WHERE campaign_id = ? ORDER BY sort, id').all(fromId)) {
    const pid = Number(db.prepare('INSERT INTO products (campaign_id, name, sort, active, vat_bp, image_url, info_url, description) VALUES (?,?,?,?,?,?,?,?)')
      .run(toId, p.name, p.sort, p.active, p.vat_bp, p.image_url, p.info_url, p.description).lastInsertRowid);
    for (const v of db.prepare('SELECT * FROM variants WHERE product_id = ? ORDER BY sort, id').all(p.id)) nv.run(pid, v.name, v.sort, v.active);
    for (const s of db.prepare('SELECT * FROM sizes WHERE product_id = ? ORDER BY sort, id').all(p.id)) ns.run(pid, s.label, s.name, s.grams, s.ml, s.units, s.cost_e4, s.price_cents, s.sort, s.active);
  }
}

function create(input) {
  const c = check(input);
  if (c.error) return c;
  const copyFrom = input.copyFrom ? byId(input.copyFrom) : null;
  if (input.copyFrom && !copyFrom) return { error: 'La campagne à copier n’existe pas.' };
  db.exec('BEGIN');
  try {
    // a duplicate keeps the description, order lead time and minimum of the original, but no delivery dates
    const id = Number(db.prepare('INSERT INTO campaigns (name, slug, header_html, lead_days, min_kind, min_value, margin_bp, vat_bp, options_title, options_json) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(c.name, uniqueSlug(slugify(c.name)), copyFrom ? copyFrom.header_html : '', copyFrom ? copyFrom.lead_days : 0, copyFrom ? copyFrom.min_kind : '', copyFrom ? copyFrom.min_value : 0, copyFrom ? copyFrom.margin_bp : 0, copyFrom ? copyFrom.vat_bp : 550, copyFrom ? copyFrom.options_title : '', copyFrom ? copyFrom.options_json : '[]').lastInsertRowid);
    if (copyFrom) copyCatalog(copyFrom.id, id);
    db.exec('COMMIT');
    return { id };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function update(id, input) {
  const cur = byId(id);
  if (!cur) return { error: 'Campagne introuvable.' };
  const c = check(input);
  if (c.error) return c;
  // The page address comes from the name ("Noël 2026" -> noel-2026); it only changes when the name does.
  const slug = c.name === cur.name ? cur.slug : uniqueSlug(slugify(c.name), cur.id);
  // delivery dates: any number, blanks ignored, duplicates merged
  const dates = [...new Set((input.dates || []).map((d) => String(d).trim()).filter(Boolean))].sort();
  const badDate = dates.find((d) => !validDate(d));
  if (badDate) return { error: `Date de livraison invalide : « ${badDate} ».` };
  if (dates.length > 60) return { error: 'Trop de dates de livraison (60 maximum).' };
  const leadText = String(input.lead_days ?? '').trim();
  const lead = leadText === '' ? cur.lead_days : Number(leadText);
  if (!Number.isInteger(lead) || lead < 0 || lead > 365) return { error: 'Le délai maximum de commande doit être un nombre entier de jours (0 à 365).' };
  // header_html: raw HTML written by an admin, shown on the public shop page. null/undefined = leave unchanged.
  const header = input.header_html == null ? cur.header_html : String(input.header_html).trim();
  if (header.length > 20000) return { error: 'En-tête HTML trop long (20 000 caractères maximum).' };
  // minimum to reach for a delivery: a weight (kg), a volume (L) or an amount (€); 0 or empty = no minimum, no field at all = unchanged
  let minKind = cur.min_kind, minValue = cur.min_value;
  if (input.min_value != null) {
    const raw = String(input.min_value).trim().replace(',', '.');
    const unit = input.min_unit === 'eur' ? 'money' : input.min_unit === 'L' ? 'volume' : 'weight';
    if (unit === 'money') minValue = raw === '' ? 0 : parseEuros(raw);
    else { const n = raw === '' ? 0 : /^\d{1,6}(\.\d{1,3})?$/.test(raw) ? Number(raw) : NaN; minValue = Math.round(n * 1000); }   // kg -> g, L -> mL
    if (minValue === 0) minKind = '';
    else if (minValue > 0 && minValue <= 1e9) minKind = unit;
    else return { error: 'Le seuil minimum doit être un nombre positif (ex. 50 kg, 20 L ou 500 €), ou 0 pour aucun seuil.' };
  }
  // options asked at checkout (a list of { title, description } and the question above it); no field at all = unchanged
  let optionsTitle = cur.options_title, optionsJson = cur.options_json;
  if (input.options != null) {
    const o = checkOptions(input.options); if (o.error) return o;
    optionsJson = JSON.stringify(o.options);
  }
  if (input.options_title != null) {
    optionsTitle = String(input.options_title).trim();
    if (optionsTitle.length > 80) return { error: 'Question des options : 80 caractères maximum.' };
  }
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE campaigns SET name = ?, slug = ?, header_html = ?, lead_days = ?, min_kind = ?, min_value = ?, options_title = ?, options_json = ? WHERE id = ?').run(c.name, slug, header, lead, minKind, minValue, optionsTitle, optionsJson, cur.id);
    if (input.dates) {                                   // no dates field at all = leave the dates as they are
      db.prepare('DELETE FROM deliveries WHERE campaign_id = ?').run(cur.id);
      for (const d of dates) db.prepare('INSERT INTO deliveries (campaign_id, date) VALUES (?, ?)').run(cur.id, d);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}

// A campaign that has orders can only be closed, never deleted (its sales history must stay).
function remove(id) {
  const cur = byId(id);
  if (!cur) return { error: 'Campagne introuvable.' };
  if (db.prepare('SELECT COUNT(*) AS n FROM orders WHERE campaign_id = ?').get(cur.id).n)
    return { error: `« ${cur.name} » a des commandes : elle ne peut pas être supprimée.` };
  db.prepare('DELETE FROM campaigns WHERE id = ?').run(cur.id);
  return { ok: true, name: cur.name };
}

module.exports = { list, byId, bySlug, create, update, remove, shopState, optionsOf, optionsQuestion };
