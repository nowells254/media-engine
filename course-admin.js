// course-admin.js: the owner's course editor (change, add, delete, reorder).
// Loaded from index.js with one line:
//   require('./course-admin')(app, { supabase, requireAuth, isAdmin: u => ADMIN_IDS.includes(u.id) });
// EVERY route here is for the owner only. A learner who tries any of them gets "Not allowed."
module.exports = function (app, d) {
  const { supabase, requireAuth, isAdmin } = d;

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function owner(req, res, next) {
    if (!isAdmin(req.user)) return res.status(403).json({ success: false, error: 'Not allowed.' });
    next();
  }
  const guard = [requireAuth, owner];

  class Bad extends Error {}
  function fail(res, e) {
    if (e instanceof Bad) return res.status(400).json({ success: false, error: e.message });
    console.error('[course-admin]', e && e.message ? e.message : e);
    res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
  async function ok(q) {
    const r = await q;
    if (r.error) throw new Error(r.error.message);
    return r.data;
  }
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

  /* ---------- teacher video scripts (content.teach) ---------- */
  const TEACH_KINDS = ['title', 'point', 'words', 'card', 'eg', 'table', 'hl', 'pair', 'fix', 'tip', 'chips', 'build'];
  function cleanDeep(v, depth) {
    if (depth > 6) throw new Bad('A teacher script is nested too deeply.');
    if (typeof v === 'string') return v.slice(0, 700);
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    if (Array.isArray(v)) { if (v.length > 60) throw new Bad('A list in a teacher script is too long.'); return v.map(x => cleanDeep(x, depth + 1)); }
    if (v && typeof v === 'object') { const o = {}; Object.keys(v).slice(0, 20).forEach(k => { o[String(k).slice(0, 30)] = cleanDeep(v[k], depth + 1); }); return o; }
    return null;
  }
  function validateTeach(t, where) {
    if (!t || typeof t !== 'object' || !Array.isArray(t.steps) || !t.steps.length) throw new Bad(where + ': the teacher script needs a list of steps.');
    if (t.steps.length > 200) throw new Bad(where + ': too many steps (200 at most).');
    const steps = t.steps.map((st, i) => {
      if (!st || typeof st.zh !== 'string' || !st.zh.trim()) throw new Bad(where + ', step ' + (i + 1) + ': the spoken text (zh) is missing.');
      if (typeof st.en !== 'string') throw new Bad(where + ', step ' + (i + 1) + ': the English subtitle (en) is missing.');
      const out = { zh: st.zh.slice(0, 900), en: st.en.slice(0, 1200) };
      if (st.scene) out.scene = cleanDeep(st.scene, 0);
      if (st.show !== undefined && st.show !== null) {
        const list = Array.isArray(st.show) ? st.show : [st.show];
        list.forEach(it => { if (!it || TEACH_KINDS.indexOf(it.k) < 0) throw new Bad(where + ', step ' + (i + 1) + ': unknown board item "' + (it && it.k) + '".'); });
        out.show = cleanDeep(Array.isArray(st.show) ? st.show : st.show, 0);
      }
      return out;
    });
    const out = { steps };
    if (t.outro) out.outro = cleanDeep(t.outro, 0);
    if (JSON.stringify(out).length > 150000) throw new Bad(where + ': the teacher script is too big.');
    return out;
  }

  /* ---------- checking what the owner sends ---------- */
  function bi(v, what, needZh) {
    if (!v || typeof v !== 'object') throw new Bad(what + ' is missing.');
    const zh = str(v.zh, 300).trim(), en = str(v.en, 300).trim();
    if (needZh && !zh) throw new Bad(what + ': the Chinese text is required.');
    return { zh, en };
  }
  function biLong(v, n) {
    v = v && typeof v === 'object' ? v : {};
    return { zh: str(v.zh, n).trim(), en: str(v.en, n).trim() };
  }
  function strList(a, maxItems, maxLen, what) {
    if (a === undefined || a === null) return undefined;
    if (!Array.isArray(a) || a.length > maxItems) throw new Bad(what + ': too many lines.');
    return a.map(x => { if (typeof x !== 'string') throw new Bad(what + ': text expected.'); return x.slice(0, maxLen); });
  }
  function blocks(list, what) {
    if (!Array.isArray(list)) throw new Bad(what + ' must be a list.');
    if (list.length > 300) throw new Bad(what + ': too many blocks (most is 300).');
    return list.map((b, i) => {
      const w = what + ' block ' + (i + 1);
      if (!b || typeof b !== 'object') throw new Bad(w + ' is not valid.');
      if (b.t === 'p') {
        const o = { t: 'p', text: str(b.text, 6000) };
        if (typeof b.text_en === 'string' && b.text_en.trim()) o.text_en = str(b.text_en, 6000);
        return o;
      }
      if (b.t === 'ul' || b.t === 'ol') {
        const o = { t: b.t, items: strList(b.items, 100, 1500, w) || [] };
        const en = strList(b.items_en, 100, 1500, w);
        if (en && en.some(x => x.trim())) o.items_en = en;
        return o;
      }
      if (b.t === 'table') {
        const head = strList(b.head, 12, 300, w) || [];
        if (!Array.isArray(b.rows) || b.rows.length > 200) throw new Bad(w + ': table has too many rows (most is 200).');
        const rows = b.rows.map(r => strList(r, 12, 1500, w) || []);
        const o = { t: 'table', head, rows };
        const hen = strList(b.head_en, 12, 300, w);
        if (hen && Array.isArray(b.rows_en) && b.rows_en.length <= 200) {
          o.head_en = hen;
          o.rows_en = b.rows_en.map(r => strList(r, 12, 1500, w) || []);
        }
        return o;
      }
      throw new Bad(w + ': unknown type.');
    });
  }

  /* ---------- keeping the numbers in order ---------- */
  // Modules are numbered 1, 2, 3 ... Chapters are numbered across the whole course (Chapter 1 to 31).
  // Two passes, so a number is never used twice at the same moment.
  async function setPositions(table, rows) {
    const todo = rows.filter((r, i) => r.position !== i + 1);
    for (let i = 0; i < todo.length; i++) await ok(supabase.from(table).update({ position: 1000000 + i }).eq('id', todo[i].id));
    for (const r of todo) await ok(supabase.from(table).update({ position: rows.indexOf(r) + 1 }).eq('id', r.id));
  }
  async function renumber(courseId) {
    const mods = (await ok(supabase.from('modules').select('id,position').eq('course_id', courseId).order('position'))) || [];
    await setPositions('modules', mods);
    const mpos = {}; mods.forEach((m, i) => { mpos[m.id] = i + 1; });
    const chs = (await ok(supabase.from('chapters').select('id,module_id,position').eq('course_id', courseId))) || [];
    chs.sort((a, b) => (mpos[a.module_id] - mpos[b.module_id]) || (a.position - b.position));
    await setPositions('chapters', chs);
  }
  async function swapPositions(table, a, b) {
    await ok(supabase.from(table).update({ position: 2000000 }).eq('id', a.id));
    await ok(supabase.from(table).update({ position: a.position }).eq('id', b.id));
    await ok(supabase.from(table).update({ position: b.position }).eq('id', a.id));
  }

  async function courseBySlug(slug) {
    const rows = await ok(supabase.from('courses').select('*').eq('slug', String(slug)).limit(1));
    return rows && rows[0] ? rows[0] : null;
  }
  async function oneRow(table, id) {
    if (!UUID.test(String(id))) return null;
    const rows = await ok(supabase.from(table).select('*').eq('id', id).limit(1));
    return rows && rows[0] ? rows[0] : null;
  }
  async function hasLearners(courseId) {
    const r = await supabase.from('enrolments').select('*', { count: 'exact', head: true }).eq('course_id', courseId);
    return (r.count || 0) > 0;
  }

  /* ---------- courses ---------- */
  app.post('/api/admin/courses', ...guard, async (req, res) => {
    try {
      const b = req.body || {};
      const slug = str(b.slug, 60).trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{2,59}$/.test(slug)) throw new Bad('The short name (slug) must be 3 to 60 letters, numbers or dashes, for example advanced-grammar.');
      if (await courseBySlug(slug)) throw new Bad('A course with that short name already exists.');
      const title = bi(b.title, 'Title', true);
      const rows = await ok(supabase.from('courses').insert({ slug, title, summary: biLong(b.summary, 600), status: 'draft' }).select('id'));
      res.json({ success: true, slug, id: rows[0].id });
    } catch (e) { fail(res, e); }
  });

  app.put('/api/admin/courses/:slug', ...guard, async (req, res) => {
    try {
      const c = await courseBySlug(req.params.slug);
      if (!c) throw new Bad('Course not found.');
      const b = req.body || {};
      const int = (v, lo, hi, what) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new Bad(what + ' must be a whole number from ' + lo + ' to ' + hi + '.'); return n; };
      const f = {
        title: bi(b.title, 'Title', true), summary: biLong(b.summary, 600),
        deadline_days: int(b.deadlineDays, 1, 730, 'Deadline (days)'),
        final_pass_pct: int(b.finalPassPct, 1, 100, 'Final pass mark'),
        final_attempts: int(b.finalAttempts, 1, 20, 'Final attempts')
      };
      await ok(supabase.from('courses').update(f).eq('id', c.id));
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  // Deleting a whole course is only possible while nobody has started it.
  app.delete('/api/admin/courses/:slug', ...guard, async (req, res) => {
    try {
      const c = await courseBySlug(req.params.slug);
      if (!c) throw new Bad('Course not found.');
      if (await hasLearners(c.id)) throw new Bad('Learners have already started this course, so it cannot be deleted. Make it a draft instead.');
      await ok(supabase.from('questions').delete().eq('course_id', c.id));
      await ok(supabase.from('checkpoints').delete().eq('course_id', c.id));
      await ok(supabase.from('chapters').delete().eq('course_id', c.id));
      await ok(supabase.from('modules').delete().eq('course_id', c.id));
      await ok(supabase.from('courses').delete().eq('id', c.id));
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  /* ---------- modules ---------- */
  app.post('/api/admin/courses/:slug/modules', ...guard, async (req, res) => {
    try {
      const c = await courseBySlug(req.params.slug);
      if (!c) throw new Bad('Course not found.');
      const title = bi((req.body || {}).title, 'Module title', true);
      const mods = await ok(supabase.from('modules').select('position').eq('course_id', c.id));
      const next = (mods || []).reduce((m, r) => Math.max(m, r.position), 0) + 1;
      const rows = await ok(supabase.from('modules').insert({ course_id: c.id, position: next, title, test_pass_pct: 70 }).select('id'));
      res.json({ success: true, id: rows[0].id });
    } catch (e) { fail(res, e); }
  });

  app.put('/api/admin/modules/:id', ...guard, async (req, res) => {
    try {
      const m = await oneRow('modules', req.params.id);
      if (!m) throw new Bad('Module not found.');
      const b = req.body || {};
      const pct = Number(b.testPassPct);
      if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw new Bad('Pass mark must be a whole number from 1 to 100.');
      await ok(supabase.from('modules').update({ title: bi(b.title, 'Module title', true), test_pass_pct: pct }).eq('id', m.id));
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  app.delete('/api/admin/modules/:id', ...guard, async (req, res) => {
    try {
      const m = await oneRow('modules', req.params.id);
      if (!m) throw new Bad('Module not found.');
      const cps = await supabase.from('checkpoints').select('*', { count: 'exact', head: true }).eq('after_module_id', m.id);
      if (cps.count) throw new Bad('This module has a recorded test after it. Remove or move that test first.');
      try {
        // exam questions that were tagged with this module stay in the final exam
        await ok(supabase.from('questions').update({ module_id: null }).eq('module_id', m.id).eq('scope', 'final'));
        await ok(supabase.from('questions').delete().eq('module_id', m.id));
        await ok(supabase.from('chapters').delete().eq('module_id', m.id));
        await ok(supabase.from('modules').delete().eq('id', m.id));
      } catch (e) { throw new Bad('Could not delete it. Learners may already have progress in this module.'); }
      await renumber(m.course_id);
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  app.post('/api/admin/modules/:id/move', ...guard, async (req, res) => {
    try {
      const m = await oneRow('modules', req.params.id);
      if (!m) throw new Bad('Module not found.');
      const dir = Number((req.body || {}).dir) < 0 ? -1 : 1;
      const mods = (await ok(supabase.from('modules').select('id,position').eq('course_id', m.course_id).order('position'))) || [];
      const i = mods.findIndex(x => x.id === m.id), j = i + dir;
      if (j < 0 || j >= mods.length) return res.json({ success: true });
      await swapPositions('modules', mods[i], mods[j]);
      await renumber(m.course_id);
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  /* ---------- chapters ---------- */
  app.post('/api/admin/modules/:id/chapters', ...guard, async (req, res) => {
    try {
      const m = await oneRow('modules', req.params.id);
      if (!m) throw new Bad('Module not found.');
      const title = bi((req.body || {}).title, 'Chapter title', true);
      const content = { study_minutes: 30, lesson: [{ t: 'p', text: '' }], try_it: [], check: { bank: 10, show: 5, pass: 4 } };
      const temp = 900000 + Math.floor(Math.random() * 90000);
      const rows = await ok(supabase.from('chapters').insert({ course_id: m.course_id, module_id: m.id, position: temp, title, content }).select('id'));
      await renumber(m.course_id);
      res.json({ success: true, id: rows[0].id });
    } catch (e) { fail(res, e); }
  });

  app.put('/api/admin/chapters/:id', ...guard, async (req, res) => {
    try {
      const ch = await oneRow('chapters', req.params.id);
      if (!ch) throw new Bad('Chapter not found.');
      const b = req.body || {};
      const content = Object.assign({}, ch.content || {});
      const c = b.content || {};
      if (c.lesson !== undefined) content.lesson = blocks(c.lesson, 'Lesson');
      if (c.try_it !== undefined) content.try_it = blocks(c.try_it, 'Try it');
      if (c.teach !== undefined) { if (c.teach === null) delete content.teach; else content.teach = validateTeach(c.teach, 'Teacher video'); }
      if (c.study_minutes !== undefined) {
        const n = Number(c.study_minutes);
        if (!Number.isInteger(n) || n < 1 || n > 600) throw new Bad('Study minutes must be a whole number from 1 to 600.');
        content.study_minutes = n;
      }
      if (c.teacher_note !== undefined) {
        const en = strList(c.teacher_note.en, 40, 2000, 'Teacher note') || [];
        content.teacher_note = { owner_only: true, en };
      }
      if (JSON.stringify(content).length > 600000) throw new Bad('This chapter is too big.');
      await ok(supabase.from('chapters').update({ title: bi(b.title, 'Chapter title', true), content }).eq('id', ch.id));
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  // Loads the teacher video scripts from courses/teach/<course-slug>.json into the chapters (key = chapter number in the course).
  app.post('/api/admin/courses/:slug/teach/import', ...guard, async (req, res) => {
    try {
      const slug = String(req.params.slug || '').replace(/[^a-z0-9-]/gi, '');
      const course = (await ok(supabase.from('courses').select('id,slug').eq('slug', slug).limit(1)) || [])[0];
      if (!course) throw new Bad('Course not found.');
      const file = require('path').join(__dirname, 'courses', 'teach', slug + '.json');
      let data;
      try { data = JSON.parse(require('fs').readFileSync(file, 'utf8')); } catch (e) { throw new Bad('The file courses/teach/' + slug + '.json was not found on the server. Upload it with git first.'); }
      const chs = (await ok(supabase.from('chapters').select('id,module_id,position,content').eq('course_id', course.id))) || [];
      const mods = (await ok(supabase.from('modules').select('id,position').eq('course_id', course.id))) || [];
      const mpos = {}; mods.forEach(m => { mpos[m.id] = m.position; });
      chs.sort((x, y) => ((mpos[x.module_id] || 0) - (mpos[y.module_id] || 0)) || (x.position - y.position));
      let done = 0; const missing = [];
      for (const k of Object.keys(data)) {
        const ch = chs[Number(k) - 1];   // the key is the chapter number counted across the whole course
        if (!ch) { missing.push(k); continue; }
        const content = Object.assign({}, ch.content || {}, { teach: validateTeach(data[k], 'Chapter ' + k) });
        await ok(supabase.from('chapters').update({ content }).eq('id', ch.id));
        done++;
      }
      res.json({ success: true, loaded: done, missing });
    } catch (e) { fail(res, e); }
  });

  app.delete('/api/admin/chapters/:id', ...guard, async (req, res) => {
    try {
      const ch = await oneRow('chapters', req.params.id);
      if (!ch) throw new Bad('Chapter not found.');
      try {
        await ok(supabase.from('questions').delete().eq('chapter_id', ch.id));
        await ok(supabase.from('chapters').delete().eq('id', ch.id));
      } catch (e) { throw new Bad('Could not delete it. Learners may already have progress in this chapter.'); }
      await renumber(ch.course_id);
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  // Move a chapter up or down inside its module
  app.post('/api/admin/chapters/:id/move', ...guard, async (req, res) => {
    try {
      const ch = await oneRow('chapters', req.params.id);
      if (!ch) throw new Bad('Chapter not found.');
      const dir = Number((req.body || {}).dir) < 0 ? -1 : 1;
      const list = (await ok(supabase.from('chapters').select('id,position').eq('module_id', ch.module_id).order('position'))) || [];
      const i = list.findIndex(x => x.id === ch.id), j = i + dir;
      if (j < 0 || j >= list.length) return res.json({ success: true });
      await swapPositions('chapters', list[i], list[j]);
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });
};
