// course-routes.js: lets people open the courses in the app (Step 3).
// Loaded from index.js with one line:
//   require('./course-routes')(app, { supabase, requireAuth, isAdmin: u => ADMIN_IDS.includes(u.id) });
// Rules in this file:
//  - Learners only see courses whose status is "published". The owner (admin) sees every course, draft or not.
//  - Right answers, teacher notes and production notes are only ever sent to the owner.
//  - Chapter checks, module tests and the final exam for learners come in Step 4. Here the owner can only preview them.
const core = require('./course-core');
module.exports = function (app, d) {
  const { supabase, requireAuth, isAdmin } = d;

  function fail(res, e) {
    console.error('[course-routes]', e && e.message ? e.message : e);
    res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // Finds a course by its slug. Learners get nothing for a draft course.
  async function findCourse(slug, owner) {
    const { data, error } = await supabase.from('courses').select('*').eq('slug', String(slug)).limit(1);
    if (error) throw new Error(error.message);
    const c = data && data[0];
    if (!c) return null;
    if (c.status !== 'published' && !owner) return null;
    return c;
  }

  // The learner's place in a course. An enrolment past its deadline is marked "expired".
  async function getEnrolment(userId, course) {
    const { data, error } = await supabase.from('enrolments').select('*').eq('user_id', userId).eq('course_id', course.id).limit(1);
    if (error) throw new Error(error.message);
    const e = data && data[0];
    if (!e) return null;
    if (e.status === 'active' && e.deadline_at && new Date(e.deadline_at) < new Date()) {
      await supabase.from('enrolments').update({ status: 'expired' }).eq('id', e.id);
      e.status = 'expired';
    }
    return e;
  }
  function enrolView(e) { return e ? { status: e.status, enrolledAt: e.enrolled_at, deadlineAt: e.deadline_at } : null; }
  function detailsOf(user) {
    const m = user.user_metadata || {};
    return { fullName: m.full_name || '', country: m.country || '', phone: m.phone || '', dob: m.dob || '', nameLocked: !!m.name_locked_at, email: user.email };
  }
  const COUNTRIES = ['Kenya', 'China', 'United States', 'United Kingdom', 'Nigeria', 'Ghana', 'South Africa', 'Uganda', 'Tanzania', 'India', 'United Arab Emirates', 'Canada', 'Australia', 'Germany', 'Other'];

  // 1. The list of courses
  app.get('/api/courses', requireAuth, async (req, res) => {
    try {
      const owner = core.ownerView(req, isAdmin);
      let q = supabase.from('courses').select('id,slug,title,summary,status,deadline_days').order('created_at', { ascending: true });
      if (!isAdmin(req.user)) q = q.eq('status', 'published');
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const out = [];
      for (const c of data || []) {
        const m = await supabase.from('modules').select('*', { count: 'exact', head: true }).eq('course_id', c.id);
        const ch = await supabase.from('chapters').select('*', { count: 'exact', head: true }).eq('course_id', c.id);
        out.push({ slug: c.slug, title: c.title, summary: c.summary, status: c.status, deadlineDays: c.deadline_days, modules: m.count || 0, chapters: ch.count || 0 });
      }
      res.json({ success: true, isOwner: owner, admin: isAdmin(req.user), courses: out });
    } catch (e) { fail(res, e); }
  });

  // 2. One course: its modules, chapters (titles only) and recorded tests
  app.get('/api/courses/:slug', requireAuth, async (req, res) => {
    try {
      const owner = core.ownerView(req, isAdmin);
      const c = await findCourse(req.params.slug, isAdmin(req.user));
      if (!c) return res.status(404).json({ success: false, error: 'Course not found.' });
      const mods = await supabase.from('modules').select('id,position,title,test_pass_pct').eq('course_id', c.id).order('position');
      const chs = await supabase.from('chapters').select('id,module_id,position,title').eq('course_id', c.id).order('position');
      const cps = await supabase.from('checkpoints').select('position,kind,after_module_id,prompt,max_seconds').eq('course_id', c.id).order('position');
      if (mods.error || chs.error || cps.error) throw new Error((mods.error || chs.error || cps.error).message);
      const modules = (mods.data || []).map(m => ({
        id: m.id, position: m.position, title: m.title, testPassPct: m.test_pass_pct,
        chapters: (chs.data || []).filter(x => x.module_id === m.id).map(x => ({ id: x.id, position: x.position, title: x.title })),
        recordedTests: (cps.data || []).filter(k => k.after_module_id === m.id).map(k => ({ position: k.position, kind: k.kind, prompt: k.prompt, maxSeconds: k.max_seconds }))
      }));
      const enrol = await getEnrolment(req.user.id, c);
      // Which steps are passed, open or locked (learners and the owner's "Learner view")
      let progress = null;
      if (!owner) {
        const tc = await core.moduleTestCounts(supabase, c.id);
        const steps = core.buildSteps(mods.data || [], chs.data || [], tc);
        const passed = enrol && enrol.status === 'active' ? await core.loadProgress(supabase, enrol.id) : new Set();
        const pay = enrol && enrol.status === 'active' ? await core.loadPay(supabase, enrol.id) : { free: 1, price: 125, paid: new Set() };
        const st = core.statuses(steps, passed, pay);
        const locked = !enrol || enrol.status !== 'active';
        const numOf = {}; steps.forEach(x => { if (x.type === 'chapter') numOf[x.id] = x.n; });
        const stat = k => (locked ? 'locked' : st.map[k]);
        modules.forEach(m => {
          m.chapters.forEach(ch => { ch.status = stat('chapter:' + ch.id); ch.n = numOf[ch.id]; ch.free = ch.n <= pay.free; });
          m.test = tc[m.id] ? { status: stat('module:' + m.id), questions: Math.min(15, tc[m.id]) } : null;
        });
        progress = {
          done: locked ? 0 : st.passedCount, total: st.total, allDone: !locked && st.allDone,
          next: locked || !st.current ? null : { type: st.current.type, id: st.current.id }
        };
        progress.pay = { priceCny: pay.price, freeChapters: pay.free };
      }
      const out = {
        success: true, isOwner: owner, admin: isAdmin(req.user), progress, enrolment: enrolView(enrol), details: detailsOf(req.user), countries: COUNTRIES,
        course: { slug: c.slug, title: c.title, summary: c.summary, status: c.status, deadlineDays: c.deadline_days, finalPassPct: c.final_pass_pct, finalAttempts: c.final_attempts },
        modules
      };
      if (owner) {
        // question counts, for the owner's preview
        const counts = {};
        const qs = await supabase.from('questions').select('scope,module_id').eq('course_id', c.id).limit(5000);
        for (const r of qs.data || []) {
          const k = r.scope === 'final' ? 'final' : (r.scope + ':' + r.module_id);
          counts[k] = (counts[k] || 0) + 1;
        }
        out.counts = counts;
      }
      res.json(out);
    } catch (e) { fail(res, e); }
  });

  // 3. One chapter: the lesson itself
  app.get('/api/courses/:slug/chapters/:id', requireAuth, async (req, res) => {
    try {
      const owner = core.ownerView(req, isAdmin);
      if (!UUID.test(req.params.id)) return res.status(404).json({ success: false, error: 'Chapter not found.' });
      const c = await findCourse(req.params.slug, isAdmin(req.user));
      if (!c) return res.status(404).json({ success: false, error: 'Course not found.' });
      const { data, error } = await supabase.from('chapters').select('*').eq('id', req.params.id).eq('course_id', c.id).limit(1);
      if (error) throw new Error(error.message);
      const ch = data && data[0];
      if (!ch) return res.status(404).json({ success: false, error: 'Chapter not found.' });
      let stepInfo = null, payPrice = null, watched = false;
      if (!owner) {
        const enrol = await getEnrolment(req.user.id, c);
        if (!enrol) return res.status(403).json({ success: false, needsEnrol: true, error: 'Please start the course first.' });
        if (enrol.status !== 'active') return res.status(403).json({ success: false, expired: true, error: 'Your time for this course has ended.' });
        const mods2 = await supabase.from('modules').select('id,position').eq('course_id', c.id);
        const chs2 = await supabase.from('chapters').select('id,module_id,position').eq('course_id', c.id);
        const tc = await core.moduleTestCounts(supabase, c.id);
        const steps = core.buildSteps(mods2.data || [], chs2.data || [], tc);
        const passedSet = await core.loadProgress(supabase, enrol.id);
        watched = passedSet.has('video:' + ch.id);
        const st = core.statuses(steps, passedSet, await core.loadPay(supabase, enrol.id));
        const payRules = await core.loadPay(supabase, enrol.id); payPrice = payRules.price;
        const me = st.map['chapter:' + ch.id];
        if (me === 'pay') return res.status(403).json({ success: false, needsPayment: true, chapterId: ch.id, error: 'Please unlock this chapter first.' });
        if (me === 'locked') return res.status(403).json({ success: false, locked: true, error: 'Pass the earlier steps first.' });
        const i = steps.findIndex(x => x.type === 'chapter' && x.id === ch.id);
        const nx = steps[i + 1];
        stepInfo = { status: me, nextStep: nx ? { type: nx.type, id: nx.id, status: st.map[nx.type + ':' + nx.id] } : { type: 'final', id: null, status: st.allDone ? 'current' : 'locked' } };
      }

      // previous and next chapter (in course order)
      const all = await supabase.from('chapters').select('id,position,title').eq('course_id', c.id).order('position');
      const list = all.data || [];
      const i = list.findIndex(x => x.id === ch.id);
      const content = Object.assign({}, ch.content || {});
      const meta = {
        studyMinutes: content.study_minutes || null,
        check: content.check ? { show: content.check.show, pass: content.check.pass } : null
      };
      const out = {
        success: true, isOwner: owner, admin: isAdmin(req.user),
        chapter: {
          id: ch.id, position: ch.position, title: ch.title, moduleId: ch.module_id,
          lesson: content.lesson || [], tryIt: content.try_it || [], hasVideoPlan: !!content.video,
          translations: content.translations || [], meta,
          teach: content.teach && Array.isArray(content.teach.steps) ? content.teach : null,
          teachWatched: owner ? true : watched
        },
        step: stepInfo, payPrice: payPrice,
        prev: i > 0 ? { id: list[i - 1].id, title: list[i - 1].title } : null,
        next: i >= 0 && i < list.length - 1 ? { id: list[i + 1].id, title: list[i + 1].title } : null
      };
      if (owner) {
        // owner only: notes for the teacher and for the media production, and the chapter check with right answers
        out.chapter.teacherNote = content.teacher_note || null;
        out.chapter.mediaNote = content.media || null;
        out.chapter.videoPlan = content.video || null; // the written plan for the video, not a real video yet
        const qs = await supabase.from('questions').select('id,kind,body,answer').eq('chapter_id', ch.id);
        out.chapter.checkQuestions = qs.data || [];
      }
      res.json(out);
    } catch (e) { fail(res, e); }
  });

  // 4. Owner only: preview a module test or the final exam, with right answers
  app.get('/api/courses/:slug/questions', requireAuth, async (req, res) => {
    try {
      if (!core.ownerView(req, isAdmin)) return res.status(403).json({ success: false, error: 'Not allowed.' });
      const c = await findCourse(req.params.slug, true);
      if (!c) return res.status(404).json({ success: false, error: 'Course not found.' });
      const scope = req.query.scope === 'final' ? 'final' : 'module';
      let q = supabase.from('questions').select('id,kind,body,answer,module_id').eq('course_id', c.id).eq('scope', scope).limit(2000);
      if (scope === 'module') {
        if (!UUID.test(String(req.query.module || ''))) return res.status(400).json({ success: false, error: 'Module missing.' });
        q = q.eq('module_id', req.query.module);
      }
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      res.json({ success: true, questions: data || [] });
    } catch (e) { fail(res, e); }
  });

  // 4b. Start the course. The learner confirms the official details that will appear on the certificate.
  app.post('/api/courses/:slug/enrol', requireAuth, async (req, res) => {
    try {
      const c = await findCourse(req.params.slug, isAdmin(req.user));
      if (!c) return res.status(404).json({ success: false, error: 'Course not found.' });
      const b = req.body || {};
      const clean = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
      const meta = Object.assign({}, req.user.user_metadata || {});
      const locked = !!meta.name_locked_at;
      const legalName = locked ? clean(meta.full_name, 80) : clean(b.legalName, 80);
      // once the account exists its details are locked: they are taken from the account, not from the form
      const country = (locked && meta.country) ? clean(meta.country, 60) : clean(b.country, 60), phone = (locked && meta.phone) ? clean(meta.phone, 30) : clean(b.phone, 30), dob = (locked && meta.dob) ? clean(meta.dob, 10) : clean(b.dob, 10);
      if (legalName.length < 2) return res.status(400).json({ success: false, error: 'Please enter your full legal name.' });
      if (!COUNTRIES.includes(country)) return res.status(400).json({ success: false, error: 'Please choose your country.' });
      if (phone.length < 5) return res.status(400).json({ success: false, error: 'Please enter your phone number.' });
      if (dob) {
        const t = Date.parse(dob + 'T00:00:00Z');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || isNaN(t) || t > Date.now() || t < Date.parse('1900-01-01T00:00:00Z')) return res.status(400).json({ success: false, error: 'Please check your date of birth.' });
      }
      if (b.confirm !== true) return res.status(400).json({ success: false, error: 'Please tick the box to confirm your details.' });

      let enrol = await getEnrolment(req.user.id, c);
      if (!enrol) {
        const deadline = new Date(Date.now() + (c.deadline_days || 60) * 86400000).toISOString();
        const ins = await supabase.from('enrolments').insert({ user_id: req.user.id, course_id: c.id, status: 'active', deadline_at: deadline }).select('*');
        if (ins.error) throw new Error(ins.error.message);
        enrol = ins.data && ins.data[0];
      }
      // Save the official details. The name is locked from now on; changes go through support.
      const next = Object.assign(meta, { full_name: legalName, country, phone, dob: dob || meta.dob || '' });
      if (!locked) next.name_locked_at = new Date().toISOString();
      const up = await supabase.auth.admin.updateUserById(req.user.id, { user_metadata: next });
      if (up.error) throw new Error(up.error.message);
      res.json({ success: true, enrolment: enrolView(enrol) });
    } catch (e) { fail(res, e); }
  });

  // 4c. Owner only: wipe the owner's own test progress, so the course can be tried again as a brand new learner
  app.post('/api/courses/:slug/reset-test', requireAuth, async (req, res) => {
    try {
      if (!isAdmin(req.user)) return res.status(403).json({ success: false, error: 'Not allowed.' });
      const c = await findCourse(req.params.slug, true);
      if (!c) return res.status(404).json({ success: false, error: 'Course not found.' });
      const e = await getEnrolment(req.user.id, c);
      if (e) {
        for (const t of ['course_progress', 'course_attempts', 'course_payments']) {
          const r = await supabase.from(t).delete().eq('enrolment_id', String(e.id));
          if (r.error) throw new Error(r.error.message);
        }
        const r2 = await supabase.from('enrolments').delete().eq('id', e.id);
        if (r2.error) throw new Error(r2.error.message);
      }
      const meta = Object.assign({}, req.user.user_metadata || {}); delete meta.name_locked_at;
      await supabase.auth.admin.updateUserById(req.user.id, { user_metadata: meta });
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  // 5. Owner only: publish a course, or turn it back into a draft
  app.post('/api/courses/:slug/status', requireAuth, async (req, res) => {
    try {
      if (!isAdmin(req.user)) return res.status(403).json({ success: false, error: 'Not allowed.' });
      const status = req.body && req.body.status;
      if (status !== 'published' && status !== 'draft') return res.status(400).json({ success: false, error: 'Status must be published or draft.' });
      const c = await findCourse(req.params.slug, true);
      if (!c) return res.status(404).json({ success: false, error: 'Course not found.' });
      const { error } = await supabase.from('courses').update({ status }).eq('id', c.id);
      if (error) throw new Error(error.message);
      res.json({ success: true, status });
    } catch (e) { fail(res, e); }
  });
};
