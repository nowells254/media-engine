/* auth-keep.js: keeps people logged in. Loaded first on the dashboard and course pages.
   When the short session ends (a 401 answer) it quietly gets a new one with the saved refresh key and repeats the request. */
(function () {
  'use strict';
  var LS = window.localStorage, orig = window.fetch.bind(window), inflight = null, swapped = {};
  function get(k) { try { return LS.getItem(k) || ''; } catch (e) { return ''; } }
  function set(k, v) { try { LS.setItem(k, v); } catch (e) {} }
  function saveSession(j) {
    if (!j || !j.session) return;
    set('mediaEngineToken', j.session.access_token); set('meRefresh', j.session.refresh_token); set('meExp', String(j.session.expires_at || ''));
    try {
      var email = j.email || get('meEmail'); if (j.email) set('meEmail', j.email);
      var list = JSON.parse(get('meAccounts') || '[]'), hit = false;
      list.forEach(function (a) { if (a.email === email) { a.refresh = j.session.refresh_token; if (j.name) a.name = j.name; hit = true; } });
      if (!hit && email) list.unshift({ email: email, name: j.name || '', refresh: j.session.refresh_token });
      set('meAccounts', JSON.stringify(list.slice(0, 6)));
    } catch (e) {}
  }
  function refresh() {
    var rt = get('meRefresh'); if (!rt) return Promise.resolve(false);
    if (inflight) return inflight;
    inflight = orig('/api/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: rt }) })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (j && j.success) { var old = get('mediaEngineToken'); saveSession(j); if (old) swapped[old] = j.session.access_token; return true; } return false; })
      .catch(function () { return false; })
      .then(function (ok) { inflight = null; return ok; });
    return inflight;
  }
  function bearer(init) {
    var h = init && init.headers; if (!h) return '';
    var v = typeof h.get === 'function' ? h.get('Authorization') : (h.Authorization || h.authorization || '');
    return /^Bearer /.test(v || '') ? v.slice(7) : '';
  }
  function withToken(init, tok) {
    var n = Object.assign({}, init), h = init.headers;
    if (typeof h.get === 'function') { var c = {}; h.forEach(function (v, k) { c[k] = v; }); h = c; }
    n.headers = Object.assign({}, h, { Authorization: 'Bearer ' + tok }); return n;
  }
  window.fetch = function (url, init) {
    var u = typeof url === 'string' ? url : (url && url.url) || '';
    var t = bearer(init);
    if (!t || /\/api\/auth\//.test(u) || !get('meRefresh')) return orig(url, init);
    if (swapped[t]) init = withToken(init, swapped[t]);
    return orig(url, init).then(function (res) {
      if (res.status !== 401) return res;
      return refresh().then(function (ok) {
        if (!ok) return res;
        return orig(url, withToken(init, get('mediaEngineToken')));
      });
    });
  };
  // after logging out nothing should log the person in again
  if (!get('mediaEngineToken')) { try { LS.removeItem('meRefresh'); } catch (e) {} }
  else {
    var exp = Number(get('meExp') || 0);
    if (get('meRefresh') && exp && exp - Date.now() / 1000 < 600) refresh();
  }
  function rememberCode(email, code) {
    try { var list = JSON.parse(get('meAccounts') || '[]'); list.forEach(function (a) { if (a.email === email) a.rc = code; }); set('meAccounts', JSON.stringify(list)); } catch (e) {}
  }
  function savedCode(email) { try { var l = JSON.parse(get('meAccounts') || '[]'); for (var i = 0; i < l.length; i++) if (l[i].email === email && l[i].rc) return l[i].rc; } catch (e) {} return ''; }
  // the recovery code is kept on the device automatically, so it is never lost
  function ensureCode() {
    var email = get('meEmail'), tok = get('mediaEngineToken'); if (!tok || !email || savedCode(email)) return;
    window.fetch('/api/auth/recovery-code', { headers: { Authorization: 'Bearer ' + tok } }).then(function (r) { return r.json(); }).then(function (j) { if (j && j.recoveryCode) rememberCode(email, j.recoveryCode); }).catch(function () {});
  }
  function showCode() {
    var tok = get('mediaEngineToken'); var box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0;background:rgba(20,22,40,.6);z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;';
    var zh = (window.ME_LANG && window.ME_LANG() === 'zh');
    box.innerHTML = '<div style="background:#fff;border-radius:16px;max-width:420px;width:100%;padding:22px;text-align:center;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#2b2d42"><div style="font-size:18px;font-weight:800">🔑 ' + (zh ? '我的找回码' : 'My recovery code') + '</div><div id="rcv" style="font-size:26px;font-weight:800;letter-spacing:2px;font-family:monospace;background:#fff8e1;border:2px dashed #f0a500;border-radius:12px;padding:14px;margin:14px 0">…</div><p style="font-size:13px;line-height:1.6;color:#555;margin:0 0 12px">' + (zh ? '忘记密码时,在“忘记密码”页面输入这个找回码,就能重设密码。请截图保存。' : 'If you forget your password, type this code on the "Forgot your password" page to set a new one. Take a screenshot to keep it.') + '</p><button id="rcc" style="padding:10px 18px;border:0;border-radius:10px;background:#2b2d42;color:#fff;font-weight:700;cursor:pointer;margin-right:8px">' + (zh ? '复制' : 'Copy') + '</button><button id="rcx" style="padding:10px 18px;border:1px solid #ddd;border-radius:10px;background:#fff;cursor:pointer">' + (zh ? '关闭' : 'Close') + '</button></div>';
    document.body.appendChild(box);
    var code = '';
    box.querySelector('#rcx').onclick = function () { box.remove(); };
    box.querySelector('#rcc').onclick = function () { try { navigator.clipboard.writeText(code); } catch (e) {} this.textContent = zh ? '已复制!' : 'Copied!'; };
    window.fetch('/api/auth/recovery-code', { headers: { Authorization: 'Bearer ' + tok } }).then(function (r) { return r.json(); }).then(function (j) { code = j.recoveryCode || ''; box.querySelector('#rcv').textContent = code || '—'; if (code) rememberCode(get('meEmail'), code); }).catch(function () { box.querySelector('#rcv').textContent = '—'; });
  }
  ensureCode();
  window.MeAuth = { saveSession: saveSession, refresh: refresh, rememberCode: rememberCode, savedCode: savedCode, showCode: showCode };
})();
