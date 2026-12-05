// courses.js: loads course files (the "courses" folder) into the database.
// Loaded from index.js with one line:  require('./courses')(app, { supabase });
// Nothing here is visible to learners yet. It only fills the course tables.
// To load or refresh the courses: set SEED_COURSES=1 in Render, deploy, read the Render log, then remove it.
const fs = require('fs');
const path = require('path');

const KINDS = ['choose', 'typed', 'listen_choose', 'dictation'];
const MAX_QUESTIONS = 3000;

function bi(v, where) {
  if (!v || typeof v.zh !== 'string' || !v.zh.trim() || typeof v.en !== 'string') {
    throw new Error(where + ': needs Chinese (zh) and English (en) text');
  }
}
function int(v, where) {
  if (!Number.isInteger(v) || v < 0) throw new Error(where + ': must be a whole number');
}
function question(q, where) {
  if (!q || KINDS.indexOf(q.kind) === -1) throw new Error(where + ': kind must be one of ' + KINDS.join(', '));
  if (!q.body || typeof q.body !== 'object') throw new Error(where + ': missing body');
  if (!q.answer || typeof q.answer !== 'object') throw new Error(where + ': missing answer');
  if (q.kind === 'choose' || q.kind === 'typed') bi(q.body.stem, where + ' stem');
  if (q.kind === 'listen_choose' || q.kind === 'dictation') {
    if (typeof q.body.audio_text !== 'string' || !q.body.audio_text.trim()) throw new Error(where + ': listening questions need audio_text');
  }
  if (q.kind === 'choose' || q.kind === 'listen_choose') {
    const o = q.body.options;
    if (!Array.isArray(o) || o.length < 2 || o.length > 6) throw new Error(where + ': needs 2 to 6 options');
    o.forEach((x, i) => bi(x, where + ' option ' + (i + 1)));
    if (!Number.isInteger(q.answer.correct) || q.answer.correct < 0 || q.answer.correct >= o.length) {
      throw new Error(where + ': answer.correct must point to one of the options');
    }
  } else {
    const a = q.answer.accept;
    if (!Array.isArray(a) || !a.length || a.some(x => typeof x !== 'string' || !x.trim())) {
      throw new Error(where + ': answer.accept must list at least one accepted answer');
    }
  }
}

function validateCourse(c) {
  if (!c || typeof c !== 'object') throw new Error('The file is not a course');
  if (!/^[a-z0-9-]{3,60}$/.test(c.slug || '')) throw new Error('slug: use 3 to 60 lower-case letters, numbers and dashes');
  bi(c.title, 'title');
  if (c.summary) bi(c.summary, 'summary');
  ['deadline_days', 'final_pass_pct', 'final_attempts'].forEach(k => { if (c[k] !== undefined) int(c[k], k); });
  if (!Array.isArray(c.modules) || !c.modules.length || c.modules.length > 30) throw new Error('modules: needs 1 to 30 modules');
  let nq = 0;
  const seenM = {};
  c.modules.forEach((m, mi) => {
    const mw = 'module ' + (mi + 1);
    int(m.position, mw + ' position');
    if (seenM[m.position]) throw new Error(mw + ': position used twice');
    seenM[m.position] = true;
    bi(m.title, mw + ' title');
    if (!Array.isArray(m.chapters) || !m.chapters.length) throw new Error(mw + ': needs chapters');
    const seenC = {};
    m.chapters.forEach((ch, ci) => {
      const cw = mw + ' chapter ' + (ci + 1);
      int(ch.position, cw + ' position');
      if (seenC[ch.position]) throw new Error(cw + ': position used twice');
      seenC[ch.position] = true;
      bi(ch.title, cw + ' title');
      if (!ch.content || typeof ch.content !== 'object') throw new Error(cw + ': missing content');
      (ch.questions || []).forEach((q, qi) => { question(q, cw + ' question ' + (qi + 1)); nq++; });
    });
    (m.questions || []).forEach((q, qi) => { question(q, mw + ' test question ' + (qi + 1)); nq++; });
  });
  (c.final_questions || []).forEach((q, qi) => {
    question(q, 'final question ' + (qi + 1));
    if (q.module !== undefined && !seenM[q.module]) throw new Error('final question ' + (qi + 1) + ': module ' + q.module + ' does not exist');
    nq++;
  });
  (c.checkpoints || []).forEach((k, ki) => {
    const kw = 'checkpoint ' + (ki + 1);
    if (['audio', 'video'].indexOf(k.kind) === -1) throw new Error(kw + ': kind must be audio or video');
    bi(k.prompt, kw + ' prompt');
    if (k.after_module !== undefined && !seenM[k.after_module]) throw new Error(kw + ': module ' + k.after_module + ' does not exist');
  });
  if (nq > MAX_QUESTIONS) throw new Error('Too many questions (' + nq + ')');
  return nq;
}

