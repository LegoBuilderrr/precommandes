// Sales figures for the admin: queries behind the Produits / Clients tabs and the two CSV exports.
const db = require('./db');
const campaigns = require('./campaigns');
const { csv, eur } = require('./http');

// Paid sales of one campaign per product / option / price: unpaid orders must not make a product appear with 0 sold.
const SALES_SQL = `SELECT oi.product, oi.variant, oi.size, MAX(oi.size_name) AS size_name, MAX(oi.grams) AS grams, MAX(oi.ml) AS ml,
  COALESCE(MIN(p.sort), 1e9) AS psort, COALESCE(MIN(vr.sort), 0) AS vsort, COALESCE(MIN(s.sort), 0) AS ssort,
  SUM(oi.qty) AS paid_qty, COALESCE(SUM(oi.qty*oi.grams),0) AS paid_grams, COALESCE(SUM(oi.qty*oi.ml),0) AS paid_ml
  FROM order_items oi JOIN orders o ON o.id = oi.order_id
  LEFT JOIN products p ON p.id = oi.product_id LEFT JOIN variants vr ON vr.id = oi.variant_id LEFT JOIN sizes s ON s.id = oi.size_id
  WHERE o.status = 'paid' AND o.campaign_id = ?
  GROUP BY oi.product, oi.variant, oi.size
  ORDER BY psort, oi.product, vsort, oi.variant, ssort, oi.size`;
const salesByProduct = (campaignId) => db.prepare(SALES_SQL).all(campaignId);

// The totals shown above both tabs: money and weight by order status, for one campaign.
function salesTotals(campaignId) {
  const k = db.prepare(`SELECT
    COALESCE(SUM(CASE WHEN status='paid' THEN total_cents END),0) AS paid_cents, COALESCE(SUM(status='paid'),0) AS paid_orders,
    COALESCE(SUM(CASE WHEN status='refunded' THEN total_cents END),0) AS refunded_cents, COALESCE(SUM(status='refunded'),0) AS refunded_orders
    FROM orders WHERE campaign_id = ?`).get(campaignId);
  return Object.assign(k, db.prepare(`SELECT COALESCE(SUM(oi.qty*oi.grams),0) AS paid_grams, COALESCE(SUM(oi.qty*oi.ml),0) AS paid_ml, COALESCE(SUM(CASE WHEN oi.grams IS NULL AND oi.ml IS NULL THEN oi.qty END),0) AS paid_noweight
    FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.status='paid' AND o.campaign_id = ?`).get(campaignId), { measure: measureOf(campaignId) });
}

// The quantity counter of a campaign: only when all its prices use the same unit (weight, volume, "unité" or the same free text);
// null for a mixed catalogue (adding kilos to bottles would mean nothing).
// { kind: 'weight' | 'volume' | 'unit' | 'text', label, total } (grams, millilitres, units or articles, paid orders only)
function measureOf(campaignId) {
  const sizes = db.prepare('SELECT s.grams, s.ml, s.units, s.label FROM sizes s JOIN products p ON p.id = s.product_id WHERE p.campaign_id = ?').all(campaignId);
  const key = (s) => (s.grams != null ? 'weight' : s.ml != null ? 'volume' : s.units != null ? 'unit' : 'text:' + s.label.trim().toLowerCase());
  const keys = new Set(sizes.map(key));
  if (keys.size !== 1) return null;
  const kind = key(sizes[0]).split(':')[0];
  const sum = (expr, where = '1') => db.prepare(`SELECT COALESCE(SUM(${expr}),0) AS n FROM order_items oi JOIN orders o ON o.id=oi.order_id
    LEFT JOIN sizes s ON s.id = oi.size_id WHERE o.status='paid' AND o.campaign_id = ? AND ${where}`).get(campaignId).n;
  const total = kind === 'weight' ? sum('oi.qty*oi.grams') : kind === 'volume' ? sum('oi.qty*oi.ml')
    : kind === 'unit' ? sum('oi.qty*COALESCE(s.units,1)', 'oi.grams IS NULL AND oi.ml IS NULL') : sum('oi.qty', 'oi.grams IS NULL AND oi.ml IS NULL');
  return { kind, label: sizes[0].label.trim(), total };
}

