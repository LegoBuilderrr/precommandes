// Prices: purchase price HT + margin + VAT -> selling price TTC, set on the Produits page (server + jsdom, test server on :8444)
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const { JSDOM } = require('jsdom');
const fs = require('fs'), path = require('path');
const pricing = require('../src/pricing');
const B = 'https://localhost:8444';
const assert = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-products.js'), 'utf8');
const form = (o) => new URLSearchParams(o).toString();
const post = (u, body, type = 'application/x-www-form-urlencoded') => fetch(B + u, { method: 'POST', headers: { 'Content-Type': type }, body, redirect: 'manual' });
(async () => {
  const { DatabaseSync } = require('node:sqlite'); const sdb = new DatabaseSync('/tmp/t4.db');

  // ---- the computation itself
  assert(pricing.priceCents(100000, 2000, 550) === 1266 && pricing.priceCents(100000, 0, 550) === 1055 && pricing.priceCents(100000, 2000, 2000) === 1440 && pricing.priceCents(0, 2000, 550) === 0, '10 € HT: +20 % +5,5 % = 12,66 € ; no margin = 10,55 € ; 20 % VAT = 14,40 € ; free stays free');
  let bad = 0; for (const [m, v] of [[0, 550], [0, 2000], [1500, 550], [3333, 1000], [2000, 0]]) for (let c = 0; c <= 30000; c++) if (pricing.priceCents(pricing.costE4FromPrice(c, m, v), m, v) !== c) bad++;
  assert(bad === 0, 'a selling price turned into a purchase price HT and back never moves by a cent (150 000 cases)');
  assert(pricing.parseCost('12,5') === 125000 && pricing.parseCost('11,3744') === 113744 && Number.isNaN(pricing.parseCost('x')) && Number.isNaN(pricing.parseCost('1,23456')) && pricing.fmtCost(125000) === '12,50' && pricing.fmtCost(113744) === '11,3744', 'HT parsed and shown with two decimals, more only when needed');

  // ---- saving: margin and VAT travel with the catalogue
  let r = await post('/admin/campagnes/creer', form({ name: 'Épicerie' })); const cid = Number(/c=(\d+)/.exec(r.headers.get('location'))[1]);
  const camp = () => sdb.prepare('select margin_bp m, vat_bp v from campaigns where id=?').get(cid);
  assert(camp().m === 0 && camp().v === 550, 'a new campaign starts at 0 % margin and 5,5 % VAT');
  const prod = (name, sizes, vat) => ({ name, active: true, description: '', image_url: '', info_url: '', variants: [], ...(vat !== undefined ? { vat_bp: vat } : {}), sizes });
  const save = async (body) => { const x = await post(`/admin/api/catalogue?c=${cid}`, JSON.stringify(body), 'application/json'); return { status: x.status, j: await x.json() }; };
  const rows = () => sdb.prepare('select p.name pn, p.vat_bp pv, s.label, s.cost_e4 c, s.price_cents p from sizes s join products p on p.id=s.product_id where p.campaign_id=? order by p.sort, s.sort').all(cid);
  let o = await save({ margin: '20', vat: '550', products: [prod('Lentilles', [{ unit: 'g', amount: '500', cost: '10', active: true }]), prod('Boule à thé', [{ unit: 'unit', amount: '1', cost: '2,5', active: true }], '2000')] });
  assert(o.status === 200 && o.j.ok && o.j.margin_bp === 2000 && o.j.vat_bp === 550 && camp().m === 2000, 'margin 20 % and VAT 5,5 % are saved with the products');
  assert(rows()[0].c === 100000 && rows()[0].p === 1266, '10 € HT +20 % +5,5 % -> 12,66 € TTC stored as the selling price (' + rows()[0].p + ')');
  assert(rows()[1].pv === 2000 && rows()[1].p === 360, 'a product with its own 20 % VAT: 2,50 € HT -> 3,60 € TTC (' + rows()[1].p + ')');
  assert(o.j.tree[0].sizes[0].cost === '10,00' && o.j.tree[1].vat_bp === 2000 && o.j.tree[0].vat_bp === null, 'the returned tree has the HT price and the product VAT (null = campaign rate)');
  let html = await (await fetch(B + `/boutique/epicerie`)).text();
  assert(html.includes('12,66 €') && html.includes('3,60 €'), 'the shop shows the TTC prices');
  // changing the margin or the VAT reprices everything
  o = await save({ margin: '0', vat: '1000', products: o.j.tree.map((p) => prod(p.name, p.sizes.map((s) => ({ id: s.id, unit: s.units ? 'unit' : 'g', amount: s.units ? '1' : '500', cost: s.cost, active: true })), p.vat_bp === null ? '' : String(p.vat_bp))).map((p, i) => ({ ...p, id: o.j.tree[i].id })) });
  assert(o.status === 200 && rows()[0].p === 1100 && rows()[1].p === 300 && camp().m === 0 && camp().v === 1000, 'margin 0 and VAT 10 %: 10 € HT -> 11,00 €; the product with its own 20 % -> 2,50 € HT x 1,20 = 3,00 € (' + rows().map((x) => x.p).join() + ')');
  // an older client that sends a plain list and a selling price keeps working (rates unchanged, price kept to the cent)
  o = await save([prod('Riz', [{ unit: 'kg', amount: '1', price: '3,47', active: true }])]);
  assert(o.status === 200 && rows()[0].p === 347 && camp().v === 1000 && camp().m === 0, 'a plain list with `price` keeps the price and the campaign rates (' + rows()[0].p + ')');
  for (const [body, why] of [[{ margin: 'abc', vat: '550', products: [] }, 'margin not a number'], [{ margin: '-5', vat: '550', products: [] }, 'negative margin'], [{ margin: '20', vat: '700', products: [] }, 'unknown VAT rate'],
    [{ margin: '20', vat: '550', products: [prod('X', [{ unit: 'g', amount: '1', cost: 'abc', active: true }])] }, 'HT price not a number'], [{ margin: '20', vat: '550', products: [prod('X', [{ unit: 'g', amount: '1', cost: '1', active: true }], '700')] }, 'unknown product VAT']]) {
    const before = JSON.stringify(rows()); o = await save(body); assert(o.status === 400 && JSON.stringify(rows()) === before, `refused (${why}) and nothing changed`);
  }

  // ---- the campaign form no longer has them; a duplicate keeps them
  html = await (await fetch(B + '/admin')).text(); assert(!/name="margin"|name="vat"/.test(html) && !html.includes('Prix de vente'), 'campaign settings: no margin / VAT fields any more');
  o = await save({ margin: '25', vat: '550', products: [prod('Lentilles', [{ unit: 'g', amount: '500', cost: '10', active: true }]), prod('Boule à thé', [{ unit: 'unit', amount: '1', cost: '2,5', active: true }], '2000')] });
  r = await post('/admin/campagnes/creer', form({ name: 'Épicerie bis', copyFrom: String(cid) })); const cid2 = Number(/c=(\d+)/.exec(r.headers.get('location'))[1]);
  const c2 = sdb.prepare('select margin_bp m, vat_bp v from campaigns where id=?').get(cid2), r2 = sdb.prepare('select p.vat_bp pv, s.cost_e4 c, s.price_cents pc from sizes s join products p on p.id=s.product_id where p.campaign_id=? order by p.sort').all(cid2);
  assert(c2.m === 2500 && c2.v === 550 && r2.map((x) => x.c).join() === '100000,25000' && r2.map((x) => x.pv).join() === ',2000' && r2.map((x) => x.pc).join() === rows().map((x) => x.p).join(), 'duplicating a campaign copies margin, VAT, HT prices and product VAT');

  // ---- the editor: a Prix de vente bar, HT field + TTC next to it
  html = await (await fetch(B + `/admin/produits?c=${cid}`)).text();
  const dom = new JSDOM(html, { url: B + '/admin/produits', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, d = w.document; const $ = (s, rt = d) => rt.querySelector(s), $$ = (s, rt = d) => [...rt.querySelectorAll(s)];
  w.fetch = (u, op) => fetch(B + u, op); w.confirm = () => true;
  const errors = []; w.addEventListener('error', (e) => errors.push(e.message)); w.eval(js);
  const type = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); };
  assert(!errors.length, 'editor runs without errors ' + errors.join());
  const bar = $('.pricebar');
  assert(bar && /Prix de vente/.test(bar.textContent) && $('input', bar).value === '25' && $('select', bar).value === '550' && $$('option', bar).map((x) => x.value).join() === '0,550,1000,2000', 'the Produits page has a Prix de vente bar: margin 25 %, VAT 5,5 %, four VAT rates');
  const cards = $$('.pcard'); cards.forEach((c) => $('.phead .ibtn[title="Déplier"]', c).click());
  const ttc = () => $$('.pcard').map((c) => $('.sttc', c).textContent);
  const first = ttc(); assert(first[0] === '13,19 € TTC' && first[1] === '3,75 € TTC', 'TTC shown next to each HT price: 10 € HT +25 % +5,5 % = 13,19 € ; 2,50 € HT +25 % +20 % = 3,75 € (' + first.join(' | ') + ')');
  assert($$('.scost')[0].value === '10,00' && $('.eurht') && !$('.sprice'), 'the price field is the purchase price HT');
  assert($$('.vatsel')[0].value === '' && $$('.vatsel')[1].value === '2000' && /Taux par défaut \(5,5 %\)/.test($$('.vatsel')[0].textContent), 'each product can pick its VAT: “Taux par défaut (5,5 %)” unless set');
  type($('input', bar), '30'); assert(ttc().join('|') === '13,72 € TTC|3,90 € TTC', 'typing a margin of 30 % updates every TTC at once (' + ttc().join(' | ') + ')');
  assert($('#save') && !$('#save').disabled, 'changing the margin enables Enregistrer');
  type($$('.scost')[0], '20'); assert(ttc()[0] === '27,43 € TTC', 'typing an HT price updates its TTC: 20 € -> 27,43 € (' + ttc()[0] + ')');
  const sel = $('select', bar); sel.value = '1000'; sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert(ttc().join('|') === '28,60 € TTC|3,90 € TTC', 'default VAT 10 %: the product on the default rate follows, the one with its own 20 % does not (' + ttc().join(' | ') + ')');
  const ps = $$('.vatsel')[0]; ps.value = '2000'; ps.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert(ttc()[0] === '31,20 € TTC', 'a product set to 20 %: 20 € HT +30 % +20 % = 31,20 € (' + ttc()[0] + ')');
  $('#save').click(); for (let i = 0; i < 30 && $('#status').textContent !== 'Enregistré ✓'; i++) await new Promise((x) => setTimeout(x, 100));
  assert($('#status').textContent === 'Enregistré ✓' && camp().m === 3000 && camp().v === 1000 && rows()[0].p === 3120 && rows()[0].pv === 2000 && rows()[0].c === 200000, 'saved: margin 30 %, VAT 10 %, product VAT 20 %, price 31,20 € (' + JSON.stringify(rows()[0]) + ' ' + JSON.stringify(camp()) + ')');
  assert($('.pricebar input').value === '30' && ttc()[0] === '31,20 € TTC', 'after saving the page shows the same values');
  type($('.pricebar input'), 'abc'); assert($('.pricebar input').classList.contains('bad'), 'an invalid margin is flagged');
})();
