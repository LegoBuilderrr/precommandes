// Options asked at checkout (e.g. the association to support): campaign form, shop page, order, admin views (test server on :8444)
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const { JSDOM } = require('jsdom');
const fs = require('fs'), path = require('path');
const B = 'https://localhost:8444';
const assert = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
const form = (pairs) => new URLSearchParams(pairs).toString();
const post = (u, body, type = 'application/x-www-form-urlencoded') => fetch(B + u, { method: 'POST', headers: { 'Content-Type': type }, body, redirect: 'manual' });
const cellsOf = (t) => t.replace(/^﻿/, '').trim().split(/\r?\n/).map((l) => l.split(';').map((c) => c.replace(/^"|"$/g, '')));
(async () => {
  const { DatabaseSync } = require('node:sqlite'); const sdb = new DatabaseSync('/tmp/t4.db');
  const day = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  let r = await post('/admin/campagnes/creer', form({ name: 'Thé solidaire' })); const cid = Number(/c=(\d+)/.exec(r.headers.get('location'))[1]);
  const camp = () => sdb.prepare('select options_title t, options_json j from campaigns where id=?').get(cid);
  const save = (pairs) => post('/admin/campagnes/enregistrer', form([['id', String(cid)], ['name', 'Thé solidaire'], ['lead_days', '0'], ['delivery_date', day], ['min_value', '0'], ['min_unit', 'kg'], ...pairs]));
  const msgOf = (res) => decodeURIComponent(res.headers.get('location') || '');
  const shop = async () => (await fetch(B + '/boutique/the-solidaire')).text();

  // a product to buy
  const prod = { name: 'Earl grey', active: true, description: '', image_url: '', info_url: '', variants: [], sizes: [{ unit: 'g', amount: '50', cost: '6,63', active: true }] };
  r = await post(`/admin/api/catalogue?c=${cid}`, JSON.stringify([prod]), 'application/json'); const sizeId = (await r.json()).tree[0].sizes[0].id;

  // ---- no options: nothing on the shop page, orders work as before; the form only offers a button to add some
  let html = await shop(); assert(!html.includes('class="choices"'), 'no options: no choice on the shop page');
  const cardOf = async () => (await (await fetch(B + '/admin')).text()).split('<section class="card camp">').find((x) => x.includes('Thé solidaire') && !x.includes('bis'));
  let card0 = await cardOf(); assert(card0.includes('showopts') && card0.includes('+ Ajouter des options lors du paiement') && /<fieldset class="optfs" hidden>/.test(card0), 'no options yet: a button to add some, the menu itself is hidden');

  // ---- saving options from the campaign form
  r = await save([['options_title', 'Association à soutenir'], ['option_title', 'Isar’AMAP'], ['option_description', 'Soutenir une AMAP locale <b>bio</b>'], ['option_title', 'Projet Togo'], ['option_description', ''], ['option_title', ''], ['option_description', '']]);
  assert(msgOf(r).includes('Campagne enregistrée') && camp().t === 'Association à soutenir' && JSON.parse(camp().j).length === 2, 'two options saved with their question; the empty row is ignored');
  assert(JSON.stringify(JSON.parse(camp().j)[0]) === JSON.stringify({ title: 'Isar’AMAP', description: 'Soutenir une AMAP locale <b>bio</b>' }), 'each option has a title and a description');
  const before = camp().j;
  for (const [pairs, why] of [[[['option_title', 'A'], ['option_description', ''], ['option_title', 'a'], ['option_description', '']], 'the same title twice'], [[['option_title', ''], ['option_description', 'sans titre']], 'a description without title'],
    [[['option_title', 'x'.repeat(81)], ['option_description', '']], 'a title over 80 characters'], [[['option_title', 'A'], ['option_description', 'y'.repeat(301)]], 'a description over 300 characters']]) {
    r = await save(pairs); assert(!msgOf(r).includes('Campagne enregistrée') && camp().j === before, `refused (${why}), previous options kept`);
  }
  r = await post('/admin/campagnes/enregistrer', form({ id: String(cid), name: 'Thé solidaire', delivery_date: day })); assert(camp().j === before && camp().t === 'Association à soutenir', 'saving without the option fields leaves the options as they are');

  // ---- the campaign form
  card0 = await cardOf(); assert(!card0.includes('showopts') && !/<fieldset class="optfs" hidden>/.test(card0) && !/placeholder="ex\. Association/.test(card0) && !/le client en choisit une/.test(card0), 'with options: the menu is shown directly, no placeholder example, no explanatory sentence');
  html = await (await fetch(B + '/admin')).text();
  assert(html.includes('Options lors du paiement') && html.includes('name="options_title"') && html.includes('value="Association à soutenir"') && (html.match(/name="option_title"/g) || []).length >= 3 && html.includes('+ Ajouter une option'), 'campaign form: question, one row per option plus an empty one, add button');

  // ---- the shop page
  html = await shop();
  assert(/<legend>Association à soutenir \*<\/legend>/.test(html) && (html.match(/type="radio" name="choice"/g) || []).length === 2 && /<input type="radio" name="choice" value="Isar’AMAP" required>/.test(html), 'shop: the question as title, one radio per option, the first one required');
  assert(html.includes('Soutenir une AMAP locale &lt;b&gt;bio&lt;/b&gt;') && !html.includes('<b>bio</b>'), 'descriptions are shown as text (no HTML)');
  assert(html.indexOf('name="comment"') < html.indexOf('class="choices"') && html.indexOf('class="choices"') < html.indexOf('id="recap"'), 'the choice sits in the payment card, after the comment and before the recap');

  // ---- ordering
  const order = (extra = []) => post('/commander', form([['campaign', 'the-solidaire'], ['first_name', 'Lou'], ['last_name', 'Test'], ['email', 'lou@example.org'], [`q_${sizeId}_0`, '2'], ...extra]));
  const n0 = () => sdb.prepare('select count(*) n from orders where campaign_id=?').get(cid).n;
  r = await order(); html = await r.text(); assert(r.status === 400 && html.includes('Merci de choisir une option : Association à soutenir.') && n0() === 0, 'no choice: refused with a message, no order created');
  r = await order([['choice', 'Inconnue']]); assert(r.status === 400 && n0() === 0, 'a choice that is not in the list is refused');
  r = await order([['choice', 'Projet Togo']]);   // HelloAsso is not reachable in the test: the order is stored, then the payment fails
  const o = sdb.prepare('select * from orders where campaign_id=?').get(cid);
  assert(o && o.choice === 'Projet Togo' && o.choice_label === 'Association à soutenir', 'the order keeps the question and the chosen option (' + (o && o.choice) + ')');
  r = await order([['choice', 'Inconnue'], ['first_name', 'Zoé']]); html = await r.text();
  sdb.prepare("update orders set status='paid', number=777, paid_at=datetime('now') where id=?").run(o.id);
  r = await post('/commander', form([['campaign', 'the-solidaire'], ['first_name', 'Lou'], ['last_name', 'Test'], ['email', 'lou@example.org'], [`q_${sizeId}_0`, '1'], ['choice', 'Isar’AMAP']])); 
  html = await r.text(); assert(r.status !== 400 && sdb.prepare("select count(*) n from orders where choice='Isar’AMAP'").get().n === 1, 'a second order with another option');
  sdb.prepare("update orders set status='paid', number=778, paid_at=datetime('now') where choice='Isar’AMAP'").run();
  // the form comes back with the option still ticked after an error
  r = await order([['choice', 'Projet Togo'], ['email', 'pas-un-mail']]); html = await r.text(); assert(r.status === 400 && /value="Projet Togo" checked/.test(html), 'after an error the chosen option is still ticked');

  // ---- admin views
  html = await (await fetch(B + `/admin/commandes?c=${cid}&mode=clients`)).text();
  assert(/Association à soutenir : <b>Projet Togo<\/b>/.test(html) && /Association à soutenir : <b>Isar’AMAP<\/b>/.test(html), 'Clients tab: the option of each order');
  assert(/Association à soutenir \(commandes payées\)/.test(html) && html.includes(`<td>Projet Togo<td class="num">1<td class="num">${(o.total_cents / 100).toFixed(2).replace('.', ',')} €`), 'Clients tab: paid orders and amount per option');
  html = await (await fetch(B + `/admin/commandes?c=${cid}&mode=produits`)).text();
  assert(!/commandes payées\)/.test(html) && !html.includes('Projet Togo') && !html.includes('Association à soutenir'), 'Produits tab: no option anywhere');
  const oc = cellsOf(await (await fetch(B + `/admin/commandes.csv?c=${cid}`)).text());
  assert(oc[0][oc[0].length - 1] === 'Option choisie' && oc.some((l) => l[l.length - 1] === 'Association à soutenir : Projet Togo'), 'commandes.csv: an "Option choisie" column');
  html = await (await fetch(B + `/retour?o=${o.id}`)).text(); assert(html.includes('Association à soutenir') && html.includes('Projet Togo'), 'confirmation page: the chosen option');

  // ---- duplicate keeps the options
  r = await post('/admin/campagnes/creer', form({ name: 'Thé solidaire bis', copyFrom: String(cid) })); const cid2 = Number(/c=(\d+)/.exec(r.headers.get('location'))[1]);
  const c2 = sdb.prepare('select options_title t, options_json j from campaigns where id=?').get(cid2); assert(c2.t === 'Association à soutenir' && c2.j === before, 'duplicating a campaign copies the options');
  // clearing them removes the question from the shop
  r = await save([['options_title', ''], ['option_title', ''], ['option_description', '']]); html = await shop(); assert(camp().j === '[]' && !html.includes('class="choices"'), 'emptying the list removes the choice from the shop');
  html = await (await fetch(B + `/admin/commandes?c=${cid}&mode=clients`)).text(); const csvNo = cellsOf(await (await fetch(B + `/admin/commandes.csv?c=${cid}`)).text());
  assert(!html.includes('Projet Togo') && !/commandes payées\)/.test(html) && !csvNo[0].includes('Option choisie') && csvNo.every((l) => !l.join(';').includes('Projet Togo')), 'a campaign without options: no option in the Clients tab, no table, no CSV column');
  await save([['options_title', 'Association à soutenir'], ['option_title', 'Isar’AMAP'], ['option_description', 'x']]);

  // ---- the button that reveals the menu (campaign without options)
  await post('/admin/campagnes/creer', form({ name: 'Sans options' }));
  const domB = new JSDOM(await (await fetch(B + '/admin')).text(), { url: B + '/admin', runScripts: 'outside-only', pretendToBeVisual: true }); domB.window.eval(read('admin-campaigns.js'));
  const cardB = [...domB.window.document.querySelectorAll('section.camp')].find((x) => x.textContent.includes('Sans options')), fsB = cardB.querySelector('.optfs');
  assert(fsB.hidden && cardB.querySelector('.showopts'), 'a campaign without options: hidden menu and a button');
  cardB.querySelector('.showopts').click(); assert(!fsB.hidden && !cardB.querySelector('.showopts') && domB.window.document.activeElement === fsB.querySelector('input'), 'clicking the button shows the menu (and removes the button)');

  // ---- the campaign form's add / remove buttons
  const dom = new JSDOM(await (await fetch(B + '/admin')).text(), { url: B + '/admin', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, d = w.document; w.eval(read('admin-campaigns.js'));
  const card = [...d.querySelectorAll('section.camp')].find((s) => s.textContent.includes('Thé solidaire') && !s.textContent.includes('bis')), list = card.querySelector('.optlist');
  const n = list.children.length; card.querySelector('.addopt').click(); assert(list.children.length === n + 1 && [...list.lastElementChild.querySelectorAll('input,textarea')].every((x) => x.value === ''), '“+ Ajouter une option” adds an empty row');
  list.lastElementChild.querySelector('.rmopt').click(); assert(list.children.length === n, '✕ removes a row');
  while (list.children.length > 1) list.firstElementChild.querySelector('.rmopt').click();
  list.firstElementChild.querySelector('.rmopt').click(); assert(list.children.length === 1 && list.firstElementChild.querySelector('input').value === '', 'the last row is only emptied');

  // ---- the shop page remembers the choice
  const sdom = new JSDOM(await shop(), { url: B + '/boutique/the-solidaire', runScripts: 'outside-only', pretendToBeVisual: true });
  const sw = sdom.window; sw.localStorage.setItem('elefan-cart-the-solidaire', JSON.stringify({ q: {}, c: {}, choice: 'Isar’AMAP' })); sw.eval(read('order.js'));
  assert(sw.document.querySelector('input[name="choice"]:checked') && sw.document.querySelector('input[name="choice"]:checked').value === 'Isar’AMAP', 'the choice made earlier is restored on the shop page');
  sw.document.querySelector('input[name="choice"]').click(); assert(JSON.parse(sw.localStorage.getItem('elefan-cart-the-solidaire')).choice !== '', 'ticking an option saves it');
})();
