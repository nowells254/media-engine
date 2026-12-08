// me-pay.js: Media Engine Alipay payments with a screenshot, plus "request a payment", take-back and the "Open Alipay" link.
// It MUST be loaded before the old /manual routes. In index.js put this ONE line directly under:  app.use(express.static(path.join(__dirname, 'public')));
//   require('./me-pay')(app, { supabase, requireAuth, isAdmin: u => ADMIN_IDS.includes(u.id) });
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

module.exports = function (app, { supabase, requireAuth, isAdmin }) {
  const BUCKET = 'payproofs';
  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, message: { success: false, error: 'Too many tries. Please wait a few minutes.' } });
  class Bad extends Error {}
  const bad = (m, s) => { const e = new Bad(m); e.status = s || 400; return e; };
  const fail = (res, e) => { if (e instanceof Bad) return res.status(e.status).json({ success: false, error: e.message }); console.error('[me-pay]', e && e.message ? e.message : e); res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' }); };
  const adminOnly = (req, res, next) => isAdmin(req.user) ? next() : res.status(403).json({ success: false, error: 'Not allowed.' });
  const PLAN_LABEL = { daily: 'Daily Pass', weekly: 'Weekly Pass', monthly: 'Monthly Pass' };

  let bucketReady = null;
  const ensureBucket = () => bucketReady || (bucketReady = supabase.storage.createBucket(BUCKET, { public: false }).then(() => true, () => true));

  // the owner's Alipay QR (one QR for courses and Media Engine)
  let qc = { at: 0, path: null, link: '', version: 0 };
  async function qrInfo(force) {
    if (!force && Date.now() - qc.at < 20000) return qc;
    const r = await supabase.from('course_pay_settings').select('*').eq('id', 'main').limit(1);
    const s = (r.data && r.data[0]) || {};
    qc = { at: Date.now(), path: s.qr_path || null, link: s.qr_link || '', version: Number(s.qr_version || 0), name: s.alipay_name || '' };
    global.ME_ALIPAY = !!qc.path;
    return qc;
  }
  qrInfo(true).catch(() => {}); const iv = setInterval(() => qrInfo(true).catch(() => {}), 60000); if (iv.unref) iv.unref();

  function readImage(dataUrl) {
    const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) throw bad('Please choose a PNG or JPG screenshot.');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 3 * 1024 * 1024) throw bad('That picture is too large (max 3 MB).');
    const png = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), jpg = buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    if (!png && !jpg) throw bad('That file is not a valid PNG or JPG picture.');
    return { buf, ext: png ? 'png' : 'jpg', type: png ? 'image/png' : 'image/jpeg' };
  }
  async function view(p) {
    const q = await qrInfo();
    return { id: p.id, code: p.code, amount: Number(p.amount_cny), status: p.status, kind: p.kind, orderId: p.order_id, qr: q.path ? '/api/pay/qr?v=' + q.version : '', link: q.link || '', hasProof: !!p.proof_path, note: p.request_note || '', requested: !!p.requested_by, reason: p.revoke_reason || '' };
  }
  async function mine(req) {
    const r = await supabase.from('manual_payments').select('*').eq('id', req.params.id).eq('user_id', req.user.id).limit(1);
    return r.data && r.data[0];
  }
  async function hashUsed(hash, exceptId) {
    const a = (await supabase.from('manual_payments').select('id,status').eq('proof_hash', hash)).data || [];
    const b = (await supabase.from('course_payments').select('id,status').eq('proof_hash', hash)).data || [];
    return { approved: a.some(x => x.status === 'approved' && String(x.id) !== String(exceptId)) || b.some(x => x.status === 'approved'), other: a.filter(x => String(x.id) !== String(exceptId)).length + b.length };
  }
  const newCode = () => { const c = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', b = crypto.randomBytes(6); let s = 'ME'; for (let i = 0; i < 6; i++) s += c[b[i] % c.length]; return s; };

  /* ---- what the customer sees (replaces the old /manual views, which pointed to a fixed picture) ---- */
  app.get('/api/mepay/qr-info', requireAuth, async (req, res) => { const q = await qrInfo(true); res.json({ success: true, qr: q.path ? '/api/pay/qr?v=' + q.version : '', link: q.link || '', name: q.name || '' }); });

  app.get('/manual/open', requireAuth, async (req, res) => {
    const r = await supabase.from('manual_payments').select('*').eq('user_id', req.user.id).in('status', ['awaiting', 'submitted']).order('id', { ascending: false }).limit(1);
    res.json({ success: true, manual: r.data && r.data.length ? await view(r.data[0]) : null });
  });
  app.get('/manual/:id', requireAuth, async (req, res) => {
    const p = await mine(req); if (!p) return res.status(404).json({ success: false, error: 'Payment not found.' });
    res.json({ success: true, manual: await view(p) });
  });

  // "I have paid": now needs the screenshot
  app.post('/manual/:id/submit', requireAuth, limiter, async (req, res) => {
    let path = null;
    try {
      const p = await mine(req); if (!p) throw bad('Payment not found.', 404);
      if (p.status === 'submitted') return res.json({ success: true, manual: await view(p) });
      if (p.status !== 'awaiting') throw bad('This payment is already finished.');
      const b = req.body || {};
      if (!b.dataUrl) throw bad('Please add the screenshot of your payment first.');
      const img = readImage(b.dataUrl);
      await ensureBucket();
      path = 'me-proofs/' + p.user_id + '/' + p.id + '-' + crypto.randomUUID() + '.' + img.ext;
      const up = await supabase.storage.from(BUCKET).upload(path, img.buf, { contentType: img.type });
      if (up.error) throw new Error(up.error.message);
      const hash = crypto.createHash('sha256').update(img.buf).digest('hex');
      const used = await hashUsed(hash, p.id);
      if (used.approved) { await supabase.storage.from(BUCKET).remove([path]); throw bad('This screenshot was already used for another payment. Please send the screenshot of THIS payment.'); }
      const q = await qrInfo();
      const txn = String(b.txnNo || '').replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 40);
      const note = String(b.payerNote || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      const upd = await supabase.from('manual_payments').update({ status: 'submitted', proof_path: path, proof_hash: hash, txn_no: txn, payer_note: note, qr_path: q.path || null }).eq('id', p.id).eq('status', 'awaiting').select();
      if (upd.error) { await supabase.storage.from(BUCKET).remove([path]); throw new Error(upd.error.message + ' (run me-pay-tables.sql in Supabase)'); }
      if (!upd.data || !upd.data.length) { await supabase.storage.from(BUCKET).remove([path]); throw bad('This payment was already sent.'); }
      res.json({ success: true, manual: await view(upd.data[0]) });
    } catch (e) { fail(res, e); }
  });

  /* ---- owner: nothing is approved without a screenshot, and the same screenshot cannot pay twice ---- */
  app.post('/admin/payments/:id/approve', requireAuth, adminOnly, async (req, res, next) => {
    try {
      const r = await supabase.from('manual_payments').select('*').eq('id', req.params.id).limit(1);
      const p = r.data && r.data[0]; if (!p) return res.status(404).json({ success: false, error: 'Payment not found.' });
      if (p.status !== 'submitted' && p.status !== 'awaiting') return next(); // the old code answers "already decided"
      if (!p.proof_path) return res.status(400).json({ success: false, error: 'There is no payment screenshot yet. Ask the customer to send it first.' });
      if (p.proof_hash) { const u = await hashUsed(p.proof_hash, p.id); if (u.approved) return res.status(400).json({ success: false, error: 'This same screenshot was already approved for another payment. Do not approve it.' }); }
      next();
    } catch (e) { fail(res, e); }
  });

  const userCache = {};
  async function who(id) {
    const c = userCache[id]; if (c && Date.now() - c.at < 300000) return c.v;
    let v = { email: '(unknown)', name: '', phone: '' };
    try { const r = await supabase.auth.admin.getUserById(id); if (r.data && r.data.user) { const m = r.data.user.user_metadata || {}; v = { email: r.data.user.email, name: m.full_name || '', phone: m.phone || '' }; } } catch (e) {}
    userCache[id] = { at: Date.now(), v }; return v;
  }
  app.get('/api/admin/mepay', requireAuth, adminOnly, async (req, res) => {
    try {
      const rows = (await supabase.from('manual_payments').select('*').order('id', { ascending: false }).limit(200)).data || [];
      const ids = rows.filter(r => r.order_id).map(r => r.order_id), orders = {};
      if (ids.length) ((await supabase.from('orders').select('id,label,quantity').in('id', ids)).data || []).forEach(o => { orders[o.id] = o; });
      const out = [];
      for (const r of rows) {
        let proofUrl = null; if (r.proof_path) { const sg = await supabase.storage.from(BUCKET).createSignedUrl(r.proof_path, 3600); proofUrl = sg.data ? sg.data.signedUrl : null; }
        let dup = false; if (r.proof_hash) { const u = await hashUsed(r.proof_hash, r.id); dup = u.other > 0; }
        out.push({
          id: r.id, created_at: r.created_at, status: r.status, code: r.code, amount: Number(r.amount_cny), payer_note: r.payer_note || '', txnNo: r.txn_no || '', proofUrl, duplicate: dup,
          requested: !!r.requested_by, requestNote: r.request_note || '', reason: r.revoke_reason || '', kind: r.kind, user: await who(r.user_id),
          what: r.kind === 'pass' ? (PLAN_LABEL[r.plan] || r.plan) : r.kind === 'credits' ? r.credits + ' extra generations' : r.kind === 'custom' ? 'Payment request: ' + (r.request_note || '') : (orders[r.order_id] ? 'Order: ' + orders[r.order_id].quantity + ' x ' + orders[r.order_id].label : 'Image order')
        });
      }
      res.json({ success: true, payments: out });
    } catch (e) { fail(res, e); }
  });

  // take back an approval made by mistake
  app.post('/api/admin/mepay/:id/revoke', requireAuth, adminOnly, async (req, res) => {
    try {
      const reason = String((req.body || {}).reason || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      if (!reason) throw bad('Please write the reason. The customer will read it.');
      const r = await supabase.from('manual_payments').select('*').eq('id', req.params.id).limit(1);
      const p = r.data && r.data[0]; if (!p) throw bad('Payment not found.', 404);
      if (p.status !== 'approved') throw bad('Only an approved payment can be taken back.');
      if (p.kind === 'pass') {
        const u = await supabase.from('subscriptions').update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq('paystack_reference', 'ALIPAY-' + p.code).select();
        if (u.error) throw new Error(u.error.message);
      } else if (p.kind === 'credits') {
        const s = (await supabase.from('subscriptions').select('*').eq('user_id', p.user_id).eq('status', 'active').order('id', { ascending: false }).limit(1)).data;
        if (s && s[0]) await supabase.from('subscriptions').update({ extra_credits: Math.max(0, s[0].extra_credits - (p.credits || 0)) }).eq('id', s[0].id);
      } else if (p.kind === 'order') {
        const o = (await supabase.from('orders').select('id,status').eq('id', p.order_id).limit(1)).data;
        if (o && o[0] && ['processing', 'done'].includes(o[0].status)) throw bad('The images were already made, so this cannot be taken back.');
        const oc = await supabase.from('orders').update({ status: 'cancelled', note: 'Payment taken back' }).eq('id', p.order_id).in('status', ['paid', 'pending']);
        if (oc.error) throw new Error('Could not cancel the order: ' + oc.error.message);
      }
      let u2 = await supabase.from('manual_payments').update({ status: 'rejected', revoke_reason: reason, revoked_at: new Date().toISOString(), decided_by: req.user.id }).eq('id', p.id).eq('status', 'approved').select();
      if (u2.error) u2 = await supabase.from('manual_payments').update({ status: 'rejected' }).eq('id', p.id).eq('status', 'approved').select();
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  // ask a customer to pay: they see it as a waiting payment the next time they open Media Engine
  app.post('/api/admin/mepay/request', requireAuth, adminOnly, async (req, res) => {
    try {
      const b = req.body || {}; const amount = Math.round(Number(b.amount) * 100) / 100;
      if (!(amount >= 1 && amount <= 100000)) throw bad('Please enter an amount between 1 and 100000 yuan.');
      const note = String(b.note || '').replace(/\s+/g, ' ').trim().slice(0, 120); if (!note) throw bad('Please write what the payment is for.');
      const uid = String(b.userId || ''); if (!/^[0-9a-f-]{30,40}$/i.test(uid)) throw bad('Unknown person.', 404);
      const g = await supabase.auth.admin.getUserById(uid); if (g.error || !g.data || !g.data.user) throw bad('Unknown person.', 404);
      const q = await qrInfo(true); if (!q.path) throw bad('Upload your Alipay QR code first (Payments page).');
      const open = await supabase.from('manual_payments').select('id').eq('user_id', uid).in('status', ['awaiting', 'submitted']);
      if (open.data && open.data.length >= 5) throw bad('This person already has several unfinished payments.');
      let row = null;
      for (let i = 0; i < 5 && !row; i++) {
        const ins = await supabase.from('manual_payments').insert({ user_id: uid, code: newCode(), kind: 'custom', amount_cny: amount, status: 'awaiting', requested_by: req.user.id, request_note: note }).select();
        if (!ins.error) row = ins.data[0]; else if (ins.error.code !== '23505') throw new Error(ins.error.message + ' (run me-pay-tables.sql in Supabase)');
      }
      if (!row) throw new Error('Could not create a payment code');
      res.json({ success: true, code: row.code });
    } catch (e) { fail(res, e); }
  });

  // the link behind the QR, so phone users can open Alipay with one tap
  app.post('/api/admin/pay/qr-link', requireAuth, adminOnly, async (req, res) => {
    try {
      const link = String((req.body || {}).link || '').trim();
      if (link && !(link.length < 400 && /^https:\/\/([a-z0-9-]+\.)*alipay\.com\/[^\s]*$/i.test(link))) throw bad('That is not an Alipay link. It should start with https://qr.alipay.com/');
      const up = await supabase.from('course_pay_settings').update({ qr_link: link }).eq('id', 'main');
      if (up.error) throw new Error(up.error.message + ' (run me-pay-tables.sql in Supabase)');
      await qrInfo(true); res.json({ success: true, link });
    } catch (e) { fail(res, e); }
  });
};
