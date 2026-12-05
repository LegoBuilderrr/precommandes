// Admin screens: campaigns, orders (Produits / Clients tabs), product editor shell, login.
const { fmtWeight, fmtVolume } = require('../weight');
const { optionsOf } = require('../campaigns');
const { esc, euros, label, json, layout, frDay, thresholdText } = require('./common');

// admin weights are always grams ("84 910 g"), except the total to prepare which is in kg
const fmtG = (g) => `${String(Math.round(g)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} g`;
const fmtKg = (g) => `${(g / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} kg`;
const orderWeight = (items = [], measure = null) => {
  if (!measure || (measure.kind !== 'weight' && measure.kind !== 'volume')) return '';   // mixed units: no total per order either
  const g = items.reduce((n, i) => n + i.qty * (i.grams || 0), 0), ml = items.reduce((n, i) => n + i.qty * (i.ml || 0), 0);
  const parts = [g ? `Poids : ${fmtG(g)}` : '', ml ? `Volume : ${fmtVolume(ml)}` : ''].filter(Boolean);
  return parts.length ? `<br><small class="hint">${parts.join(' · ')}</small>` : '';
};
// a weighted price is shown as grams ("1 000 g", not "1kg"), preceded by its customer-facing name when it has one ("x2 (160 g)");
// prices sold by the unit / free text keep their label
// (a volume is shown in litres, "0,33 L")
const sizeG = (size, grams, name = '', ml = null) => {
  const measured = grams != null || ml != null, g = grams != null ? fmtG(grams) : ml != null ? fmtVolume(ml) : size;
  return name ? (measured ? `${name} (${g})` : name) : g;
};
const lineText = (i) => `${i.qty} × ${esc(label(i.product, i.variant, sizeG(i.size, i.grams, i.size_name, i.ml)))}`;
const STEP_OPTIONS = [['', 'Payée'], ['prepared', 'Préparée'], ['contacted', 'Contactée'], ['collected', 'Retirée'], ['refunded', 'Remboursée']];
const STATUS_FR = { pending: 'En attente', paid: 'Payée', failed: 'Échec', refunding: 'Remboursement en cours', refunded: 'Remboursée' };

// "jdupont · Déconnexion" (nothing in the open local admin)
const whoBox = (user) => (user && user.login ? `<form method="post" action="/admin/deconnexion" class="who">${esc(user.login)} · <button class="flat">Déconnexion</button></form>` : '');