module.exports = function (app, d) {
  const { supabase } = d;

  async function one(q) {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data && data.length ? data[0] : null;
  }
  async function must(q) {
    const { error } = await q;
    if (error) throw new Error(error.message);
  }

  async function seedCourse(c) {
    const nq = validateCourse(c);
    const fields = {
      title: c.title, summary: c.summary || null,
      deadline_days: c.deadline_days === undefined ? 60 : c.deadline_days,
      final_pass_pct: c.final_pass_pct === undefined ? 75 : c.final_pass_pct,
      final_attempts: c.final_attempts === undefined ? 3 : c.final_attempts
    };
    let course = await one(supabase.from('courses').select('id').eq('slug', c.slug).limit(1));
    // Safety: a course already in the database may have been edited in the app. It is only overwritten when SEED_COURSES is set to: overwrite
    if (course && process.env.SEED_COURSES !== 'overwrite') return { slug: c.slug, skipped: true };
    if (course) {
      await must(supabase.from('courses').update(fields).eq('id', course.id));
    } else {
      course = await one(supabase.from('courses').insert({ slug: c.slug, status: c.status === 'published' ? 'published' : 'draft', ...fields }).select('id'));
      if (!course) throw new Error('Could not create the course');
    }
    // Old questions are replaced. Attempts keep their own copy of the question ids, so nothing learners did is lost.
    await must(supabase.from('questions').delete().eq('course_id', course.id));

    const moduleId = {};
    let chapters = 0;
    const rows = [];
    for (const m of c.modules) {
      let mod = await one(supabase.from('modules').select('id').eq('course_id', course.id).eq('position', m.position).limit(1));
      const mf = { title: m.title, test_pass_pct: m.test_pass_pct === undefined ? 70 : m.test_pass_pct };
      if (mod) await must(supabase.from('modules').update(mf).eq('id', mod.id));
      else mod = await one(supabase.from('modules').insert({ course_id: course.id, position: m.position, ...mf }).select('id'));
      moduleId[m.position] = mod.id;

      for (const ch of m.chapters) {
        let chap = await one(supabase.from('chapters').select('id').eq('module_id', mod.id).eq('position', ch.position).limit(1));
        const cf = { title: ch.title, content: ch.content };
        if (chap) await must(supabase.from('chapters').update(cf).eq('id', chap.id));
        else chap = await one(supabase.from('chapters').insert({ course_id: course.id, module_id: mod.id, position: ch.position, ...cf }).select('id'));
        chapters++;
        (ch.questions || []).forEach(q => rows.push({ course_id: course.id, module_id: mod.id, chapter_id: chap.id, scope: 'chapter', kind: q.kind, body: q.body, answer: q.answer }));
      }
      (m.questions || []).forEach(q => rows.push({ course_id: course.id, module_id: mod.id, chapter_id: null, scope: 'module', kind: q.kind, body: q.body, answer: q.answer }));
    }
    (c.final_questions || []).forEach(q => rows.push({
      course_id: course.id, module_id: q.module === undefined ? null : moduleId[q.module], chapter_id: null,
      scope: 'final', kind: q.kind, body: q.body, answer: q.answer
    }));
    for (let i = 0; i < rows.length; i += 200) await must(supabase.from('questions').insert(rows.slice(i, i + 200)));

    // Checkpoints (recorded tests) are updated in place so learners' submissions are never deleted.
    let cps = 0;
    for (const [i, k] of (c.checkpoints || []).entries()) {
      const pos = i + 1;
      const f = {
        kind: k.kind, prompt: k.prompt, max_seconds: k.max_seconds || (k.kind === 'video' ? 90 : 60),
        after_module_id: k.after_module === undefined ? null : moduleId[k.after_module]
      };
      const ex = await one(supabase.from('checkpoints').select('id').eq('course_id', course.id).eq('position', pos).limit(1));
      if (ex) await must(supabase.from('checkpoints').update(f).eq('id', ex.id));
      else await must(supabase.from('checkpoints').insert({ course_id: course.id, position: pos, ...f }));
      cps++;
    }
    return { slug: c.slug, modules: c.modules.length, chapters, questions: nq, checkpoints: cps };
  }

  async function seedAll() {
    const dir = path.join(__dirname, 'courses');
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => /\.json$/i.test(f)).sort(); }
    catch (e) { console.log('[courses] No "courses" folder found, nothing to load.'); return; }
    if (!files.length) console.log('[courses] The courses folder is empty.');
    for (const f of files) {
      try {
        const c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const r = await seedCourse(c);
        if (r.skipped) { console.log('[courses] ALREADY IN THE DATABASE ' + f + ': left as it is (your edits are safe)'); continue; }
        console.log('[courses] LOADED ' + f + ': ' + r.modules + ' modules, ' + r.chapters + ' chapters, ' + r.questions + ' questions, ' + r.checkpoints + ' recorded tests');
      } catch (e) {
        console.log('[courses] PROBLEM in ' + f + ': ' + e.message);
      }
    }
    console.log('[courses] Finished. You can now remove SEED_COURSES in Render.');
  }

  if (process.env.SEED_COURSES === '1') setTimeout(() => { seedAll().catch(e => console.log('[courses] PROBLEM: ' + e.message)); }, 3000);

  return { seedCourse, seedAll, validateCourse };
};
module.exports.validateCourse = validateCourse;