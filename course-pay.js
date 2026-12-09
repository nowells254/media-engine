// course-pay.js: pay per chapter with an Alipay QR code, approved by hand (Step 5).
// Loaded from index.js with one line:
//   require('./course-pay')(app, { supabase, requireAuth, isAdmin: u => ADMIN_IDS.includes(u.id) });
// How it works:
//  - The first chapters are free (default 1). Every chapter after that costs the set price (default 125 yuan).
//  - After a learner passes a chapter check, the next chapter shows the owner's Alipay QR code and a place to upload a screenshot.
//  - The owner sees the screenshot in the Payments screen and presses Approve or Decline.
//  - Approve is saved in the database (course_payments), so the chapter stays open every time the learner comes back.
const crypto = require('crypto');
const core = require('./course-core');

module.exports = function (app, d) {
  const { supabase, requireAuth, isAdmin } = d;
  const { UUID } = core;
  const BUCKET = 'payproofs'; // private; the QR code is served through this app, proofs through short-lived links

  class Bad extends Error {}
  const bad = (m, s, x) => { const e = new Bad(m); e.status = s || 400; e.extra = x; return e; };
  function fail(res, e) {
    if (e instanceof Bad) return res.status(e.status).json(Object.assign({ success: false, error: e.message }, e.extra || {}));
    console.error('[course-pay]', e && e.message ? e.message : e);
    res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
  async function ok(q) { const r = await q; if (r.error) throw new Error(r.error.message); return r.data; }
  const needAdmin = (req, res, next) => isAdmin(req.user) ? next() : res.status(403).json({ success: false, error: 'Not allowed.' });

  let bucketReady = null;
  function ensureBucket() {
    if (!bucketReady) bucketReady = supabase.storage.createBucket(BUCKET, { public: false }).then(() => true, () => true);
    return bucketReady;
  }

  async function getSettings() {
    const r = await supabase.from('course_pay_settings').select('*').eq('id', 'main').limit(1);
    if (r.error) throw bad('The payment tables are missing. Run course-pay-tables.sql in Supabase first.', 500);
    const s = (r.data && r.data[0]) || {};
    return {
      price: s.price_cny == null ? 125 : s.price_cny, free: s.free_chapters == null ? 1 : s.free_chapters,
      certFee: Number(s.cert_fee_cny || 0), alipayName: s.alipay_name || '', note: s.note || '', qrPath: s.qr_path || null, qrVersion: Number(s.qr_version || 0), qrLink: s.qr_link || ''
    };
  }
  const qrUrl = s => s.qrPath ? '/api/pay/qr?v=' + s.qrVersion : null;

  // Reads a picture sent as a data URL. Only real PNG or JPG files, up to 3 MB.
  function readImage(dataUrl) {
    const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) throw bad('Please choose a PNG or JPG picture.');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 3 * 1024 * 1024) throw bad('That picture is too large (max 3 MB).');
    const png = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const jpg = buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    if (!png && !jpg) throw bad('That file is not a valid PNG or JPG picture.');
    return { buf, ext: png ? 'png' : 'jpg', type: png ? 'image/png' : 'image/jpeg' };
  }

  async function findCourse(slug, canDraft) {
    const rows = await ok(supabase.from('courses').select('*').eq('slug', String(slug)).limit(1));
    const c = rows && rows[0];
    return !c || (c.status !== 'published' && !canDraft) ? null : c;
  }

  /* ---------- the QR code image (shown to learners on the payment page) ---------- */
  app.get('/api/pay/qr', async (req, res) => {
    try {
      const s = await getSettings();
      if (!s.qrPath) return res.status(404).end();
      const r = await supabase.storage.from(BUCKET).download(s.qrPath);
      if (r.error || !r.data) return res.status(404).end();
      const buf = Buffer.from(await r.data.arrayBuffer());
      res.set('Content-Type', /\.png$/.test(s.qrPath) ? 'image/png' : 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=3600');
      res.send(buf);
    } catch (e) { res.status(404).end(); }
  });

  /* ---------- learner: the payment page for one chapter ---------- */
  // The course certificate fee is paid like a chapter, using the course's own id in place of a chapter id.
  async function certState(req, course) {
    const owner = core.ownerView(req, isAdmin);
    const s = await getSettings();
    const base = { owner, cert: true, chapter: { id: course.id, title: { zh: '课程证书', en: 'Course certificate' }, n: 0 }, price: s.certFee, free: 0, qrUrl: qrUrl(s), qrLink: s.qrLink, alipayName: s.alipayName, note: s.note };
    if (owner) return Object.assign(base, { state: 'preview' });
    const e = (await ok(supabase.from('enrolments').select('*').eq('user_id', req.user.id).eq('course_id', course.id).limit(1)) || [])[0];
    if (!e) throw bad('Please start the course first.', 403, { needsEnrol: true });
    const prog = await ok(supabase.from('course_progress').select('passed_at').eq('enrolment_id', String(e.id)).eq('kind', 'final').eq('ref_id', course.id).limit(1));
    const passed = !!(prog && prog[0] && prog[0].passed_at);
    const mine = await ok(supabase.from('course_payments').select('id,status,created_at,reviewer_note').eq('enrolment_id', String(e.id)).eq('chapter_id', course.id).order('created_at', { ascending: false }).limit(20));
    const last = (mine || [])[0] || null;
    let state;
    if (!passed) state = 'notyet';
    else if (s.certFee <= 0) state = 'free';
    else if ((mine || []).some(x => x.status === 'approved')) state = 'paid';
    else if (last && last.status === 'pending') state = 'pending';
    else if (last && (last.status === 'declined' || last.status === 'revoked')) state = 'declined';
    else state = 'needpay';
    return Object.assign(base, { state, enrol: e, step: { n: 0 }, payment: last ? { status: last.status, createdAt: last.created_at, reviewerNote: last.reviewer_note || '' } : null, tries: (mine || []).length });
  }

  async function chapterState(req, course, chapterId) {
    if (chapterId === course.id) return certState(req, course);
    const owner = core.ownerView(req, isAdmin);
    const chs = await ok(supabase.from('chapters').select('id,module_id,position,title').eq('course_id', course.id));
    const mods = await ok(supabase.from('modules').select('id,position').eq('course_id', course.id));
    const ch = (chs || []).find(x => x.id === chapterId);
    if (!ch) throw bad('Chapter not found.', 404);
    const s = await getSettings();
    const tc = await core.moduleTestCounts(supabase, course.id);
    const steps = core.buildSteps(mods || [], chs || [], tc);
    const step = steps.find(x => x.type === 'chapter' && x.id === chapterId);
    const base = { owner, chapter: { id: ch.id, title: ch.title, n: step.n }, price: s.price, free: s.free, qrUrl: qrUrl(s), qrLink: s.qrLink, alipayName: s.alipayName, note: s.note };
    if (owner) return Object.assign(base, { state: 'preview' });
    const e = (await ok(supabase.from('enrolments').select('*').eq('user_id', req.user.id).eq('course_id', course.id).limit(1)) || [])[0];
    if (!e) throw bad('Please start the course first.', 403, { needsEnrol: true });
    if (e.status !== 'active') throw bad('Your time for this course has ended.', 403, { expired: true });
    const pay = await core.loadPay(supabase, e.id);
    const st = core.statuses(steps, await core.loadProgress(supabase, e.id), pay);
    const mine = await ok(supabase.from('course_payments').select('id,status,created_at,reviewer_note').eq('enrolment_id', String(e.id)).eq('chapter_id', chapterId).order('created_at', { ascending: false }).limit(20));
    const last = (mine || [])[0] || null;
    let state;
    if (step.n <= s.free) state = 'free';
    else if (pay.paid.has(chapterId)) state = 'paid';
    else if (st.map['chapter:' + chapterId] !== 'pay') state = 'notyet';
    else if (last && last.status === 'pending') state = 'pending';
    else if (last && (last.status === 'declined' || last.status === 'revoked')) state = 'declined';
    else state = 'needpay';
    return Object.assign(base, { state, enrol: e, steps, step, payment: last ? { status: last.status, createdAt: last.created_at, reviewerNote: last.reviewer_note || '' } : null, tries: (mine || []).length });
  }

  app.get('/api/courses/:slug/pay/:chapterId', requireAuth, async (req, res) => {
    try {
      if (!UUID.test(req.params.chapterId)) throw bad('Chapter not found.', 404);
      const c = await findCourse(req.params.slug, isAdmin(req.user));
      if (!c) throw bad('Course not found.', 404);
      const o = await chapterState(req, c, req.params.chapterId);
      delete o.enrol; delete o.steps; delete o.step;
      res.json(Object.assign({ success: true }, o));
    } catch (e) { fail(res, e); }
  });

  app.post('/api/courses/:slug/pay/:chapterId/proof', requireAuth, async (req, res) => {
    try {
      if (!UUID.test(req.params.chapterId)) throw bad('Chapter not found.', 404);
      const c = await findCourse(req.params.slug, isAdmin(req.user));
      if (!c) throw bad('Course not found.', 404);
      const o = await chapterState(req, c, req.params.chapterId);
      if (o.cert && o.price <= 0) throw bad('The certificate is free. No payment is needed.');
      if (o.owner) throw bad('In Owner view nothing is charged. Switch to Learner view to test paying.');
      if (!o.qrUrl) throw bad('Payment is not open yet. Please contact support.');
      if (o.state === 'pending') throw bad('Your screenshot is already waiting for approval.');
      if (o.state !== 'needpay' && o.state !== 'declined') throw bad('This chapter does not need a payment right now.');
      if (o.tries >= 10) throw bad('Too many tries for this chapter. Please contact support.');
      const img = readImage((req.body || {}).dataUrl);
      const note = String((req.body || {}).note || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      await ensureBucket();
      const path = 'proofs/' + o.enrol.id + '/' + o.chapter.id + '-' + crypto.randomUUID() + '.' + img.ext;
      const up = await supabase.storage.from(BUCKET).upload(path, img.buf, { contentType: img.type });
      if (up.error) throw new Error(up.error.message);
      const hash = crypto.createHash('sha256').update(img.buf).digest('hex');
      const meta = req.user.user_metadata || {};
      const txn = String((req.body || {}).txnNo || '').replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 40);
      const base = {
        enrolment_id: String(o.enrol.id), user_id: req.user.id, course_id: c.id, chapter_id: o.chapter.id,
        amount_cny: o.price, proof_path: path, proof_hash: hash, payer_note: note, status: 'pending'
      };
      const s0 = await getSettings();
      let ins = await supabase.from('course_payments').insert(Object.assign({}, base, {
        method: 'alipay_qr', pay_to: s0.alipayName || '', qr_path: s0.qrPath || null, txn_no: txn,
        payer_name: String(meta.full_name || '').slice(0, 120), payer_email: String(req.user.email || '').slice(0, 160), payer_phone: String(meta.phone || '').slice(0, 40)
      }));
      if (ins.error && /column/i.test(ins.error.message || '')) ins = await supabase.from('course_payments').insert(base); // run course-pay-tables2.sql to keep the full record
      if (ins.error) {
        await supabase.storage.from(BUCKET).remove([path]);
        if (ins.error.code === '23505') throw bad('Your screenshot is already waiting for approval.');
        throw new Error(ins.error.message);
      }
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  /* ---------- receipts: one shape for the owner screens and the learner screen ---------- */
  const nameCache = new Map();
  async function whoIs(id) {
    const hit = nameCache.get(id);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.v;
    let v = { email: '', name: '', phone: '' };
    try {
      const r = await supabase.auth.admin.getUserById(id);
      const u = r.data && r.data.user, m = (u && u.user_metadata) || {};
      v = { email: u ? u.email : '', name: m.full_name || '', phone: m.phone || '' };
    } catch (e) { /* keep empty */ }
    nameCache.set(id, { at: Date.now(), v });
    return v;
  }
  const receiptNo = id => 'MEP-' + String(id).replace(/-/g, '').slice(0, 8).toUpperCase();

  async function shapeRows(rows, opts) {
    opts = opts || {};
    const cids = [...new Set(rows.map(r => r.course_id))], chids = [...new Set(rows.map(r => r.chapter_id))];
    const courses = {}, chapters = {};
    if (cids.length) (await ok(supabase.from('courses').select('id,title').in('id', cids)) || []).forEach(x => { courses[x.id] = x.title; });
    if (chids.length) (await ok(supabase.from('chapters').select('id,title').in('id', chids)) || []).forEach(x => { chapters[x.id] = x.title; });
    const hashes = [...new Set(rows.map(r => r.proof_hash).filter(Boolean))];
    const seen = {};
    if (hashes.length && opts.owner) (await ok(supabase.from('course_payments').select('id,proof_hash').in('proof_hash', hashes)) || []).forEach(x => { (seen[x.proof_hash] = seen[x.proof_hash] || []).push(x.id); });
    const out = [];
    for (const r of rows) {
      let proofUrl = null, qrUrlSigned = null;
      if (opts.links !== false) {
        const sg = await supabase.storage.from(BUCKET).createSignedUrl(r.proof_path, 3600);
        proofUrl = sg.data ? sg.data.signedUrl : null;
        if (opts.owner && r.qr_path) { const q = await supabase.storage.from(BUCKET).createSignedUrl(r.qr_path, 3600); qrUrlSigned = q.data ? q.data.signedUrl : null; }
      }
      out.push({
        id: r.id, receiptNo: receiptNo(r.id), status: r.status, amount: r.amount_cny, currency: 'CNY',
        method: r.method || 'alipay_qr', payTo: r.pay_to || '', from: r.payer_name || '', payerNote: r.payer_note || '', txnNo: r.txn_no || '',
        createdAt: r.created_at, decidedAt: r.decided_at, reviewerNote: r.reviewer_note || '',
        course: courses[r.course_id] || '', chapter: chapters[r.chapter_id] || (r.chapter_id === r.course_id ? { zh: '课程证书', en: 'Course certificate' } : ''), userId: r.user_id,
        proofUrl, qrUrl: qrUrlSigned, qrKnown: !!r.qr_path,
        duplicate: !!(opts.owner && r.proof_hash && (seen[r.proof_hash] || []).length > 1)
      });
    }
    return out;
  }

  /* ---------- owner: Payments screen ---------- */
  app.get('/api/admin/pay', requireAuth, needAdmin, async (req, res) => {
    try {
      const s = await getSettings();
      const all = await ok(supabase.from('course_payments').select('*').order('created_at', { ascending: false }).limit(5000)) || [];
      const people = new Map();
      for (const r of all) {
        let p = people.get(r.user_id);
        if (!p) { p = { userId: r.user_id, name: '', email: '', phone: '', approved: 0, approvedTotal: 0, revoked: 0, declined: 0, pending: 0, last: r.created_at, _row: r }; people.set(r.user_id, p); }
        if (!p.name && r.payer_name) p.name = r.payer_name;
        if (!p.email && r.payer_email) p.email = r.payer_email;
        if (!p.phone && r.payer_phone) p.phone = r.payer_phone;
        if (r.status === 'approved') { p.approved++; p.approvedTotal += r.amount_cny || 0; }
        else if (r.status === 'revoked') p.revoked++;
        else if (r.status === 'declined') p.declined++;
        else if (r.status === 'pending') p.pending++;
        if (r.created_at > p.last) p.last = r.created_at;
      }
      for (const p of people.values()) {
        if (!p.name || !p.email) { const w = await whoIs(p.userId); p.name = p.name || w.name; p.email = p.email || w.email; p.phone = p.phone || w.phone; }
        delete p._row;
      }
      const list = [...people.values()].sort((a, b) => (b.pending - a.pending) || (a.last < b.last ? 1 : -1));
      const nameOf = id => (people.get(id) || {}).name || (people.get(id) || {}).email || '';
      const pendRows = all.filter(r => r.status === 'pending').reverse();
      const pend = (await shapeRows(pendRows, { owner: true, links: false })).map(x => Object.assign(x, { who: nameOf(x.userId) }));
      res.json({
        success: true,
        settings: { priceCny: s.price, freeChapters: s.free, alipayName: s.alipayName, note: s.note, qrUrl: qrUrl(s), qrLink: s.qrLink },
        totals: { people: list.length, approvedCount: list.reduce((a, p) => a + p.approved, 0), approvedTotal: list.reduce((a, p) => a + p.approvedTotal, 0), pending: pend.length },
        pending: pend, people: list
      });
    } catch (e) { fail(res, e); }
  });

  app.get('/api/admin/pay/user/:userId', requireAuth, needAdmin, async (req, res) => {
    try {
      const rows = await ok(supabase.from('course_payments').select('*').eq('user_id', String(req.params.userId)).order('created_at', { ascending: false }).limit(500)) || [];
      const w = await whoIs(String(req.params.userId));
      const pay = await shapeRows(rows, { owner: true });
      const first = rows.find(r => r.payer_name) || {};
      const person = { userId: req.params.userId, name: first.payer_name || w.name, email: first.payer_email || w.email, phone: first.payer_phone || w.phone };
      const sum = st => pay.filter(x => x.status === st);
      res.json({
        success: true, person, payments: pay,
        totals: { approved: sum('approved').length, approvedTotal: sum('approved').reduce((a, x) => a + x.amount, 0), revoked: sum('revoked').length, declined: sum('declined').length, pending: sum('pending').length }
      });
    } catch (e) { fail(res, e); }
  });

  /* ---------- learner: my own receipts ---------- */
  app.get('/api/pay/my', requireAuth, async (req, res) => {
    try {
      const rows = await ok(supabase.from('course_payments').select('*').eq('user_id', req.user.id).order('created_at', { ascending: false }).limit(500)) || [];
      const pay = await shapeRows(rows, { owner: false });
      const ap = pay.filter(x => x.status === 'approved');
      res.json({ success: true, payments: pay, totals: { approved: ap.length, approvedTotal: ap.reduce((a, x) => a + x.amount, 0), pending: pay.filter(x => x.status === 'pending').length } });
    } catch (e) { fail(res, e); }
  });

  app.get('/api/admin/pay/count', requireAuth, needAdmin, async (req, res) => {
    try {
      const r = await supabase.from('course_payments').select('*', { count: 'exact', head: true }).eq('status', 'pending');
      res.json({ success: true, pending: r.error ? 0 : (r.count || 0) });
    } catch (e) { res.json({ success: true, pending: 0 }); }
  });

  async function saveSettings(patch) {
    const r = await supabase.from('course_pay_settings').upsert(Object.assign({ id: 'main', updated_at: new Date().toISOString() }, patch));
    if (r.error) throw new Error(r.error.message);
  }

  app.put('/api/admin/pay/settings', requireAuth, needAdmin, async (req, res) => {
    try {
      const b = req.body || {};
      const price = Number(b.priceCny), free = Number(b.freeChapters);
      if (!Number.isInteger(price) || price < 1 || price > 100000) throw bad('The price must be a whole number of yuan, from 1 to 100000.');
      if (!Number.isInteger(free) || free < 0 || free > 100) throw bad('Free chapters must be a whole number from 0 to 100.');
      await getSettings();
      await saveSettings({
        price_cny: price, free_chapters: free,
        alipay_name: String(b.alipayName || '').trim().slice(0, 80), note: String(b.note || '').trim().slice(0, 300)
      });
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  app.post('/api/admin/pay/qr', requireAuth, needAdmin, async (req, res) => {
    try {
      const img = readImage((req.body || {}).dataUrl);
      const s = await getSettings();
      await ensureBucket();
      const path = 'qr/alipay-' + Date.now() + '.' + img.ext;
      const up = await supabase.storage.from(BUCKET).upload(path, img.buf, { contentType: img.type });
      if (up.error) throw new Error(up.error.message);
      await saveSettings({ qr_path: path, qr_version: Date.now(), qr_link: '' }); // the old picture stays in storage: old receipts still show it
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  app.delete('/api/admin/pay/qr', requireAuth, needAdmin, async (req, res) => {
    try {
      const s = await getSettings();
      await saveSettings({ qr_path: null, qr_version: Date.now(), qr_link: '' });
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  async function decide(req, res, status) {
    try {
      if (!UUID.test(req.params.id)) throw bad('Payment not found.', 404);
      const reason = String((req.body || {}).reason || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (status === 'declined' && !reason) throw bad('Please write a short reason, so the learner knows what to fix.');
      const upd = await ok(supabase.from('course_payments')
        .update({ status, reviewer_note: reason, decided_at: new Date().toISOString() })
        .eq('id', req.params.id).eq('status', 'pending').select('id'));
      if (!upd || !upd.length) throw bad('This payment was already decided.', 409);
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  }
  // Take an approval back (for example the screenshot turned out to be fake). The chapter locks again and
  // the learner's pass for that chapter is removed, so they must pay again and redo that chapter check.
  app.post('/api/admin/pay/:id/revoke', requireAuth, needAdmin, async (req, res) => {
    try {
      if (!UUID.test(req.params.id)) throw bad('Payment not found.', 404);
      const reason = String((req.body || {}).reason || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!reason) throw bad('Please write a short reason.');
      const upd = await ok(supabase.from('course_payments')
        .update({ status: 'revoked', reviewer_note: reason, decided_at: new Date().toISOString() })
        .eq('id', req.params.id).eq('status', 'approved').select('enrolment_id,chapter_id,user_id,course_id'));
      if (!upd || !upd.length) throw bad('Only an approved payment can be taken back.', 409);
      if (upd[0].chapter_id === upd[0].course_id) await supabase.from('certificates').update({ revoked: true }).eq('user_id', upd[0].user_id).eq('course_id', upd[0].course_id); // a certificate fee taken back cancels the certificate
      const r = await supabase.from('course_progress').delete()
        .eq('enrolment_id', String(upd[0].enrolment_id)).eq('kind', 'chapter').eq('ref_id', upd[0].chapter_id);
      if (r.error) throw new Error(r.error.message);
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });
  app.post('/api/admin/pay/:id/approve', requireAuth, needAdmin, (req, res) => decide(req, res, 'approved'));
  app.post('/api/admin/pay/:id/decline', requireAuth, needAdmin, (req, res) => decide(req, res, 'declined'));
};
