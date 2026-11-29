// Prices: the admin enters the purchase price excluding VAT (HT) of each size; the selling price (TTC, what the customer pays
// and what HelloAsso receives) is computed from it:  TTC = HT x (1 + margin) x (1 + VAT)  rounded to the cent.
// The margin is a markup on the purchase price, set per campaign. The VAT rate is set per campaign, a product may use another one.
// Rates are kept in basis points (5,5 % = 550). The HT price is kept in ten-thousandths of an euro ("cost_e4"), so that a price that
// was entered as a TTC amount (older campaigns) can be converted to HT and back without ever moving by a cent.
const VAT_RATES = [0, 550, 1000, 2000];   // 0 % (not subject), 5,5 % (food), 10 %, 20 %
const DEFAULT_VAT = 550;

const priceCents = (costE4, marginBp, vatBp) => Math.round((costE4 / 100) * (1 + marginBp / 1e4) * (1 + vatBp / 1e4) + 1e-9);
const costE4FromPrice = (cents, marginBp, vatBp) => Math.round((cents * 100) / ((1 + marginBp / 1e4) * (1 + vatBp / 1e4)));

// "12,5" / "12.50" / "11,3744" -> ten-thousandths of an euro (NaN when invalid)
const parseCost = (s) => {
  const t = String(s ?? '').replace(/[€\s]/g, '').replace(',', '.');
  return /^\d{1,6}(\.\d{1,4})?$/.test(t) ? Math.round(Number(t) * 1e4) : NaN;
};
// 125000 -> "12,50"; 113744 -> "11,3744" (two decimals at least, more only when needed)
const fmtCost = (e4) => {
  let s = (e4 / 1e4).toFixed(4);
  if (s.endsWith('00')) s = s.slice(0, -2); else if (s.endsWith('0')) s = s.slice(0, -1);
  return s.replace('.', ',');
};
// "20" / "12,5" (percent) -> basis points (NaN when invalid)
const parsePercent = (s) => {
  const t = String(s ?? '').trim().replace(',', '.');
  return /^\d{1,4}(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 100) : NaN;
};
const fmtPercent = (bp) => String(bp / 100).replace('.', ',');

module.exports = { VAT_RATES, DEFAULT_VAT, priceCents, costE4FromPrice, parseCost, fmtCost, parsePercent, fmtPercent };
