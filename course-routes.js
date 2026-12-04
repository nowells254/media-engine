// course-routes.js: lets people open the courses in the app (Step 3).
// Loaded from index.js with one line:
//   require('./course-routes')(app, { supabase, requireAuth, isAdmin: u => ADMIN_IDS.includes(u.id) });
// Rules in this file:
//  - Learners only see courses whose status is "published". The owner (admin) sees every course, draft or not.
//  - Right answers, teacher notes and production notes are only ever sent to the owner.
//  - Chapter checks, module tests and the final exam for learners come in Step 4. Here the owner can only preview them.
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

  // 1. The list of courses
  app.get('/api/courses', requireAuth, async (req, res) => {
    try {
      const owner = isAdmin(req.user);
      let q = supabase.from('courses').select('id,slug,title,summary,status,deadline_days').order('created_at', { ascending: true });
      if (!owner) q = q.eq('status', 'published');
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const out = [];
      for (const c of data || []) {
        const m = await supabase.from('modules').select('*', { count: 'exact', head: true }).eq('course_id', c.id);
        const ch = await supabase.from('chapters').select('*', { count: 'exact', head: true }).eq('course_id', c.id);
        out.push({ slug: c.slug, title: c.title, summary: c.summary, status: c.status, deadlineDays: c.deadline_days, modules: m.count || 0, chapters: ch.count || 0 });
      }
      res.json({ success: true, isOwner: owner, courses: out });
    } catch (e) { fail(res, e); }
  });

  // 2. One course: its modules, chapters (titles only) and recorded tests
  app.get('/api/courses/:slug', requireAuth, async (req, res) => {
    try {
      const owner = isAdmin(req.user);
      const c = await findCourse(req.params.slug, owner);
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
      const out = {
        success: true, isOwner: owner,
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
      const owner = isAdmin(req.user);
      if (!UUID.test(req.params.id)) return res.status(404).json({ success: false, error: 'Chapter not found.' });
      const c = await findCourse(req.params.slug, owner);
      if (!c) return res.status(404).json({ success: false, error: 'Course not found.' });
      const { data, error } = await supabase.from('chapters').select('*').eq('id', req.params.id).eq('course_id', c.id).limit(1);
      if (error) throw new Error(error.message);
      const ch = data && data[0];
      if (!ch) return res.status(404).json({ success: false, error: 'Chapter not found.' });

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
        success: true, isOwner: owner,
        chapter: {
          id: ch.id, position: ch.position, title: ch.title, moduleId: ch.module_id,
          lesson: content.lesson || [], tryIt: content.try_it || [], hasVideoPlan: !!content.video,
          translations: content.translations || [], meta
        },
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
      if (!isAdmin(req.user)) return res.status(403).json({ success: false, error: 'Not allowed.' });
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
