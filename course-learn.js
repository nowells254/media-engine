// course-learn.js: chapter checks and module tests (Step 4b).
// Loaded from index.js with one line:
//   require('./course-learn')(app, { supabase, requireAuth, isAdmin: u => ADMIN_IDS.includes(u.id) });
// The right answers never leave the server until a test has been handed in.
const core = require('./course-core');
const crypto = require('crypto');

module.exports = function (app, d) {
  const { supabase, requireAuth, isAdmin } = d;
  const { UUID } = core;

  class Bad extends Error {}
  function fail(res, e) {
    if (e instanceof Bad) return res.status(e.status || 400).json(Object.assign({ success: false, error: e.message }, e.extra || {}));
    console.error('[course-learn]', e && e.message ? e.message : e);
    res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
  function bad(msg, status, extra) { const e = new Bad(msg); e.status = status; e.extra = extra; return e; }
  async function ok(q) { const r = await q; if (r.error) throw new Error(r.error.message); return r.data; }

  function shuffle(a) {
    a = a.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  const isListen = q => q.kind === 'listen_choose' || q.kind === 'dictation';
  const isTyped = q => q.kind === 'typed' || q.kind === 'dictation';

  // Picks `n` questions at random. For module tests it makes sure there is at least one listening and one typed question.
  function pick(bank, n, mixed) {
    n = Math.min(n, bank.length);
    let chosen = [];
    const rest = shuffle(bank);
    if (mixed) {
      const take = fn => { const i = rest.findIndex(fn); if (i >= 0 && chosen.length < n) chosen.push(rest.splice(i, 1)[0]); };
      take(isListen);
      if (!chosen.some(isTyped)) take(isTyped);
    }
    while (chosen.length < n && rest.length) chosen.push(rest.shift());
    return shuffle(chosen);
  }

  // Compares typed answers kindly: capitals, spaces, end punctuation and full-width letters do not matter.
  function norm(s) {
    return String(s == null ? '' : s).normalize('NFKC').toLowerCase()
      .replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"')
      .replace(/\s+/g, ' ').trim().replace(/^[\s.,!?;:"'()\-]+|[\s.,!?;:"'()\-]+$/g, '').trim();
  }

  async function findCourse(slug, canDraft) {
    const rows = await ok(supabase.from('courses').select('*').eq('slug', String(slug)).limit(1));
    const c = rows && rows[0];
    if (!c || (c.status !== 'published' && !canDraft)) return null;
    return c;
  }
  async function getEnrolment(userId, course) {
    const rows = await ok(supabase.from('enrolments').select('*').eq('user_id', userId).eq('course_id', course.id).limit(1));
    const e = rows && rows[0];
    if (!e) return null;
    if (e.status === 'active' && e.deadline_at && new Date(e.deadline_at) < new Date()) {
      await supabase.from('enrolments').update({ status: 'expired' }).eq('id', e.id);
      e.status = 'expired';
    }
    return e;
  }

  // Works out who is asking and where they stand. Returns { key, owner, steps, st }
  async function context(req, course) {
    const owner = core.ownerView(req, isAdmin);
    const mods = await ok(supabase.from('modules').select('id,position,test_pass_pct').eq('course_id', course.id));
    const chs = await ok(supabase.from('chapters').select('id,module_id,position').eq('course_id', course.id));
    const tc = await core.moduleTestCounts(supabase, course.id);
    const steps = core.buildSteps(mods || [], chs || [], tc);
    if (owner) return { owner, key: 'owner:' + req.user.id, steps, st: null, mods, tc };
    const e = await getEnrolment(req.user.id, course);
    if (!e) throw bad('Please start the course first.', 403, { needsEnrol: true });
    if (e.status !== 'active') throw bad('Your time for this course has ended.', 403, { expired: true });
    const passed = await core.loadProgress(supabase, e.id);
    const st = core.statuses(steps, passed, await core.loadPay(supabase, e.id));
    return { owner, key: String(e.id), steps, st, mods, tc, passed };
  }

  /* ---- the teacher video: start and finish (the questions open after it) ---- */
  const SECRET = process.env.COURSE_SECRET || process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || 'dev-secret';
  const sign = t => crypto.createHmac('sha256', SECRET).update(t).digest('hex').slice(0, 32);
  // A learner cannot just tap "finished": the video has to run for at least half of its normal length.
  function minSeconds(teach) {
    const chars = (teach.steps || []).reduce((n, s) => n + String(s.zh || '').length, 0);
    return Math.max(20, Math.min(600, Math.round(chars * 0.2 * 0.5)));
  }
  async function teachFor(req, course, chapterId) {
    if (!UUID.test(String(chapterId))) throw bad('Chapter not found.', 404);
    const chs = await ok(supabase.from('chapters').select('id,content').eq('id', chapterId).eq('course_id', course.id).limit(1));
    if (!chs || !chs[0]) throw bad('Chapter not found.', 404);
    const t = (chs[0].content || {}).teach;
    if (!t || !Array.isArray(t.steps) || !t.steps.length) throw bad('This chapter has no teacher video.', 404);
    const cx = await context(req, course);
    if (!cx.owner && ['locked', 'pay'].indexOf(cx.st.map['chapter:' + chapterId]) > -1) throw bad('Pass the earlier steps first.', 403, { locked: true });
    return { t, cx };
  }
  app.post('/api/courses/:slug/chapters/:id/watch/start', requireAuth, async (req, res) => {
    try {
      const course = await findCourse(req.params.slug, isAdmin(req.user));
      if (!course) throw bad('Course not found.', 404);
      const { t, cx } = await teachFor(req, course, req.params.id);
      if (cx.owner) return res.json({ success: true, skip: true });
      const body = req.params.id + '.' + cx.key + '.' + Date.now();
      res.json({ success: true, token: body + '.' + sign(body), minSeconds: minSeconds(t) });
    } catch (e) { fail(res, e); }
  });
  app.post('/api/courses/:slug/chapters/:id/watch/done', requireAuth, async (req, res) => {
    try {
      const course = await findCourse(req.params.slug, isAdmin(req.user));
      if (!course) throw bad('Course not found.', 404);
      const { t, cx } = await teachFor(req, course, req.params.id);
      if (cx.owner) return res.json({ success: true, skip: true });
      const parts = String((req.body || {}).token || '').split('.');
      const sig = parts.pop(), body = parts.join('.');
      if (!sig || sig !== sign(body) || parts[0] !== req.params.id || parts[1] !== cx.key) throw bad('Please watch the video from the start.', 400, { restart: true });
      const secs = (Date.now() - Number(parts[2])) / 1000;
      if (!(secs >= minSeconds(t))) throw bad('Please watch the whole video. The questions open when it ends.', 400, { tooFast: true });
      await markPassed(cx.key, 'video', req.params.id, 0);
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  /* ---- start a test ---- */
  app.post('/api/courses/:slug/quiz/start', requireAuth, async (req, res) => {
    try {
      const course = await findCourse(req.params.slug, isAdmin(req.user));
      if (!course) throw bad('Course not found.', 404);
      const b = req.body || {};
      const kind = b.kind === 'module' ? 'module' : 'chapter';
      if (!UUID.test(String(b.id || ''))) throw bad('Test not found.', 404);
      const cx = await context(req, course);
      if (!cx.owner && ['locked', 'pay'].indexOf(cx.st.map[kind + ':' + b.id]) > -1) throw bad('Pass the earlier steps first.', 403, { locked: true });

      let bank, show, need, label;
      if (kind === 'chapter') {
        const chs = await ok(supabase.from('chapters').select('id,content').eq('id', b.id).eq('course_id', course.id).limit(1));
        if (!chs || !chs[0]) throw bad('Chapter not found.', 404);
        bank = await ok(supabase.from('questions').select('id,kind,body,answer').eq('chapter_id', b.id).eq('scope', 'chapter').limit(500));
        // the questions open only after the learner has watched the teacher video of this chapter
        const tv = (chs[0].content || {}).teach;
        if (!cx.owner && tv && Array.isArray(tv.steps) && tv.steps.length && !(cx.passed && cx.passed.has('video:' + b.id))) throw bad('Please watch the teacher video first.', 403, { needsVideo: true });
        const chk = (chs[0].content || {}).check || {};
        show = Math.min(chk.show || 5, bank.length);
        need = Math.min(chk.pass || Math.ceil(show * 0.8), show);
      } else {
        const m = (cx.mods || []).find(x => x.id === b.id);
        if (!m) throw bad('Module not found.', 404);
        bank = await ok(supabase.from('questions').select('id,kind,body,answer').eq('module_id', b.id).eq('scope', 'module').limit(500));
        show = Math.min(15, bank.length);
        need = Math.ceil(show * (m.test_pass_pct || 70) / 100);
      }
      if (!bank || !bank.length) {
        // Nothing to ask: the chapter counts as finished once the learner says so.
        if (!cx.owner) await markPassed(cx.key, kind, b.id, 0);
        return res.json({ success: true, noCheck: true });
      }
      const chosen = pick(bank, show, kind === 'module');
      const items = chosen.map(q => {
        const n = ((q.body || {}).options || []).length;
        const perm = shuffle(Array.from({ length: n }, (_, i) => i));
        return { q: q.id, perm };
      });
      const rows = await ok(supabase.from('course_attempts').insert({ enrolment_id: cx.key, kind, ref_id: b.id, items }).select('id'));
      const questions = chosen.map((q, i) => {
        const body = q.body || {}, perm = items[i].perm;
        return {
          kind: q.kind,
          stem: body.stem || null,
          options: body.options ? perm.map(k => body.options[k]) : null,
          audioText: isListen(q) ? body.audio_text : null
        };
      });
      res.json({ success: true, attemptId: rows[0].id, kind, need, total: questions.length, questions });
    } catch (e) { fail(res, e); }
  });

  async function markPassed(key, kind, refId, score) {
    const rows = await ok(supabase.from('course_progress').select('id,tries,best_score,passed_at').eq('enrolment_id', key).eq('kind', kind).eq('ref_id', refId).limit(1));
    if (rows && rows[0]) {
      await ok(supabase.from('course_progress').update({ passed_at: rows[0].passed_at || new Date().toISOString(), best_score: Math.max(rows[0].best_score || 0, score), tries: (rows[0].tries || 0) + 1 }).eq('id', rows[0].id));
    } else {
      await ok(supabase.from('course_progress').insert({ enrolment_id: key, kind, ref_id: refId, passed_at: new Date().toISOString(), best_score: score, tries: 1 }));
    }
  }
  async function markTried(key, kind, refId, score) {
    const rows = await ok(supabase.from('course_progress').select('id,tries,best_score').eq('enrolment_id', key).eq('kind', kind).eq('ref_id', refId).limit(1));
    if (rows && rows[0]) await ok(supabase.from('course_progress').update({ best_score: Math.max(rows[0].best_score || 0, score), tries: (rows[0].tries || 0) + 1 }).eq('id', rows[0].id));
    else await ok(supabase.from('course_progress').insert({ enrolment_id: key, kind, ref_id: refId, best_score: score, tries: 1 }));
  }

  /* ---- hand in a test ---- */
  app.post('/api/courses/:slug/quiz/:attempt/submit', requireAuth, async (req, res) => {
    try {
      const course = await findCourse(req.params.slug, isAdmin(req.user));
      if (!course) throw bad('Course not found.', 404);
      if (!UUID.test(String(req.params.attempt))) throw bad('Test not found.', 404);
      const cx = await context(req, course);
      const rows = await ok(supabase.from('course_attempts').select('*').eq('id', req.params.attempt).eq('enrolment_id', cx.key).limit(1));
      const at = rows && rows[0];
      if (!at) throw bad('Test not found.', 404);
      if (at.submitted_at) throw bad('This test was already handed in. Please start a new one.', 400);
      if (Date.now() - new Date(at.created_at).getTime() > 6 * 3600 * 1000) throw bad('This test took too long. Please start a new one.', 400);
      const answers = Array.isArray((req.body || {}).answers) ? req.body.answers : [];
      const ids = at.items.map(x => x.q);
      const qs = await ok(supabase.from('questions').select('id,kind,body,answer').in('id', ids).eq('course_id', course.id));
      const byId = {}; (qs || []).forEach(q => { byId[q.id] = q; });

      let score = 0;
      const results = at.items.map((it, i) => {
        const q = byId[it.q]; if (!q) return { correct: false };
        const a = q.answer || {}, given = answers[i];
        let correct = false, right = null;
        if (q.body && q.body.options) {
          const idx = Number(given);
          const orig = Number.isInteger(idx) && idx >= 0 && idx < it.perm.length ? it.perm[idx] : -1;
          correct = orig === a.correct;
          right = q.body.options[a.correct];
        } else {
          const typed = norm(typeof given === 'string' ? given.slice(0, 300) : '');
          correct = !!typed && (a.accept || []).some(x => norm(x) === typed);
          right = { zh: (a.accept || [])[0] || '', en: (a.accept || [])[0] || '' };
        }
        if (correct) score++;
        return { correct, right, explain: a.explain || null };
      });
      const total = at.items.length;
      let need;
      if (at.kind === 'chapter') {
        const chs = await ok(supabase.from('chapters').select('content').eq('id', at.ref_id).limit(1));
        const chk = ((chs && chs[0] && chs[0].content) || {}).check || {};
        need = Math.min(chk.pass || Math.ceil(total * 0.8), total);
      } else {
        const m = (cx.mods || []).find(x => x.id === at.ref_id);
        need = Math.ceil(total * ((m && m.test_pass_pct) || 70) / 100);
      }
      const passed = score >= need;
      await ok(supabase.from('course_attempts').update({ submitted_at: new Date().toISOString(), score, total, passed }).eq('id', at.id));
      if (!cx.owner) { if (passed) await markPassed(cx.key, at.kind, at.ref_id, score); else await markTried(cx.key, at.kind, at.ref_id, score); }
      res.json({ success: true, score, total, need, passed, results, recorded: !cx.owner });
    } catch (e) { fail(res, e); }
  });
};
