/* teacher.js: the animated teacher video player (woman / man / robot).
   It builds the "video" from the chapter's teacher script, so it is tiny, works in China (no outside files) and updates when you edit a script.
   Used by courses.html:  MeTeacher.mount(element, { teach, watched, Voice, lang, onStart, onDone })  and  MeTeacher.stop()  */
(function () {
  'use strict';
  var TT = {
    title: { en: 'Teacher video', zh: '老师讲解视频' }, teacher: { en: 'Teacher', zh: '老师' },
    woman: { en: '👩‍🏫 Woman', zh: '👩‍🏫 女老师' }, man: { en: '👨‍🏫 Man', zh: '👨‍🏫 男老师' }, robot: { en: '🤖 Robot', zh: '🤖 机器人老师' },
    play: { en: 'Play', zh: '播放' }, pause: { en: 'Pause', zh: '暂停' }, again: { en: 'Watch again', zh: '重新观看' },
    prev: { en: 'Back', zh: '上一步' }, next: { en: 'Next', zh: '下一步' }, speed: { en: 'Speed', zh: '语速' },
    vslow: { en: 'Very slow', zh: '最慢' }, slow: { en: 'Slow', zh: '慢' }, normal: { en: 'Normal', zh: '正常' },
    subZh: { en: 'Chinese', zh: '中文字幕' }, subEn: { en: 'English', zh: '英文字幕' },
    ready: { en: 'Tap ▶ to start. The teacher teaches the whole lesson. When it ends, the questions open.', zh: '点击 ▶ 开始。老师会讲完整一课。看完后,练习题才会打开。' },
    readyDone: { en: 'You have watched this lesson. You can watch it again any time.', zh: '您已看完本课,可以随时重新观看。' },
    watched: { en: '✓ Watched', zh: '✓ 已观看' }, step: { en: 'Step', zh: '第' }, stepEnd: { en: '', zh: '步' },
    noVoice: { en: 'This device has no voice, so only the subtitles will show.', zh: '您的设备没有语音功能,将只显示字幕。' },
    outroZh: { en: '', zh: '这一课讲完了。现在,请点击下面的按钮,开始做本章的练习题。下一课再见,祝你成功!' },
    outroEn: { en: '', zh: 'That is the end of this lesson. Now tap the button below to start the chapter questions. See you in the next lesson, and good luck!' },
    endTitle: { zh: '下一课再见,祝你成功!', en: 'See you in the next lesson. Good luck!' }
  };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function rich(s) { return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>'); }

  /* ---------- the three teachers (original drawings) ---------- */
  var FACE = '<ellipse cx="60" cy="64" rx="27" ry="31" fill="#f6d2ae"/>';
  var CHEEK = '<circle cx="42" cy="76" r="5" fill="#f4a3a3" opacity=".55"/><circle cx="78" cy="76" r="5" fill="#f4a3a3" opacity=".55"/>';
  var EYES = '<g class="eyes"><ellipse cx="49" cy="66" rx="3.4" ry="4.4" fill="#2b2d42"/><ellipse cx="71" cy="66" rx="3.4" ry="4.4" fill="#2b2d42"/></g>';
  var MOUTH = '<path class="mc" d="M51 80 Q60 88 69 80" stroke="#b0443d" stroke-width="2.6" fill="none" stroke-linecap="round"/><ellipse class="mo" cx="60" cy="82" rx="8" ry="6" fill="#8a2b2b"/>';
  function arm(color, hand) { return '<g class="arm"><path d="M86 112 Q108 100 112 78" stroke="' + color + '" stroke-width="12" fill="none" stroke-linecap="round"/><circle cx="112" cy="76" r="7" fill="' + hand + '"/></g>'; }
  var SVG = {
    woman: '<svg viewBox="0 0 130 150" class="tsvg" aria-hidden="true"><g class="bob"><path d="M28 150 Q28 104 60 100 Q92 104 92 150Z" fill="#4361ee"/><rect x="53" y="86" width="14" height="18" rx="6" fill="#f2c9a0"/>' +
      '<path d="M25 64 Q25 18 60 18 Q95 18 95 64 L95 94 Q95 106 83 106 L37 106 Q25 106 25 94Z" fill="#3b2a20"/>' + FACE + '<path d="M32 60 Q35 28 60 28 Q85 28 88 60 Q70 44 32 60Z" fill="#3b2a20"/>' + EYES + CHEEK + MOUTH + arm('#4361ee', '#f6d2ae') + '</g></svg>',
    man: '<svg viewBox="0 0 130 150" class="tsvg" aria-hidden="true"><g class="bob"><path d="M26 150 Q26 104 60 100 Q94 104 94 150Z" fill="#0f9d75"/><path d="M52 100 L60 118 L68 100Z" fill="#fff"/><path d="M58 108 L62 108 L63 132 L60 136 L57 132Z" fill="#c0392b"/><rect x="53" y="86" width="14" height="18" rx="6" fill="#e9bd93"/>' +
      '<ellipse cx="60" cy="64" rx="27" ry="31" fill="#f1c9a0"/><path d="M33 56 Q34 26 60 26 Q86 26 87 56 Q82 40 60 40 Q40 40 33 56Z" fill="#2f2118"/>' + EYES + '<path d="M40 56 Q49 51 56 56" stroke="#2f2118" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M64 56 Q71 51 80 56" stroke="#2f2118" stroke-width="3" fill="none" stroke-linecap="round"/>' + MOUTH + arm('#0f9d75', '#f1c9a0') + '</g></svg>',
    robot: '<svg viewBox="0 0 130 150" class="tsvg" aria-hidden="true"><g class="bob"><rect x="30" y="102" width="60" height="48" rx="12" fill="#8e9ad6"/><circle cx="60" cy="126" r="7" fill="#2dd4bf"/><rect x="52" y="92" width="16" height="14" rx="4" fill="#6b76b8"/>' +
      '<line x1="60" y1="14" x2="60" y2="28" stroke="#6b76b8" stroke-width="4"/><circle class="ant" cx="60" cy="12" r="6" fill="#f0a500"/><rect x="30" y="28" width="60" height="64" rx="18" fill="#dfe5ff" stroke="#6b76b8" stroke-width="3"/>' +
      '<g class="eyes"><rect x="40" y="48" width="14" height="14" rx="6" fill="#2dd4bf"/><rect x="66" y="48" width="14" height="14" rx="6" fill="#2dd4bf"/></g><rect class="mc" x="46" y="74" width="28" height="4" rx="2" fill="#6b76b8"/><rect class="mo" x="46" y="70" width="28" height="12" rx="4" fill="#3a4378"/>' +
      '<g class="arm"><path d="M88 114 Q108 102 112 80" stroke="#8e9ad6" stroke-width="12" fill="none" stroke-linecap="round"/><circle cx="112" cy="78" r="8" fill="#6b76b8"/></g></g></svg>'
  };

  /* ---------- the board ---------- */
  var CLS = { noun: '名词', pron: '代词', adj: '形容词', verb: '动词', adv: '副词', prep: '介词', conj: '连词', interj: '感叹词', det: '冠词' };
  function item(it, i) {
    switch (it.k) {
      case 'title': return '<div class="bi title"><b>' + esc(it.zh) + '</b><span>' + esc(it.en) + '</span></div>';
      case 'point': return '<div class="bi point">' + rich(it.text) + '</div>';
      case 'tip': return '<div class="bi tip"><span>💡</span><div>' + rich(it.text) + '</div></div>';
      case 'words': return '<div class="bi words">' + (it.items || []).map(function (w) { return '<div class="wd"><i>' + esc(w.ico || '') + '</i><b>' + esc(w.en) + '</b><span>' + esc(w.zh) + '</span></div>'; }).join('') + '</div>';
      case 'card': return '<div class="bi card2"><div class="ch"><i>' + esc(it.ico || '') + '</i><div><b>' + esc(it.en) + '</b><span>' + esc(it.zh) + '</span></div></div><div class="cr">' + esc(it.role) + '</div>' +
        (it.words ? '<div class="cw">' + esc(it.words) + '</div>' : '') + (it.eg ? '<div class="ce"><b>' + esc(it.eg.en) + '</b><span>' + esc(it.eg.zh) + '</span></div>' : '') + '</div>';
      case 'eg': return '<div class="bi ce"><b>' + esc(it.en) + '</b><span>' + esc(it.zh) + '</span></div>';
      case 'table': return '<div class="bi tbl"><table><thead><tr>' + (it.head || []).map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        (it.rows || []).map(function (r, n) { return '<tr data-r="' + n + '" style="animation-delay:' + (n * 0.18) + 's">' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
      case 'pair': return '<div class="bi pair2"><div class="pw">' + esc(it.word) + '</div><div class="pcols"><div class="pc"><em>' + esc(it.a.cls) + '</em><b>' + esc(it.a.en) + '</b><span>' + esc(it.a.zh) + '</span></div><div class="pc"><em>' + esc(it.b.cls) + '</em><b>' + esc(it.b.en) + '</b><span>' + esc(it.b.zh) + '</span></div></div></div>';
      case 'fix': return '<div class="bi fix"><div class="bad">✗ <b>' + esc(it.bad) + '</b></div><div class="good">✓ <b>' + esc(it.good) + '</b></div><div class="why">' + esc(it.why) + '</div></div>';
      case 'chips': return '<div class="bi chips2">' + (it.items || []).map(function (c, n) { return '<div class="cp c-' + esc(c.c) + '" style="animation-delay:' + (n * 0.25) + 's"><b>' + esc(c.en) + '</b><span>' + esc(c.zh) + '</span></div>'; }).join('') + '</div>';
      case 'build': return '<div class="bi build">' + (it.words || []).map(function (w, n) { return '<div class="tile c-' + esc(w.c) + '" style="animation-delay:' + (n * (it.gap || 1.5)) + 's"><b>' + esc(w.w) + '</b><span>' + esc(w.zh) + '</span></div>'; }).join('') + '</div>';
    }
    return '';
  }

  /* ---------- the player ---------- */
  var cur = null; // the player on screen
  function stop() { if (cur) { cur.dead = true; cur.timers.forEach(clearTimeout); cur.timers = []; try { cur.Voice.halt(); } catch (e) {} cur = null; } }

  function mount(root, o) {
    stop();
    var Voice = o.Voice, lang = function () { return (o.lang && o.lang()) === 'en' ? 'en' : 'zh'; };
    var tx = function (k) { return (TT[k] && (TT[k][lang()] || TT[k].en)) || k; };
    var P = { root: root, Voice: Voice, timers: [], dead: false, idx: 0, playing: false, started: false, done: false, finished: !!o.watched };
    cur = P;
    var steps = (o.teach.steps || []).slice();
    // the standard ending, the same in every chapter
    steps.push({ zh: TT.outroZh.zh, en: TT.outroEn.zh, scene: { zh: '结束', en: 'The end' }, show: [{ k: 'title', zh: TT.endTitle.zh, en: TT.endTitle.en }], outro: true });
    var who = 'woman', subs = { zh: true, en: true };
    try { var sv = localStorage.getItem('meTeacher'); if (SVG[sv]) who = sv; var ss = JSON.parse(localStorage.getItem('meSubs') || 'null'); if (ss) subs = ss; } catch (e) {}

    root.innerHTML = '<div class="tv"><div class="tvhead"><b>🎬 ' + esc(tx('title')) + '</b><span class="tvbadge" id="tvBadge"' + (P.finished ? '' : ' style="display:none"') + '>' + esc(tx('watched')) + '</span>' +
      '<label class="tvsel">' + esc(tx('teacher')) + ' <select id="tvWho"><option value="woman">' + esc(tx('woman')) + '</option><option value="man">' + esc(tx('man')) + '</option><option value="robot">' + esc(tx('robot')) + '</option></select></label></div>' +
      '<div class="stage"><div class="tchr" id="tvTchr"></div><div class="board" id="tvBoard"></div></div>' +
      '<div class="subs" id="tvSubs"><div class="s1" id="tvS1"></div><div class="s2" id="tvS2"></div></div>' +
      '<div class="tvbar"><button class="main" id="tvPlay">▶ ' + esc(tx('play')) + '</button><button class="ebtn" id="tvPrev" title="' + esc(tx('prev')) + '" aria-label="' + esc(tx('prev')) + '">⏮</button><button class="ebtn" id="tvNext" title="' + esc(tx('next')) + '" aria-label="' + esc(tx('next')) + '">⏭</button>' +
      '<span class="tvinfo" id="tvInfo"></span></div>' +
      '<input type="range" id="tvSeek" min="0" max="' + (steps.length - 1) + '" value="0" aria-label="progress">' +
      '<div class="tvopts"><label>' + esc(tx('speed')) + ' <select id="tvSpeed"></select></label><label class="ck"><input type="checkbox" id="tvSzh"> ' + esc(tx('subZh')) + '</label><label class="ck"><input type="checkbox" id="tvSen"> ' + esc(tx('subEn')) + '</label></div>' +
      '<div class="tvhint" id="tvHint">' + esc(P.finished ? tx('readyDone') : tx('ready')) + (Voice.supported ? '' : ' ' + esc(tx('noVoice'))) + '</div></div>';
    var $ = function (id) { return root.querySelector('#' + id); };
    var board = $('tvBoard'), tchr = $('tvTchr');

    function drawTeacher() { tchr.innerHTML = SVG[who]; tchr.className = 'tchr t-' + who + (P.talking ? ' talking' : ''); }
    $('tvWho').value = who; drawTeacher();
    var sp = $('tvSpeed'); Object.keys(Voice.speeds).forEach(function (k) { var op = document.createElement('option'); op.value = k; op.textContent = tx(k); if (k === Voice.cfg.speed) op.selected = true; sp.appendChild(op); });
    $('tvSzh').checked = !!subs.zh; $('tvSen').checked = !!subs.en;

    function setSubs(st) {
      $('tvS1').textContent = st.zh; $('tvS2').textContent = st.en;
      $('tvS1').style.display = subs.zh ? '' : 'none'; $('tvS2').style.display = subs.en ? '' : 'none';
    }
    function sceneStart(i) { while (i > 0 && !steps[i].scene) i--; return i; }
    // draws the board for step i (everything since the start of its scene); only the newest step animates
    function renderBoard(i, animate) {
      var s0 = sceneStart(i), html = '';
      board.innerHTML = '';
      if (steps[s0].scene) board.insertAdjacentHTML('beforeend', '<div class="bi scenehead"><b>' + esc(steps[s0].scene.zh) + '</b><span>' + esc(steps[s0].scene.en) + '</span></div>');
      for (var j = s0; j <= i; j++) {
        var sh = steps[j].show; if (!sh) continue;
        (Array.isArray(sh) ? sh : [sh]).forEach(function (it) {
          if (it.k === 'hl') { var t = board.querySelectorAll('.tbl'); t = t[t.length - 1]; if (t) { Array.prototype.forEach.call(t.querySelectorAll('tr'), function (r) { r.classList.remove('hl'); }); var r = t.querySelector('tr[data-r="' + it.row + '"]'); if (r) { r.classList.add('hl'); r.style.animation = 'none'; } } return; }
          var wrap = document.createElement('div'); wrap.innerHTML = item(it);
          var el = wrap.firstChild; if (!el) return;
          if (!(animate && j === i)) { el.classList.add('still'); el.querySelectorAll('*').forEach(function (n) { n.style.animation = 'none'; }); }
          board.appendChild(el);
        });
      }
      try { board.scrollTo({ top: board.scrollHeight, behavior: animate ? 'smooth' : 'auto' }); } catch (e) { board.scrollTop = board.scrollHeight; }
    }
    function info() { $('tvInfo').textContent = (lang() === 'zh' ? tx('step') + ' ' + (P.idx + 1) + '/' + steps.length + ' ' + tx('stepEnd') : tx('step') + ' ' + (P.idx + 1) + '/' + steps.length); $('tvSeek').value = P.idx; }
    function setPlayLabel() { $('tvPlay').textContent = P.playing ? '⏸ ' + tx('pause') : (P.done ? '↺ ' + tx('again') : '▶ ' + tx('play')); }
    function talk(on) { P.talking = on; tchr.classList.toggle('talking', on); }
    function later(fn, ms) { var t = setTimeout(function () { P.timers = P.timers.filter(function (x) { return x !== t; }); if (!P.dead) fn(); }, ms); P.timers.push(t); return t; }
    function clear() { P.timers.forEach(clearTimeout); P.timers = []; try { Voice.halt(); } catch (e) {} talk(false); }

    var run = 0;
    function play(i) {
      clear(); P.idx = Math.max(0, Math.min(steps.length - 1, i)); P.playing = true; P.done = false; setPlayLabel();
      var my = ++run, st = steps[P.idx];
      renderBoard(P.idx, true); setSubs(st); info();
      tchr.classList.add('point'); later(function () { tchr.classList.remove('point'); }, 1500);
      if (!P.started) { P.started = true; if (!P.finished) $('tvHint').style.display = 'none'; try { if (o.onStart) o.onStart(); } catch (e) {} }
      var minMs = Math.max(1500, st.zh.length * 130), t0 = Date.now(), finished = false;
      talk(true);
      var after = function () {
        if (my !== run || finished) return; finished = true; talk(false);
        var wait = Math.max(0, minMs - (Date.now() - t0));       // never rush when a device cannot speak
        later(function () {
          if (my !== run) return;
          if (P.idx >= steps.length - 1) { P.playing = false; P.done = true; setPlayLabel(); finish(); }
          else play(P.idx + 1);
        }, wait + 450);
      };
      if (Voice.supported) Voice.teach(st.zh, who, after); else after();
    }
    function pause() { P.playing = false; run++; clear(); setPlayLabel(); }
    function go(i) { var was = P.playing; if (was) play(i); else { run++; clear(); P.idx = Math.max(0, Math.min(steps.length - 1, i)); renderBoard(P.idx, false); setSubs(steps[P.idx]); info(); setPlayLabel(); } }
    function finish() {
      P.finished = true; $('tvBadge').style.display = ''; $('tvHint').style.display = ''; $('tvHint').textContent = tx('readyDone');
      try { if (o.onDone) o.onDone(); } catch (e) {}
    }

    $('tvPlay').onclick = function () { if (P.playing) pause(); else play(P.done ? 0 : P.idx); };
    $('tvPrev').onclick = function () { go(P.idx - 1); };
    $('tvNext').onclick = function () { go(P.idx + 1); };
    $('tvSeek').onchange = function () { go(Number(this.value)); };
    $('tvWho').onchange = function () { who = this.value; try { localStorage.setItem('meTeacher', who); } catch (e) {} drawTeacher(); if (P.playing) play(P.idx); };
    sp.onchange = function () { Voice.cfg.speed = this.value; Voice.save(); if (P.playing) play(P.idx); };
    var saveSubs = function () { subs = { zh: $('tvSzh').checked, en: $('tvSen').checked }; try { localStorage.setItem('meSubs', JSON.stringify(subs)); } catch (e) {} setSubs(steps[P.idx]); };
    $('tvSzh').onchange = saveSubs; $('tvSen').onchange = saveSubs;

    renderBoard(0, false); setSubs(steps[0]); info(); setPlayLabel();
    return { stop: stop, play: function () { play(P.idx); } };
  }

  window.MeTeacher = { mount: mount, stop: stop };
})();
