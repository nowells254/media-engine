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
  DEF.free = { products: {}, dailyCap: 50 }; // free images per new person, per product (0 = none); and the most free images given out per day in total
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
    out.certFeeCny = k.certFee > 0 ? conv(k.certFee, 'CNY', 'pack', fx) : 0;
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
    const d = derive(s); if (!d.course && !(s.kes.certFee >= 0)) return;
    const row = { id: 'main', updated_at: new Date().toISOString(), cert_fee_cny: d.certFeeCny };
    if (d.course) { row.price_cny = d.course.priceCny; row.free_chapters = d.course.freeChapters; }
    const c = await supabase.from('course_pay_settings').upsert(row);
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
    { const cf = Number(k.certFee || 0); if (!(cf >= 0 && cf <= 10000000)) throw new Bad('Certificate fee: type 0 for free, or a price.'); out.kes.certFee = Math.round(cf * 100) / 100; }
    if (k.course) {
      const fr = Math.floor(Number(k.course.freeChapters)); if (!(fr >= 0 && fr <= 50)) throw new Bad('Free chapters must be between 0 and 50.');
      out.kes.course = { KES: price(k.course.KES, 'Course price per chapter'), freeChapters: fr };
    }
    const fr = b.free || {}; out.free = { products: {}, dailyCap: 0 };
    Object.keys(PRODUCT_NAMES).forEach(id => { const n = Math.floor(Number((fr.products || {})[id] || 0)); if (!(n >= 0 && n <= 100)) throw new Bad(PRODUCT_NAMES[id] + ': free images must be between 0 and 100.'); if (n > 0) out.free.products[id] = n; });
    const cap = Math.floor(Number(fr.dailyCap || 0)); if (!(cap >= 0 && cap <= 100000)) throw new Bad('The daily limit for free images must be between 0 and 100000.'); out.free.dailyCap = cap;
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
    const d = r.data[0].data; if (!(d && d.kes && d.fx)) return null; if (!d.free) d.free = { products: {}, dailyCap: 50 }; return d;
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

  // ---- free images for new people ----
  // The allowance belongs to the PHONE NUMBER (locked at sign-up), so a second account with the same phone does not get a second allowance.
  let tail = Promise.resolve();
  const locked = fn => { const p = tail.then(fn, fn); tail = p.catch(() => {}); return p; };
  const day = () => 'day:' + new Date().toISOString().slice(0, 10);
  async function freeKey(user) {
    try {
      const r = await supabase.auth.admin.getUserById(user.id);
      const ph = String((r.data && r.data.user && r.data.user.user_metadata && r.data.user.user_metadata.phone) || '').replace(/\D/g, '');
      if (ph.length >= 7) return 'p:' + ph.slice(-9); // the same number written +254 700 ... or 0700 ... counts as one
    } catch (e) {}
    return 'u:' + user.id;
  }
  async function usedOf(key, product) {
    const r = await supabase.from('free_usage').select('used').eq('key', key).eq('product', product).limit(1);
    if (r.error) throw new Error('free_usage table missing (run me-prices-tables.sql): ' + r.error.message);
    return r.data && r.data[0] ? Number(r.data[0].used) : 0;
  }
  async function freeLeft(user, product) {
    const allow = (state.free.products || {})[product] || 0;
    if (allow <= 0) return { allowance: 0, left: 0 };
    const key = await freeKey(user);
    const mine = Math.max(0, allow - await usedOf(key, product));
    const cap = state.free.dailyCap || 0, today = cap > 0 ? Math.max(0, cap - await usedOf(day(), '*')) : 0;
    return { allowance: allow, left: Math.min(mine, today), dailyLeftZero: today <= 0 && mine > 0 };
  }
  // asks for qty free images; if the whole order fits inside what is left, uses them up and answers ok:true
  function takeFree(user, product, qty) {
    return locked(async () => {
      const allow = (state.free.products || {})[product] || 0;
      if (allow <= 0 || qty < 1) return { ok: false };
      const key = await freeKey(user), used = await usedOf(key, product);
      const cap = state.free.dailyCap || 0, dUsed = await usedOf(day(), '*');
      if (used + qty > allow || dUsed + qty > cap) return { ok: false, left: Math.max(0, Math.min(allow - used, cap - dUsed)) };
      const a = await supabase.from('free_usage').upsert({ key, product, used: used + qty }, { onConflict: 'key,product' });
      if (a.error) throw new Error(a.error.message);
      const b = await supabase.from('free_usage').upsert({ key: day(), product: '*', used: dUsed + qty }, { onConflict: 'key,product' });
      if (b.error) throw new Error(b.error.message);
      return { ok: true, left: allow - used - qty };
    });
  }
  global.MEFree = { take: takeFree, left: freeLeft };
  app.get('/api/free-left', requireAuth, async (req, res) => {
    try { const p = String(req.query.product || ''); res.json(Object.assign({ success: true }, PRODUCT_NAMES[p] ? await freeLeft(req.user, p) : { allowance: 0, left: 0 })); }
    catch (e) { res.json({ success: true, allowance: 0, left: 0 }); }
  });

  async function view() {
    let k = JSON.parse(JSON.stringify(state.kes)), d = derive(state); if (k.certFee == null) k.certFee = 0;
    if (!k.course) { // first time: show today's course price in KES
      const cs = ((await supabase.from('course_pay_settings').select('*').eq('id', 'main').limit(1)).data || [])[0] || {};
      const cny = cs.price_cny == null ? 125 : Number(cs.price_cny);
      k.course = { KES: Math.round(cny * state.fx.kesPerCny / 10) * 10, freeChapters: cs.free_chapters == null ? 1 : Number(cs.free_chapters), notSaved: true };
    }
    return {
      kes: k, fx: state.fx, derived: d, free: state.free || DEF.free, labels: { plans: Object.fromEntries(Object.entries(PLANS).map(([id, p]) => [id, { label: p.label, days: p.days }])), products: PRODUCT_NAMES }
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
      const keepCourse = state.kes.course, keepFree = state.free, s = JSON.parse(JSON.stringify(DEF)); s.kes.course = keepCourse; s.free = keepFree || s.free;
      await save(s, req.user.id); state = s; apply(state); res.json({ success: true, prices: await view() });
    } catch (e) { res.status(500).json({ success: false, error: e.message }); }
  });
};
