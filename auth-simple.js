// auth-simple.js: accounts without email verification or OTP.
// Add to index.js, right under the other course lines:
//   require('./auth-simple')(app, { supabase, requireAuth, isAdmin: u => ADMIN_IDS.includes(u.id) });
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { authClient } = require('./supabaseClient');

module.exports = function (app, { supabase, requireAuth, isAdmin }) {
  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: true, legacyHeaders: false, message: { success: false, error: 'Too many attempts. Please wait a few minutes and try again.' } });
  const bad = (res, msg, code) => res.status(code || 400).json({ success: false, error: msg });
  const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const newCode = () => { const b = crypto.randomBytes(12); let s = ''; for (let i = 0; i < 12; i++) s += ALPHA[b[i] % ALPHA.length]; return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8); };
  const norm = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const hashCode = (id, code) => crypto.createHash('sha256').update(id + ':' + norm(code)).digest('hex');
  const tempPass = () => { const a = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789', b = crypto.randomBytes(10); let s = ''; for (let i = 0; i < 10; i++) s += a[b[i] % a.length]; return s; };
  const KEY = crypto.createHash('sha256').update('rc:' + (process.env.COURSE_SECRET || process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || 'dev-secret')).digest();
  const enc = t => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv), d = Buffer.concat([c.update(t, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]).toString('base64'); };
  const dec = b => { try { const x = Buffer.from(b, 'base64'), c = crypto.createDecipheriv('aes-256-gcm', KEY, x.subarray(0, 12)); c.setAuthTag(x.subarray(12, 28)); return Buffer.concat([c.update(x.subarray(28)), c.final()]).toString('utf8'); } catch (e) { return ''; } };
  const goodEmail = e => /^\S+@\S+\.\S+$/.test(String(e || ''));

  async function findByEmail(email) {
    const want = String(email).trim().toLowerCase();
    for (let page = 1; page <= 50; page++) {
      const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
      if (error || !data || !data.users || !data.users.length) return null;
      const u = data.users.find(x => String(x.email || '').toLowerCase() === want);
      if (u) return u;
      if (data.users.length < 200) return null;
    }
    return null;
  }
  async function setCode(user) {
    const code = newCode();
    const r = await supabase.auth.admin.updateUserById(user.id, { app_metadata: Object.assign({}, user.app_metadata || {}, { rc_hash: hashCode(user.id, code), rc_enc: enc(code) }) });
    if (r.error) throw r.error;
    return code;
  }
  const shape = s => s ? { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at } : null;

  // 1. Create an account: no email check, no code. The person is logged in at once and gets a recovery code.
  app.post('/api/auth/signup', limiter, async (req, res) => {
    try {
      const b = req.body || {};
      const email = String(b.email || '').trim(), password = String(b.password || ''), fullName = String(b.fullName || '').trim();
      if (!email || !password || !fullName) return bad(res, 'Name, email and password are required.');
      if (!goodEmail(email)) return bad(res, 'Please enter a valid email address.');
      if (password.length < 8) return bad(res, 'Password must be at least 8 characters.');
      if (!b.acceptedTerms) return bad(res, 'You must accept the Terms of Service.');
      const made = await supabase.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { full_name: fullName, phone: String(b.phone || ''), country: String(b.country || ''), accepted_terms_at: new Date().toISOString(), name_locked_at: new Date().toISOString() }
      });
      if (made.error) {
        const m = String(made.error.message || '');
        if (/already|registered|exists/i.test(m)) return bad(res, 'This email is already registered. Please log in instead.');
        return bad(res, m);
      }
      const code = await setCode(made.data.user);
      const login = await authClient().auth.signInWithPassword({ email, password });
      if (login.error) return res.json({ success: true, recoveryCode: code, session: null });
      res.json({ success: true, recoveryCode: code, session: shape(login.data.session), name: fullName, email });
    } catch (e) { console.error('signup', e.message); bad(res, 'Something went wrong. Please try again.', 500); }
  });

  // 2. Log in. Accounts made earlier that never confirmed their email are confirmed here.
  app.post('/api/auth/login', limiter, async (req, res) => {
    try {
      const email = String((req.body || {}).email || '').trim(), password = String((req.body || {}).password || '');
      if (!email || !password) return bad(res, 'Please enter your email and password.');
      let r = await authClient().auth.signInWithPassword({ email, password });
      if (r.error && /not confirmed/i.test(r.error.message || '')) {
        const u = await findByEmail(email);
        if (u) { await supabase.auth.admin.updateUserById(u.id, { email_confirm: true }); r = await authClient().auth.signInWithPassword({ email, password }); }
      }
      if (r.error) return bad(res, /invalid/i.test(r.error.message || '') ? 'Invalid login credentials' : r.error.message);
      const md = (r.data.user && r.data.user.user_metadata) || {};
      res.json({ success: true, session: shape(r.data.session), name: md.full_name || '', email });
    } catch (e) { console.error('login', e.message); bad(res, 'Something went wrong. Please try again.', 500); }
  });

  // 3. Keep people logged in: swap the long-life refresh key for a fresh session.
  app.post('/api/auth/refresh', limiter, async (req, res) => {
    try {
      const rt = String((req.body || {}).refresh_token || '');
      if (!rt) return bad(res, 'Please log in again.', 401);
      const r = await authClient().auth.refreshSession({ refresh_token: rt });
      if (r.error || !r.data || !r.data.session) return bad(res, 'Please log in again.', 401);
      const md = (r.data.user && r.data.user.user_metadata) || {};
      res.json({ success: true, session: shape(r.data.session), name: md.full_name || '', email: r.data.user && r.data.user.email });
    } catch (e) { bad(res, 'Please log in again.', 401); }
  });

  // 4. Forgot the password: email + recovery code + new password. A new recovery code is given afterwards.
  app.post('/api/auth/recover', limiter, async (req, res) => {
    try {
      const b = req.body || {}; const email = String(b.email || '').trim(), code = b.code, pw = String(b.newPassword || '');
      if (!goodEmail(email) || !norm(code)) return bad(res, 'Please enter your email and your recovery code.');
      if (pw.length < 8) return bad(res, 'Password must be at least 8 characters.');
      const u = await findByEmail(email);
      const want = u && u.app_metadata && u.app_metadata.rc_hash;
      const ok = want && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(hashCode(u.id, code)));
      if (!ok) return bad(res, 'The email or the recovery code is not correct.');
      const up = await supabase.auth.admin.updateUserById(u.id, { password: pw, email_confirm: true });
      if (up.error) return bad(res, up.error.message);
      res.json({ success: true, recoveryCode: (u.app_metadata && u.app_metadata.rc_enc && dec(u.app_metadata.rc_enc)) || await setCode(u) });
    } catch (e) { console.error('recover', e.message); bad(res, 'Something went wrong. Please try again.', 500); }
  });

  // 5a. A logged-in person can always see their recovery code (made on the spot for older accounts).
  app.get('/api/auth/recovery-code', requireAuth, async (req, res) => {
    try {
      const md = req.user.app_metadata || {}; let code = md.rc_enc ? dec(md.rc_enc) : '';
      if (!code || hashCode(req.user.id, code) !== md.rc_hash) code = await setCode(req.user);
      res.json({ success: true, recoveryCode: code });
    } catch (e) { bad(res, 'Something went wrong. Please try again.', 500); }
  });

  // 5b. A logged-in person can make a brand new recovery code (needs the password).
  app.post('/api/auth/recovery-code', requireAuth, limiter, async (req, res) => {
    try {
      const pw = String((req.body || {}).password || '');
      const chk = await authClient().auth.signInWithPassword({ email: req.user.email, password: pw });
      if (chk.error) return bad(res, 'The password is not correct.');
      res.json({ success: true, recoveryCode: await setCode(req.user) });
    } catch (e) { bad(res, 'Something went wrong. Please try again.', 500); }
  });

  // 5c. The person's official details (the name, country and phone are locked once the account exists).
  app.get('/api/auth/details', requireAuth, (req, res) => {
    const m = req.user.user_metadata || {};
    res.json({ success: true, email: req.user.email, name: m.full_name || '', phone: m.phone || '', country: m.country || '', dob: m.dob || '', locked: !!m.name_locked_at });
  });

  // 5d. Owner: correct a person's locked details (for example a spelling mistake in the name).
  app.post('/api/admin/users/:id/details', requireAuth, async (req, res) => {
    try {
      if (!isAdmin(req.user)) return bad(res, 'Not allowed.', 403);
      const id = String(req.params.id || ''); if (!/^[0-9a-f-]{30,40}$/i.test(id)) return bad(res, 'Unknown person.', 404);
      const got = await supabase.auth.admin.getUserById(id); if (got.error || !got.data || !got.data.user) return bad(res, 'Unknown person.', 404);
      const b = req.body || {}, cl = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
      const name = cl(b.fullName, 80); if (name.length < 2) return bad(res, 'Please enter the full name.');
      const dob = cl(b.dob, 10); if (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return bad(res, 'Date of birth must look like 2000-01-31.');
      const old = got.data.user.user_metadata || {};
      const meta = Object.assign({}, old, { full_name: name, phone: cl(b.phone, 30) || old.phone || '', country: cl(b.country, 60) || old.country || '', dob: dob || old.dob || '' });
      if (!meta.name_locked_at) meta.name_locked_at = new Date().toISOString();
      const up = await supabase.auth.admin.updateUserById(id, { user_metadata: meta });
      if (up.error) return bad(res, up.error.message);
      res.json({ success: true });
    } catch (e) { bad(res, 'Something went wrong. Please try again.', 500); }
  });

  // 6. Owner: give a person a new temporary password (they cannot get in and have no recovery code).
  app.post('/api/admin/users/:id/reset-password', requireAuth, async (req, res) => {
    try {
      if (!isAdmin(req.user)) return bad(res, 'Not allowed.', 403);
      const id = String(req.params.id || '');
      if (!/^[0-9a-f-]{30,40}$/i.test(id)) return bad(res, 'Unknown person.', 404);
      const got = await supabase.auth.admin.getUserById(id);
      if (got.error || !got.data || !got.data.user) return bad(res, 'Unknown person.', 404);
      const pass = tempPass();
      const up = await supabase.auth.admin.updateUserById(id, { password: pass, email_confirm: true });
      if (up.error) return bad(res, up.error.message);
      res.json({ success: true, email: got.data.user.email, password: pass });
    } catch (e) { bad(res, 'Something went wrong. Please try again.', 500); }
  });
};