// Campaign picker, shown prominently at the top of every campaign-scoped admin page (there is no "all campaigns" view).
// ctx = { campaigns (newest first), campaign (the one being viewed) }
const campaignBar = (ctx, action, mode = '') => `<div class="campbar"><div class="campbar-in">
<a class="back" href="/admin">← Retour</a>
<form method="get" action="${action}">${mode ? `<input type="hidden" name="mode" value="${mode}">` : ''}<label>Campagne
<select name="c" onchange="this.form.submit()">${ctx.campaigns.map((c) => `<option value="${c.id}"${c.id === ctx.campaign.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
<noscript><button>OK</button></noscript></form>${whoBox(ctx.user)}</div></div>`;
// The two ways of looking at a campaign's orders: per product, or per customer (one line per order).
const tabs = (cid, mode) => `<div class="tabs"><a class="tab${mode === 'produits' ? ' on' : ''}" href="/admin/commandes?c=${cid}&mode=produits">Produits</a><a class="tab${mode === 'clients' ? ' on' : ''}" href="/admin/commandes?c=${cid}&mode=clients">Clients</a></div>`;

// the quantity cell only for a campaign whose prices all use the same unit (k.measure, see reports.measureOf)
const measureKpi = (m) => !m ? ''
  : m.kind === 'weight' ? `<div class="kpi"><b>${fmtKg(m.total)}</b>total</div>`
  : m.kind === 'volume' ? `<div class="kpi"><b>${fmtVolume(m.total)}</b>volume total</div>`
  : m.kind === 'unit' ? `<div class="kpi"><b>${m.total}</b>unités au total</div>`
  : `<div class="kpi"><b>${m.total}</b>« ${esc(m.label)} » au total</div>`;
const kpis = (k) => `<div class="kpis"><div class="kpi"><b>${euros(k.paid_cents)}</b>encaissé (${k.paid_orders} commandes)</div>
${measureKpi(k.measure)}${k.refunded_orders ? `<div class="kpi"><b>${euros(k.refunded_cents)}</b>remboursé (${k.refunded_orders} commandes)</div>` : ''}</div>`;

function dashboard(k, rows, perDay, msg, ctx) {
  const byProduct = new Map();
  for (const r of rows) {
    const g = byProduct.get(r.product) || { name: r.product, lines: [] };
    g.lines.push(r);
    byProduct.set(r.product, g);
  }
  const measure = (r) => (r.paid_grams ? fmtG(r.paid_grams) : r.paid_ml ? fmtVolume(r.paid_ml) : '');   // weights in grams, volumes in litres
  const table = [...byProduct.values()].map((g) =>
    `<tr class="ph"><td colspan="3"><b>${esc(g.name)}</b></tr>` +
    g.lines.map((r) => `<tr class="pl"><td>${esc(label(r.variant, sizeG(r.size, r.grams, r.size_name, r.ml)))}<td class="num">${r.paid_qty}<td class="num">${measure(r)}</tr>`).join('')).join('');
  const measureTitle = rows.some((r) => r.ml != null) ? (rows.some((r) => r.grams != null) ? 'Poids / volume' : 'Volume') : 'Poids';
  const cid = ctx.campaign.id;
  return layout('Commandes', `<h1>Commandes</h1>${msg ? `<p class="note">${esc(msg)}</p>` : ''}
${kpis(k)}
<div class="actions"><a class="btn" href="/admin/totaux.csv?c=${cid}">Télécharger (CSV)</a></div>
${tabs(cid, 'produits')}
<table class="sales"><tr><th>Produit<th class="num">Vendus<th class="num">${measureTitle}</tr>${table || '<tr><td colspan="3">Aucune vente pour le moment.</tr>'}</table>
<h2 class="spaced">Par jour (paiements reçus)</h2><table class="days"><tr><th>Jour<th class="num">Commandes<th class="num">Montant</tr>${
    perDay.map((d) => `<tr><td>${esc(d.day)}<td class="num">${d.n}<td class="num">${euros(d.cents)}</tr>`).join('') || '<tr><td colspan="3">—</tr>'}</table>`,
  { admin: true, bar: campaignBar(ctx, '/admin/commandes', 'produits') });
}

function productsPage(tree, ctx) {
  return layout(`Produits · ${ctx.campaign.name}`, `<div id="app" data-campaign="${ctx.campaign.id}" data-margin="${ctx.campaign.margin_bp}" data-vat="${ctx.campaign.vat_bp}"></div><script id="init" type="application/json">${json(tree)}</script>`,
    { admin: true, bar: campaignBar(ctx, '/admin/produits'), script: '<script src="/assets/admin-products.js"></script>' });
}

// Orders that never got paid (checkout abandoned or refused, or HelloAsso unreachable): hidden until the box under the table is ticked.
const UNPAID = ['pending', 'failed'];

function ordersPage(orders, itemsByOrder, msg, ctx, k, byChoice = []) {
  const cid = ctx.campaign.id;
  const hasOptions = optionsOf(ctx.campaign).length > 0;      // the option of each order is only shown for a campaign that has options
  const nUnpaid = orders.filter((o) => UNPAID.includes(o.status)).length;
  const rows = orders.map((o) => {
    const refund = o.status === 'paid' && ctx.canRefund
      ? `<form method="post" action="/admin/commandes/rembourser" class="refundform" data-confirm="Rembourser intégralement la commande n°${o.number} (${euros(o.total_cents)}) à ${esc(o.first_name)} ${esc(o.last_name)} ? Cette action est définitive." onsubmit="return confirm(this.dataset.confirm)"><input type="hidden" name="id" value="${o.id}"><button class="refund">↩ Rembourser</button></form>`
      : '';
    // a paid order is followed by hand (menu saved on change); "Remboursée" is listed but cannot be picked: only the refund button sets it, and then the menu stays locked on it
    const status = o.status === 'paid'
      ? `<select class="stepsel" data-id="${o.id}" data-prev="${esc(o.step || '')}" aria-label="Étape de la commande n°${o.number}">${STEP_OPTIONS.map(([v, t]) => `<option value="${v}"${v === (o.step || '') ? ' selected' : ''}${v === 'refunded' ? ' disabled' : ''}>${t}</option>`).join('')}</select><span class="stepmsg" role="status"></span>`
      : o.status === 'refunded' ? `<select class="stepsel" disabled aria-label="Commande n°${o.number} remboursée"><option selected>Remboursée</option></select>${o.refunded_at ? `<br><small class="hint">le ${esc(o.refunded_at)}</small>` : ''}`
      : `${esc(STATUS_FR[o.status] || o.status)}`;
    // only a paid order can be ticked (bulk step change); the data-* attributes feed the column sorting
    const pick = o.status === 'paid' ? `<input type="checkbox" class="rowsel" data-id="${o.id}" aria-label="Sélectionner la commande n°${o.number}">` : '';
    return `<tr${UNPAID.includes(o.status) ? ' class="unpaid"' : ''} data-id="${o.id}" data-num="${o.number ?? ''}" data-date="${esc(o.created_at)}" data-name="${esc(`${o.last_name} ${o.first_name}`.toLowerCase())}"><td class="sel">${pick}<td>${o.number ?? '—'}${o.demo ? '<br><small class="pill demo">démo</small>' : ''}<td>${esc(o.created_at)}<td>${esc(o.first_name)} ${esc(o.last_name)}<br>${esc(o.email)}` +
      `<td>${(itemsByOrder.get(o.id) || []).map(lineText).join('<br>')}${orderWeight(itemsByOrder.get(o.id), k.measure)}${o.comment ? `<br><i>${esc(o.comment)}</i>` : ''}${hasOptions && o.choice ? `<br><small class="hint">${esc(o.choice_label)} : <b>${esc(o.choice)}</b></small>` : ''}<td class="num">${euros(o.total_cents)}${refund ? `<br>${refund}` : ''}` +
      `<td class="st ${esc(o.status)}">${status}</tr>`;
  }).join('');
  return layout('Commandes', `<h1>Commandes</h1>${msg ? `<p class="note">${esc(msg)}</p>` : ''}
${kpis(k)}
<div class="actions"><a class="btn" href="/admin/commandes.csv?c=${cid}">Télécharger (CSV)</a></div>
${tabs(cid, 'clients')}
${hasOptions && byChoice.length ? `<h2 class="spaced">${esc(byChoice[0].choice_label)} (commandes payées)</h2><table class="choicetab"><tr><th>Option<th class="num">Commandes<th class="num">Montant</tr>${
    byChoice.map((c) => `<tr><td>${esc(c.choice)}<td class="num">${c.orders}<td class="num">${euros(c.cents)}</tr>`).join('')}</table>` : ''}
<div class="ordwrap"><div class="bulkbar" hidden><span class="bulkcount" role="status"></span>
<label>Changer l’état : <select id="bulkstep" class="bulksel">${STEP_OPTIONS.filter(([v]) => v !== 'refunded').map(([v, t]) => `<option value="${v || 'paid'}">${t}</option>`).join('')}</select></label>
<button type="button" id="bulkapply" class="primary">Appliquer</button><button type="button" id="bulkclear" class="flat">Tout désélectionner</button><span class="bulkmsg" role="status"></span></div>
<table class="orders"><tr><th class="sel"><input type="checkbox" id="selall" title="Tout sélectionner" aria-label="Sélectionner toutes les commandes payées"><th aria-sort="descending"><button type="button" class="sortbtn" data-key="num">N°</button><th><button type="button" class="sortbtn" data-key="date">Date</button><th><button type="button" class="sortbtn" data-key="name">Client</button><th>Articles<th class="num">Total<th>Statut</tr>${rows}${
    !orders.length ? '<tr><td colspan="7">Aucune commande.</tr>' : nUnpaid === orders.length ? '<tr class="paidnone"><td colspan="7">Aucune commande payée.</tr>' : ''}</table>
<label class="showpending"><input type="checkbox" id="showpending"> Voir les commandes en attente (${nUnpaid})</label></div>`,
  { admin: true, bar: campaignBar(ctx, '/admin/commandes', 'clients'), script: '<script src="/assets/admin-orders.js"></script>' });
}

const COPY_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z"/></svg>';

// Admin: how far the paid orders for the next delivery are from the campaign's minimum
const thresholdHint = (st) => {
  const t = st.threshold; if (!t) return '';
  const cur = t.kind === 'money' ? euros(t.current) : t.kind === 'volume' ? fmtVolume(t.current) : fmtWeight(t.current);
  return `<div class="hint">Vendu : ${esc(cur)} (${t.reached ? '✅' : '❌'} Seuil ${esc(thresholdText(t))})</div>`;
};

function campaignsPage(list, msg = '', baseUrl = '', user = null) {
  const cards = list.map((c) => `<section class="card camp">
<div class="camphead"><div><h2>${esc(c.name)} <span class="pill ${c.state.open ? 'open' : 'closed'}">${c.state.open ? 'Ouverte' : 'Fermée'}</span></h2>
<div class="hint">${c.state.next ? `Clôture commandes : ${esc(frDay(c.state.deadline))}<br>Livraison : ${esc(frDay(c.state.next))}` : 'Aucune livraison à venir : la boutique reste visible mais ne prend pas de commande.'}</div>
<div class="campstats">Ventes : <b>${Number(c.paid_orders) || 0}</b><span>Revenu : <b>${euros(c.paid_cents || 0)}</b></span></div>
${thresholdHint(c.state)}
<div class="hint shoplink">Lien vers la boutique : <a href="/boutique/${esc(c.slug)}" target="_blank" rel="noopener">${esc(baseUrl)}/boutique/${esc(c.slug)} ↗</a>
<button type="button" class="ibtn copybtn" data-copy="${esc(baseUrl)}/boutique/${esc(c.slug)}" title="Copier le lien" aria-label="Copier le lien vers la boutique">${COPY_ICON}</button><span class="copied-msg" role="status"></span></div></div>
<div class="campbtns"><a class="btn" href="/admin/produits?c=${c.id}">Produits</a><a class="btn" href="/admin/commandes?c=${c.id}">Commandes</a></div></div>
<details><summary>Modifier la campagne</summary>
<form method="post" action="/admin/campagnes/enregistrer" class="cform"><input type="hidden" name="id" value="${c.id}">
<label>Nom<input type="text" name="name" value="${esc(c.name)}" required maxlength="80"></label>
<fieldset class="dates"><legend>Dates de livraison</legend>
<div class="datelist">${[...c.state.dates, ''].map((d) => `<div class="daterow"><input type="date" name="delivery_date" value="${esc(d)}"><button type="button" class="ibtn rmdate" title="Retirer cette date" aria-label="Retirer cette date">✕</button></div>`).join('')}</div>
<button type="button" class="flat adddate">+ Ajouter une date</button></fieldset>
<label>Ecart entre la fin des commandes et la livraison (jours)<input type="number" name="lead_days" min="0" max="365" step="1" value="${Number(c.lead_days) || 0}" required></label>
<label>Seuil minimum (0 = aucun seuil)<span class="minrow"><input type="number" name="min_value" min="0" step="any" required value="${c.min_kind === 'money' ? c.min_value / 100 : c.min_kind === 'weight' || c.min_kind === 'volume' ? c.min_value / 1000 : 0}">
<select name="min_unit" aria-label="Unité du seuil"><option value="kg"${c.min_kind !== 'money' && c.min_kind !== 'volume' ? ' selected' : ''}>kg</option><option value="L"${c.min_kind === 'volume' ? ' selected' : ''}>L</option><option value="eur"${c.min_kind === 'money' ? ' selected' : ''}>€</option></select></span></label>
${optionsOf(c).length || c.options_title ? '' : '<button type="button" class="flat showopts">+ Ajouter des options lors du paiement</button>'}
<fieldset class="optfs"${optionsOf(c).length || c.options_title ? '' : ' hidden'}><legend>Options lors du paiement</legend>
<label>Question posée au client<input type="text" name="options_title" maxlength="80" value="${esc(c.options_title)}"></label>
<div class="optlist">${[...optionsOf(c), { title: '', description: '' }].map((o) => `<div class="optrow"><input type="text" name="option_title" maxlength="80" value="${esc(o.title)}" placeholder="Titre" aria-label="Titre de l’option"><input type="text" name="option_description" maxlength="300" value="${esc(o.description)}" placeholder="Description" aria-label="Description de l’option"><button type="button" class="ibtn rmopt" title="Retirer cette option" aria-label="Retirer cette option">✕</button></div>`).join('')}</div>
<button type="button" class="flat addopt">+ Ajouter une option</button></fieldset>
<label>En-tête HTML (optionnel)<textarea name="header_html" rows="6" class="code" maxlength="20000" placeholder="&lt;div&gt;Bienvenue ! …&lt;/div&gt;">${esc(c.header_html)}</textarea></label>
<div class="imgup"><button type="button" class="flat upimg">🖼 Téléverser une image</button><input type="file" class="upfile" accept="image/jpeg,image/png,image/webp,image/gif" hidden><small class="hint">Le lien de l’image s’affiche : collez-le dans l’en-tête avec &lt;img src="…"&gt;.</small></div>
<div class="actions"><button>Enregistrer</button></div></form>
<form method="post" action="/admin/campagnes/supprimer" onsubmit="return confirm('Supprimer cette campagne et ses produits ?')"><input type="hidden" name="id" value="${c.id}">
<button class="flat" ${c.orders ? 'disabled title="Une campagne qui a des commandes ne peut pas être supprimée."' : ''}>🗑 Supprimer la campagne</button></form></details></section>`).join('');
  return layout('Administration des précommandes', `${whoBox(user)}<h1 class="pagetitle">Administration des précommandes</h1>${msg ? `<p class="note">${esc(msg)}</p>` : ''}
<h2>Campagnes (${list.length})</h2>${cards || '<p>Aucune campagne.</p>'}
<section class="card newcamp"><h2>Nouvelle campagne</h2><form method="post" action="/admin/campagnes/creer" class="cform">
<label>Nom *<input type="text" name="name" required maxlength="80" placeholder="ex. Noël 2026"></label>
<label>Dupliquer une campagne<select name="copyFrom"><option value="">Aucune : campagne vide</option>${list.map((c) => `<option value="${c.id}">Dupliquer « ${esc(c.name)} »</option>`).join('')}</select></label>
<div class="actions"><button class="primary">Créer la campagne</button></div></form></section>`, { admin: true, script: '<script src="/assets/admin-campaigns.js"></script>' });
}

// Admin login page, styled like the members site's: no title, icons in front of the two fields, centred button.
const ICON_USER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.9c1.16 0 2.1.94 2.1 2.1s-.94 2.1-2.1 2.1S9.9 9.16 9.9 8s.94-2.1 2.1-2.1m0 9c2.97 0 6.1 1.46 6.1 2.1v1.1H5.9V17c0-.64 3.13-2.1 6.1-2.1M12 4C9.79 4 8 5.79 8 8s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm0 9c-2.67 0-8 1.34-8 4v3h16v-3c0-2.66-5.33-4-8-4z"/></svg>';
const ICON_LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm6-9h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zM8.9 6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2H8.9V6zM18 20H6V10h12v10z"/></svg>';
const loginPage = (error = '') => layout('Connexion', `<form method="post" action="/admin/connexion" class="loginform">
${error ? `<p class="alert">${esc(error)}</p>` : ''}
<div class="field">${ICON_USER}<input type="text" name="login" required autofocus autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="Nom d’utilisateur ou courriel" aria-label="Nom d’utilisateur ou courriel"></div>
<div class="field">${ICON_LOCK}<input type="password" name="password" required autocomplete="current-password" placeholder="Mot de passe" aria-label="Mot de passe"></div>
<div class="center"><button class="primary">Connexion</button></div></form>`, { admin: true });

module.exports = { loginPage, campaignsPage, dashboard, ordersPage, productsPage };
