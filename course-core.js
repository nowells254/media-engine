// course-core.js: shared rules for the course pages (who sees what, and the unlock order).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The owner can look at a course in two ways. "Owner view" sees everything open, with right answers.
// "Learner view" (the browser sends X-View: learner) is treated exactly like a learner: locks, no answers.
function ownerView(req, isAdmin) {
  return isAdmin(req.user) && String(req.headers['x-view'] || '') !== 'learner';
}

// The training path, in order: every chapter of module 1, then the module 1 test, then module 2 ...
function buildSteps(modules, chapters, testCount) {
  const out = [];
  modules.slice().sort((a, b) => a.position - b.position).forEach(m => {
    chapters.filter(c => c.module_id === m.id).sort((a, b) => a.position - b.position)
      .forEach(c => out.push({ type: 'chapter', id: c.id, moduleId: m.id }));
    if ((testCount[m.id] || 0) > 0) out.push({ type: 'module', id: m.id, moduleId: m.id });
  });
  return out;
}

// passed: a Set of "chapter:<id>" / "module:<id>". The first step not passed is "current", every later step is "locked".
function statuses(steps, passed) {
  const map = {}; let current = null, passedCount = 0;
  steps.forEach(s => {
    const k = s.type + ':' + s.id;
    if (passed.has(k)) { map[k] = 'passed'; passedCount++; }
    else if (!current) { current = s; map[k] = 'current'; }
    else map[k] = 'locked';
  });
  return { map, current, passedCount, total: steps.length, allDone: !current };
}

async function loadProgress(supabase, enrolKey) {
  const { data, error } = await supabase.from('course_progress').select('kind,ref_id,passed_at').eq('enrolment_id', String(enrolKey));
  if (error) throw new Error(error.message);
  const set = new Set();
  (data || []).forEach(r => { if (r.passed_at) set.add(r.kind + ':' + r.ref_id); });
  return set;
}

async function moduleTestCounts(supabase, courseId) {
  const { data, error } = await supabase.from('questions').select('module_id').eq('course_id', courseId).eq('scope', 'module').limit(5000);
  if (error) throw new Error(error.message);
  const out = {};
  (data || []).forEach(r => { out[r.module_id] = (out[r.module_id] || 0) + 1; });
  return out;
}

module.exports = { UUID, ownerView, buildSteps, statuses, loadProgress, moduleTestCounts };