const paymentsPerDay = (campaignId) => db.prepare(`SELECT date(paid_at) AS day, COUNT(*) AS n, SUM(total_cents) AS cents FROM orders WHERE status='paid' AND campaign_id = ? GROUP BY day ORDER BY day DESC`).all(campaignId);
const ordersOf = (campaignId) => db.prepare('SELECT * FROM orders WHERE campaign_id = ? ORDER BY id DESC').all(campaignId);

// order id -> its lines (all orders: one query instead of one per order)
function itemsByOrder() {
  const m = new Map();
  for (const i of db.prepare('SELECT * FROM order_items ORDER BY id').all()) m.set(i.order_id, [...(m.get(i.order_id) || []), i]);
  return m;
}

// "Poids (g)" is the grams of one unit; a price without weight (sold by the unit, free text) shows its label instead.
// Volumes have their own columns (always in litres), added at the end so the older columns keep their place.
const litres = (ml) => String(ml / 1000).replace('.', ',');
const totalsCsv = (campaignId) => csv([['Produit', 'Option', 'Nom du prix', 'Poids (g)', 'Quantité', 'Poids total (g)', 'Volume (L)', 'Volume total (L)'],
  ...salesByProduct(campaignId).map((r) => [r.product, r.variant, r.size_name, r.grams ?? (r.ml == null ? r.size : ''), r.paid_qty, r.paid_grams, r.ml == null ? '' : litres(r.ml), r.ml == null ? '' : litres(r.paid_ml)])]);

// Paid orders per answer to the campaign's checkout question (e.g. per association): [{ choice_label, choice, orders, cents }]
const salesByChoice = (campaignId) => db.prepare(`SELECT choice_label, choice, COUNT(*) AS orders, SUM(total_cents) AS cents FROM orders
  WHERE status = 'paid' AND campaign_id = ? AND choice <> '' GROUP BY choice_label, choice ORDER BY orders DESC, choice`).all(campaignId);

const STEP_FR = { prepared: 'Préparée', contacted: 'Contactée', collected: 'Retirée' };
// orders never paid (pending, failed) are left out of the file
const ordersCsv = (campaignId) => {
  const camp = campaigns.byId(campaignId), hasOptions = !!camp && campaigns.optionsOf(camp).length > 0;   // the option column only exists for a campaign with options
  const rows = db.prepare(`SELECT o.*, oi.product, oi.variant, oi.size, oi.size_name, oi.qty, oi.unit_cents, oi.grams, oi.ml FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.campaign_id = ? AND o.status NOT IN ('pending', 'failed') ORDER BY o.id, oi.id`).all(campaignId);
  return csv([['Commande', 'Date', 'Statut', 'Prénom', 'Nom', 'Email', 'Commentaire', 'Produit', 'Option', 'Nom du prix', 'Poids (g)', 'Quantité', 'Poids total (g)', 'Prix unitaire (€)', 'Ligne (€)', 'Étape', 'Volume (L)', 'Volume total (L)', ...(hasOptions ? ['Option choisie'] : [])],
    ...rows.map((r) => [r.number ?? '', r.created_at, r.status, r.first_name, r.last_name, r.email, r.comment, r.product, r.variant, r.size_name, r.grams ?? (r.ml == null ? r.size : ''), r.qty, r.grams == null ? '' : r.grams * r.qty, eur(r.unit_cents), eur(r.unit_cents * r.qty), STEP_FR[r.step] || '', r.ml == null ? '' : litres(r.ml), r.ml == null ? '' : litres(r.ml * r.qty), ...(hasOptions ? [r.choice ? `${r.choice_label} : ${r.choice}` : ''] : [])])]);
};

module.exports = { salesByChoice, salesByProduct, salesTotals, paymentsPerDay, ordersOf, itemsByOrder, totalsCsv, ordersCsv };
