// course-cert.js: the course certificate (Step 16).
// Loaded from index.js with one line:
//   require('./course-cert')(app, { supabase, requireAuth, isAdmin: u => ADMIN_IDS.includes(u.id) });
// A certificate is issued only to a learner who passed the final exam (and paid the certificate fee, if you set one in the Prices tab).
// It is stored in the same "certificates" table as the Media Engine certificates, so the verify page, the QR code and the
// owner's certificate list / cancel button all work for it too.
const crypto = require('crypto');
const core = require('./course-core');

module.exports = function (app, d) {
  const { supabase, requireAuth, isAdmin } = d;
  class Bad extends Error {}
  const bad = (m, s, x) => { const e = new Bad(m); e.status = s || 400; e.extra = x; return e; };
  function fail(res, e) {
    if (e instanceof Bad) return res.status(e.status).json(Object.assign({ success: false, error: e.message }, e.extra || {}));
    console.error('[course-cert]', e && e.message ? e.message : e);
    res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
  async function ok(q) { const r = await q; if (r.error) throw new Error(r.error.message); return r.data; }
  const ISSUER = process.env.CERT_ISSUER || 'Media Engine';

  async function situation(req, slug) {
    const rows = await ok(supabase.from('courses').select('*').eq('slug', String(slug)).limit(1));
    const course = rows && rows[0];
    if (!course || (course.status !== 'published' && !isAdmin(req.user))) throw bad('Course not found.', 404);
    const owner = core.ownerView(req, isAdmin);
    if (owner) return { owner, course };
    const en = await ok(supabase.from('enrolments').select('*').eq('user_id', req.user.id).eq('course_id', course.id).limit(1));
    if (!en || !en[0]) throw bad('Please start the course first.', 403, { needsEnrol: true });
    const e = en[0];
    const prog = await ok(supabase.from('course_progress').select('best_score,passed_at').eq('enrolment_id', String(e.id)).eq('kind', 'final').eq('ref_id', course.id).limit(1));
    const passed = !!(prog && prog[0] && prog[0].passed_at);
    const s = await ok(supabase.from('course_pay_settings').select('*').eq('id', 'main').limit(1));
    const fee = Number(((s && s[0]) || {}).cert_fee_cny || 0);
    let paid = fee <= 0;
    if (!paid) {
      const p = await supabase.from('course_payments').select('id,status').eq('enrolment_id', String(e.id)).eq('chapter_id', course.id).eq('status', 'approved').limit(1);
      paid = !p.error && !!(p.data && p.data.length);
    }
    const cert = await supabase.from('certificates').select('serial,revoked,created_at,issued_text').eq('user_id', req.user.id).eq('course_id', course.id).order('id', { ascending: false }).limit(1);
    return { owner, course, e, passed, best: prog && prog[0] ? prog[0].best_score : 0, fee, paid, cert: cert.error ? null : ((cert.data && cert.data[0]) || null) };
  }

  app.get('/api/courses/:slug/certificate', requireAuth, async (req, res) => {
    try {
      const x = await situation(req, req.params.slug);
      if (x.owner) return res.json({ success: true, owner: true });
      res.json({ success: true, passed: x.passed, feeCny: x.fee, paid: x.paid, certificate: x.cert ? { serial: x.cert.serial, revoked: !!x.cert.revoked, issued: x.cert.issued_text || '' } : null,
        payId: x.course.id });
    } catch (e) { fail(res, e); }
  });

  app.post('/api/courses/:slug/certificate', requireAuth, async (req, res) => {
    try {
      const x = await situation(req, req.params.slug);
      if (x.owner) throw bad('In Owner view no certificate is issued. Switch to Learner view to test.');
      if (!x.passed) throw bad('Please pass the final exam first.', 403, { needsExam: true });
      if (x.cert) {
        if (x.cert.revoked) throw bad('This certificate was cancelled. Please contact support.', 403);
        return res.json({ success: true, serial: x.cert.serial });
      }
      if (!x.paid) throw bad('Please pay the certificate fee first.', 402, { needsPayment: true, payId: x.course.id });
      const meta = req.user.user_metadata || {};
      const recipient = String(meta.full_name || '').trim();
      if (!recipient) throw bad('Please complete your name in your account details first.', 400);
      const t = x.course.title || {};
      const title = [t.en, t.zh].filter(Boolean).join(' / ').slice(0, 160) || String(x.course.slug);
      const prefix = String(x.course.slug).split('-').map(w => w[0] || '').join('').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'CRS';
      const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', year = new Date().getFullYear();
      for (let i = 0; i < 6; i++) {
        const b = crypto.randomBytes(6); let code = '';
        for (let j = 0; j < 6; j++) code += chars[b[j] % chars.length];
        const serial = prefix + '-' + year + '-' + code;
        const ins = await supabase.from('certificates').insert([{
          serial, user_id: req.user.id, order_id: null, course_id: x.course.id, recipient: recipient.slice(0, 120), title, issuer: ISSUER.slice(0, 120),
          issued_text: new Date().toISOString().slice(0, 10)
        }]);
        if (!ins.error) return res.json({ success: true, serial });
        if (ins.error.code !== '23505') throw new Error(ins.error.message + ' (run course-exam-tables.sql in Supabase)');
      }
      throw new Error('Could not create a certificate number');
    } catch (e) { fail(res, e); }
  });
};
