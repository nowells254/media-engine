// me-prices.js: the owner's Prices tab. You type every price ONCE, in Kenya shillings (KES).
// US dollar and Chinese yuan prices are worked out from the exchange rate. Everything takes effect at once.
// The price tables in index.js are changed IN PLACE, so every part of the server sees the new price immediately.
const PRODUCT_NAMES = { business_card: 'Business Card', id_card: 'Staff ID Card', certificate: 'Certificate', poster: 'Poster', banner: 'Web Banner' };
const OTHERS = ['USD', 'CNY'];

module.exports = function (app, { supabase, requireAuth, isAdmin, PLANS, CREDIT_PACKS, PER_IMAGE, PRODUCT_PRICE }) {
  class Bad extends Error {}
  const adminOnly = (req, res, next) => isAdmin(req.user) ? next() : res.status(403).json({ success: false, error: 'Not allowed.' });

  const DEF = {
    kes: {
      perImage: PER_IMAGE.KES, credits: CREDIT_PACKS[100].KES, products: {}, course: null,
      plans: Object.fromEntries(Object.entries(PLANS).map(([k, p]) => [k, { generations: p.generations, KES: p.prices.KES }]))
    },
    fx: { mode: 'auto', margin: 0, kesPerUsd: Math.round(PLANS.daily.prices.KES / PLANS.daily.prices.USD * 100) / 100, kesPerCny: Math.round(PLANS.daily.prices.KES / PLANS.daily.prices.CNY * 100) / 100, fetchedAt: null }
  };
  let state = JSON.parse(JSON.stringify(DEF));

  // ---- the money maths (the Prices tab in the browser uses the same formulas) ----
  const round2 = n => Math.max(0.01, Math.round(n * 100) / 100);
  function conv(kes, cur, kind, fx) {
    if (cur === 'KES') return kes;
    const rate = cur === 'USD' ? fx.kesPerUsd : fx.kesPerCny;
    const v = kes / rate * (1 + (fx.margin || 0) / 100);
    return kind === 'unit' ? round2(v) : Math.max(1, Math.ceil(v - 1e-9)); // passes, packs and courses: whole numbers, rounded up
  }
  function derive(s) {
    const k = s.kes, fx = s.fx, out = { perImage: { KES: k.perImage }, credits: { KES: k.credits }, plans: {}, products: {}, course: null };
    OTHERS.forEach(c => { out.perImage[c] = conv(k.perImage, c, 'unit', fx); out.credits[c] = conv(k.credits, c, 'pack', fx); });
    Object.keys(PLANS).forEach(id => { const p = k.plans[id]; out.plans[id] = { generations: p.generations, prices: { KES: p.KES } }; OTHERS.forEach(c => { out.plans[id].prices[c] = conv(p.KES, c, 'pack', fx); }); });
    Object.keys(PRODUCT_NAMES).forEach(id => { const v = k.products[id]; if (v > 0) { out.products[id] = { KES: v }; OTHERS.forEach(c => { out.products[id][c] = conv(v, c, 'unit', fx); }); } });
    if (k.course && k.course.KES > 0) out.course = { KES: k.course.KES, priceCny: conv(k.course.KES, 'CNY', 'pack', fx), freeChapters: k.course.freeChapters };
    return out;
  }
  function apply(s) {
    const d = derive(s);
    ['KES', 'USD', 'CNY'].forEach(c => { PER_IMAGE[c] = d.perImage[c]; CREDIT_PACKS[100][c] = d.credits[c]; });
    Object.keys(PLANS).forEach(id => { PLANS[id].generations = d.plans[id].generations; ['KES', 'USD', 'CNY'].forEach(c => { PLANS[id].prices[c] = d.plans[id].prices[c]; }); });
    Object.keys(PRODUCT_PRICE).forEach(k => delete PRODUCT_PRICE[k]);
    Object.keys(d.products).forEach(k => { PRODUCT_PRICE[k] = d.products[k]; });
    return d;
  }
  async function writeCourse(s) {
    const d = derive(s); if (!d.course) return;
    const c = await supabase.from('course_pay_settings').upsert({ id: 'main', price_cny: d.course.priceCny, free_chapters: d.course.freeChapters, updated_at: new Date().toISOString() });
    if (c.error) throw new Error('The course price could not be saved: ' + c.error.message);
  }

  // ---- validation ----
  function price(v, label, blankOk) {
    if (v === '' || v == null) { if (blankOk) return null; throw new Bad(label + ': please enter a price.'); }
    const n = Number(v);
    if (!isFinite(n) || n <= 0) throw new Bad(label + ': the price must be more than 0. (A price of 0 would make it free.)');
    if (n > 10000000) throw new Bad(label + ': that price is too large.');
    return Math.round(n * 100) / 100;
  }
  function clean(b, prevFx) {
    b = b || {}; const k = b.kes || {}, f = b.fx || {};
    const out = { kes: { perImage: price(k.perImage, 'Price per image'), credits: price(k.credits, 'Extra generations'), plans: {}, products: {}, course: null }, fx: Object.assign({}, prevFx) };
    Object.keys(PLANS).forEach(id => {
      const src = (k.plans || {})[id] || {}, g = Math.floor(Number(src.generations));
      if (!(g >= 1 && g <= 100000)) throw new Bad(PLANS[id].label + ': the number of images must be between 1 and 100000.');
      out.kes.plans[id] = { generations: g, KES: price(src.KES, PLANS[id].label) };
    });
    Object.keys(PRODUCT_NAMES).forEach(id => { const v = price((k.products || {})[id], PRODUCT_NAMES[id], true); if (v != null) out.kes.products[id] = v; });
    if (k.course) {
      const fr = Math.floor(Number(k.course.freeChapters)); if (!(fr >= 0 && fr <= 50)) throw new Bad('Free chapters must be between 0 and 50.');
      out.kes.course = { KES: price(k.course.KES, 'Course price per chapter'), freeChapters: fr };
    }
    const mode = f.mode === 'manual' ? 'manual' : 'auto'; out.fx.mode = mode;
    const m = Number(f.margin || 0); if (!(m >= 0 && m <= 30)) throw new Bad('The extra percentage must be between 0 and 30.'); out.fx.margin = m;
    if (mode === 'manual') {
      const u = Number(f.kesPerUsd), c = Number(f.kesPerCny);
      if (!(u > 0 && u < 100000) || !(c > 0 && c < 100000)) throw new Bad('Type both exchange rates (how many KES are 1 USD and 1 CNY).');
      out.fx.kesPerUsd = Math.round(u * 10000) / 10000; out.fx.kesPerCny = Math.round(c * 10000) / 10000; out.fx.fetchedAt = new Date().toISOString();
    }
    return out;
  }

  // ---- storing ----
  async function load() {
    const r = await supabase.from('price_settings').select('*').eq('id', 'main').limit(1);
    if (r.error || !r.data || !r.data[0]) return null;
    const d = r.data[0].data; return d && d.kes && d.fx ? d : null;
  }
  async function save(s, by) {
    const r = await supabase.from('price_settings').upsert({ id: 'main', data: s, updated_at: new Date().toISOString(), updated_by: by || null });
    if (r.error) throw new Error('Could not save. Did you run me-prices-tables.sql in Supabase? (' + r.error.message + ')');
  }
  async function refresh() { try { const d = await load(); if (d) { state = d; apply(state); } } catch (e) {} }

  // ---- live exchange rates (free service, no key) ----
  async function fetchRates() {
    const res = await fetch('https://open.er-api.com/v6/latest/KES', { signal: AbortSignal.timeout(9000) });
    if (!res.ok) throw new Error('rate service answered ' + res.status);
    const j = await res.json();
    if (!j || !j.rates || !(j.rates.USD > 0) || !(j.rates.CNY > 0)) throw new Error('rate service sent no rates');
    return { kesPerUsd: Math.round(10000 / j.rates.USD) / 10000, kesPerCny: Math.round(10000 / j.rates.CNY) / 10000 };
  }
  async function updateRates(force) {
    if (state.fx.mode !== 'auto' && !force) return false;
    const r = await fetchRates();
    const moved = Math.abs(r.kesPerUsd / state.fx.kesPerUsd - 1) >= 0.005 || Math.abs(r.kesPerCny / state.fx.kesPerCny - 1) >= 0.005; // ignore tiny wobbles so prices stay steady
    state.fx.fetchedAt = new Date().toISOString();
    if (moved || force) { state.fx.kesPerUsd = r.kesPerUsd; state.fx.kesPerCny = r.kesPerCny; }
    await save(state, null); apply(state); if (moved || force) await writeCourse(state);
    return moved;
  }
  refresh().then(() => { setTimeout(() => updateRates(false).catch(e => console.error('[me-prices] rates:', e.message)), 20000); });
  const iv1 = setInterval(refresh, 30000); const iv2 = setInterval(() => updateRates(false).catch(e => console.error('[me-prices] rates:', e.message)), 6 * 3600 * 1000);
  if (iv1.unref) iv1.unref(); if (iv2.unref) iv2.unref();

  async function view() {
    let k = JSON.parse(JSON.stringify(state.kes)), d = derive(state);
    if (!k.course) { // first time: show today's course price in KES
      const cs = ((await supabase.from('course_pay_settings').select('*').eq('id', 'main').limit(1)).data || [])[0] || {};
      const cny = cs.price_cny == null ? 125 : Number(cs.price_cny);
      k.course = { KES: Math.round(cny * state.fx.kesPerCny / 10) * 10, freeChapters: cs.free_chapters == null ? 1 : Number(cs.free_chapters), notSaved: true };
    }
    return {
      kes: k, fx: state.fx, derived: d, labels: { plans: Object.fromEntries(Object.entries(PLANS).map(([id, p]) => [id, { label: p.label, days: p.days }])), products: PRODUCT_NAMES }
    };
  }

  app.get('/api/admin/prices', requireAuth, adminOnly, async (req, res) => {
    try { res.json({ success: true, prices: await view() }); } catch (e) { res.status(500).json({ success: false, error: 'Could not read the prices.' }); }
  });
  app.put('/api/admin/prices', requireAuth, adminOnly, async (req, res) => {
    try {
      const s = clean(req.body, state.fx);
      await save(s, req.user.id); state = s; apply(state); await writeCourse(state);
      res.json({ success: true, prices: await view() });
    } catch (e) {
      if (e instanceof Bad) return res.status(400).json({ success: false, error: e.message });
      console.error('[me-prices]', e.message); res.status(500).json({ success: false, error: e.message });
    }
  });
  app.post('/api/admin/prices/refresh-rates', requireAuth, adminOnly, async (req, res) => {
    try { await updateRates(true); res.json({ success: true, prices: await view() }); }
    catch (e) { res.status(502).json({ success: false, error: 'Could not reach the exchange-rate service. The last known rates are still in use.' }); }
  });
  app.post('/api/admin/prices/reset', requireAuth, adminOnly, async (req, res) => {
    try {
      const keepCourse = state.kes.course, s = JSON.parse(JSON.stringify(DEF)); s.kes.course = keepCourse;
      await save(s, req.user.id); state = s; apply(state); res.json({ success: true, prices: await view() });
    } catch (e) { res.status(500).json({ success: false, error: e.message }); }
  });
};
