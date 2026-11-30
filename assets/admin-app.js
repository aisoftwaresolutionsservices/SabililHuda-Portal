/* admin-app.js — Management App v2.0: sign-in, offline unlock, sync bar and the 80/20 router.
 *
 * The three tabs (IMD › Exam Papers › Results) are the SAME code as the old Management page. That code
 * talks to "google.script.run.adminCall(fn, args)". Here we give it a replacement that decides:
 *   ONLINE  -> send to the server (api 'admin'), and keep a copy of useful answers on the phone
 *   OFFLINE -> answer from the phone store (IMD, lists, papers, scoresheets, photos)
 *              or put the action in the queue (approve/return, OBJ settings, Drive copies)
 *   RESULTS -> always need network (official PDFs are made and logged by the server)
 * Concepts: promise "gate" (nothing runs before sign-in), PBKDF2 hashing (WebCrypto), event listeners.
 */
(function () {
  const UNLOCK_DAYS = 7, OLD_DAYS = 3, LOCK_TRIES = 5, LOCK_MIN = 15, AUTO_SYNC_MIN = 30;
  const NEED_NET = 'Needs network. Results are made on the server, so connect and try again. Everything else works offline.';
  const ONLINE_ONLY = { preview: 1, comment: 1, start: 1, batch: 1, finish: 1, pdf: 1, saveClass: 1, unlock: 1 };
  const el = id => document.getElementById(id);
  const S = { meta: null, bundle: null, queueN: 0, syncing: false };
  let openGate; const gate = new Promise(r => { openGate = r; });
  const isOnline = () => (DEMO ? !DemoNet.off : navigator.onLine !== false);
  const termKey = v => String(v || '').trim().toUpperCase().replace(/\s*TERM$/, '');

  /* ---------- PIN hash: only hash + salt stay on the phone ---------- */
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const newSalt = () => hex(crypto.getRandomValues(new Uint8Array(16)));
  async function hashPin(pin, salt) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
    return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 150000, hash: 'SHA-256' }, key, 256));
  }
  const saveMeta = () => Store.set('meta', S.meta);

  /* ---------- the replacement for google.script.run (used by the unchanged tab code) ---------- */
  window.google = { script: { run: {
    _ok: null, withSuccessHandler(f) { this._ok = f; return this; }, withFailureHandler() { return this; },
    adminCall(fn, args) { const ok = this._ok; gate.then(() => route(fn, args || {})).then(d => ok({ ok: true, data: d }), e => ok({ ok: false, error: e.message })); }
  } } };

  async function route(fn, a) {
    if (isOnline()) {
      try {
        const d = await api('admin', { token: S.meta.token, fn, args: a });
        await writeThrough(fn, a, d); return d;
      } catch (e) {
        if (/access has changed/i.test(e.message)) { await wipe('Your management access has changed. Please sign in again.'); throw e; }
        if (/expired|sign in again|term has changed/i.test(e.message)) { askPin('Your online session ended. Type your Mgmt PIN to continue.'); if (ONLINE_ONLY[fn]) throw e; }
        else if (!e.offline) throw e;            // a real answer from the server (wrong class, locked…)
        bar();                                   // network failed: fall through to the phone
      }
    }
    if (ONLINE_ONLY[fn]) throw new Error(NEED_NET);
    return local(fn, a);
  }

  /* Keep the phone copy fresh with what the server just answered */
  async function writeThrough(fn, a, d) {
    const B = S.bundle; if (!B) return;
    if (fn === 'exList' && B.lists && a.classId && d.subjects) { B.lists[a.classId] = d.subjects; await Store.set('bundle', B); }
    if (fn === 'exReview') await overlay(a.alloId, { status: a.decision, note: a.note || '' });
    if (fn === 'exSettings') await overlay(a.alloId, { objCount: +a.objCount, objOptions: a.objOptions });
    if (fn === 'exPaper') { const q = (await Store.get('qpdf')) || {}; q[a.alloId] = { key: d.status + '|viewed', b64: d.b64, status: d.status }; await Store.set('qpdf', q); }
  }
  function findSub(pred) { const L = (S.bundle && S.bundle.lists) || {}; for (const c in L) { const s = L[c].find(pred); if (s) return s; } return null; }
  async function overlay(alloId, ch) { const s = findSub(x => x.alloId === alloId); if (s) { Object.assign(s, ch); await Store.set('bundle', S.bundle); } }
  async function enqueue(fn, args, label) {
    const q = (await Store.get('queue')) || [];
    q.push({ opId: 'op' + Date.now().toString(36) + newSalt().slice(0, 10), fn, args, label, at: Date.now() });
    await Store.set('queue', q); S.queueN = q.length; bar();
  }

  /* ---------- OFFLINE answers (from the phone store) ---------- */
  async function local(fn, a) {
    const B = S.bundle;
    if (!B) throw new Error('Not on this phone yet. Sync once with network.');
    const copy = o => JSON.parse(JSON.stringify(o));
    switch (fn) {
      case 'init': return copy(B.init);
      case 'dash':
        if (a.session && (a.session !== B.session || termKey(a.term) !== termKey(B.term)))
          throw new Error('Another term needs network. Only ' + B.term + ' ' + B.session + ' is on this phone.');
        if (!B.dash) throw new Error(B.dashError || 'IMD is not on this phone yet. Sync with network.');
        return copy(B.dash);
      case 'exList': return { subjects: copy(B.lists[a.classId] || []) };
      case 'exJob': {
        const sb = (B.lists[a.classId] || []).find(x => x.subCode === a.subCode), j = sb && B.jobs[sb.alloId];
        if (!j) throw new Error('No students found for this class and subject.');
        let q = '';
        if (a.withQuestions) {
          if (sb.status !== 'Approved') throw new Error('The question paper is "' + sb.status + '". Approve it first.');
          const c = ((await Store.get('qpdf')) || {})[sb.alloId];
          if (!c || !c.b64) throw new Error('The approved question paper is not on this phone yet. Sync once with network.');
          q = c.b64;
        }
        return Object.assign(copy(j), { look: B.look, company: B.company, questions: q, objCount: sb.objCount, objOptions: sb.objOptions });
      }
      case 'exPhotos': {
        const ph = (await Store.get('photos')) || {}, out = {}; let miss = 0;
        (a.items || []).forEach(it => { const p = ph[it.sid]; out[it.sid] = (p && p.data) || ''; if (!out[it.sid] && it.photoPath) miss++; });
        return { photos: out, why: miss ? 'not on this phone yet (Sync with network)' : '' };
      }
      case 'exSheet': {
        const s = B.sheets[a.classId]; if (!s) throw new Error('No students found for this class and term.');
        return Object.assign(copy(s), { look: B.look, company: B.company });
      }
      case 'exPaper': {
        const c = ((await Store.get('qpdf')) || {})[a.alloId];
        if (!c) throw new Error('This question paper is not on this phone yet. Open it once with network.');
        return { b64: c.b64, status: c.status };
      }
      case 'exReview': {
        const sb = findSub(x => x.alloId === a.alloId);
        if (!sb || sb.status === 'Not uploaded') throw new Error('No paper uploaded for this subject yet.');
        if (a.decision === 'Returned' && !String(a.note || '').trim()) throw new Error('Write a short note so the teacher knows what to change.');
        await enqueue('exReview', { alloId: a.alloId, decision: a.decision, note: a.note || '', seen: sb.status }, sb.subCode + ' ' + a.decision);
        await overlay(a.alloId, { status: a.decision, note: a.note || '' });
        return { status: a.decision, queued: true };
      }
      case 'exSettings':
        await enqueue('exSettings', a, 'OBJ settings');
        await overlay(a.alloId, { objCount: +a.objCount, objOptions: a.objOptions });
        return { saved: true, queued: true };
      case 'exSave': case 'dashSave':
        await enqueue(fn, a, 'Drive copy: ' + a.name);
        return { url: '' };                       // the page says "Drive copy will be saved at the next Sync"
    }
    throw new Error(NEED_NET);
  }

  /* ---------- sync bar ---------- */
  const fmt = t => { const d = new Date(t); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ', ' + d.toTimeString().slice(0, 5); };
  function bar() {
    const on = isOnline(), m = S.meta || {};
    el('sDot').style.background = on ? '#1e8e3e' : '#9aa0a6'; el('sSt').textContent = on ? 'Online' : 'Offline';
    const old = m.syncedAt && (Date.now() - m.syncedAt) > OLD_DAYS * 864e5;
    el('sLs').className = 'ls' + (old ? ' old' : '');
    el('sLs').textContent = m.syncedAt ? 'Last synced: ' + fmt(m.syncedAt) + (old ? ' (old — sync soon)' : '') : 'Not synced yet';
    el('sQ').hidden = !S.queueN; el('sQ').textContent = 'Waiting to send (' + S.queueN + ')';
    el('sWho').textContent = m.name || '';
    if (DEMO && el('dNet')) { el('dNet').textContent = on ? '📶 Network: ON' : '✈ Flight mode'; el('dNet').className = on ? '' : 'off'; }
  }
  const say = html => { el('sp').innerHTML = html; };

  async function sync(quiet) {
    if (S.syncing) return; if (!isOnline()) { say('<b>No network.</b> Your work is safe on this phone. Sync when you have a signal.'); return; }
    S.syncing = true; el('sSync').disabled = true;
    try {
      const r = await Sync.run({ token: () => S.meta.token, say, onQueue: n => { S.queueN = n; bar(); } });
      S.bundle = r.bundle; S.meta.syncedAt = Date.now(); S.meta.lastOnline = Date.now(); await saveMeta(); bar();
      say('Synced ✓ — <b>everything is on this phone.</b>' + (r.notes.length ? '<br>' + r.notes.map(esc).join('<br>') : ''));
      if (!r.notes.length) setTimeout(() => { if (/everything is on this phone/.test(el('sp').innerHTML)) say(''); }, 6000);
      openGate();
    } catch (e) {
      if (/access has changed/i.test(e.message)) return wipe('Your management access has changed. Please sign in again.');
      if (/expired|sign in again|term has changed/i.test(e.message)) { askPin('Your online session ended. Type your Mgmt PIN, then tap Sync.'); say(''); }
      else say((e.offline ? '<b>Connection lost.</b> ' : '') + esc(e.message) + ' Tap <b>Sync</b> to continue — nothing done so far is lost.');
    } finally { S.syncing = false; el('sSync').disabled = false; }
  }

  /* ---------- sign in / unlock ---------- */
  function showSignIn(text, kind, keepId) {
    el('ob').hidden = false; el('obPin').value = '';
    if (!keepId) el('obId').value = (S.meta && S.meta.id) || '';
    const m = el('obMsg'); m.textContent = text || ''; m.className = 'm ' + (kind || 'ok');
    setTimeout(() => (el('obId').value ? el('obPin') : el('obId')).focus(), 50);
  }
  function askPin(text) { showSignIn(text, 'ok'); }

  async function signIn() {
    const id = el('obId').value.trim().toUpperCase(), pin = el('obPin').value.trim(), m = el('obMsg');
    const err = t => { m.textContent = t; m.className = 'm err'; };
    if (!id || !/^\d{6}$/.test(pin)) return err('Type your Staff ID and your 6-digit Mgmt PIN.');
    el('obGo').disabled = true;
    try {
      if (isOnline()) {
        m.textContent = 'Checking…'; m.className = 'm ok';
        try {
          const r = await api('adminLogin', { staffId: id, pin });
          if (S.meta && S.meta.id !== id) { await Store.wipe(); S.bundle = null; S.queueN = 0; }   // another admin on this phone
          const salt = newSalt();
          S.meta = Object.assign(S.meta && S.meta.id === id ? S.meta : {}, { id, name: r.name, token: r.token, salt, hash: await hashPin(pin, salt), lastOnline: Date.now(), tries: 0, lockUntil: 0 });
          await saveMeta(); return afterSignIn();
        } catch (e) { if (!e.offline) return err(e.message); }          // wrong PIN, no access, locked…
      }
      // OFFLINE unlock: compare hashes, never the PIN itself
      const M = S.meta;
      if (!M || M.id !== id || !M.hash) return err('First sign-in on this phone needs network.');
      if (Date.now() < (M.lockUntil || 0)) return err('Too many tries. Wait ' + Math.ceil((M.lockUntil - Date.now()) / 60000) + ' minutes.');
      if (Date.now() - M.lastOnline > UNLOCK_DAYS * 864e5) return err('Offline unlock expired (' + UNLOCK_DAYS + ' days). Connect once to sign in.');
      if (await hashPin(pin, M.salt) !== M.hash) {
        M.tries = (M.tries || 0) + 1;
        if (M.tries >= LOCK_TRIES) { M.tries = 0; M.lockUntil = Date.now() + LOCK_MIN * 60000; await saveMeta(); return err('Too many tries. Wait ' + LOCK_MIN + ' minutes.'); }
        await saveMeta(); return err('Mgmt PIN is not correct. ' + (LOCK_TRIES - M.tries) + ' tries left.');
      }
      M.tries = 0; await saveMeta(); return afterSignIn();
    } finally { el('obGo').disabled = false; }
  }
  async function afterSignIn() {
    el('ob').hidden = true; el('obPin').value = ''; bar();
    if (!S.bundle) { if (isOnline()) return sync(); say('Not synced yet. Connect and tap <b>Sync</b>.'); return; }
    openGate();
    if (isOnline() && (!S.meta.syncedAt || Date.now() - S.meta.syncedAt > AUTO_SYNC_MIN * 60000)) sync(true);
  }

  function ask(t) {
    return new Promise(r => { el('dlgT').innerHTML = t; el('dlg').hidden = false;
      el('dlgY').onclick = () => { el('dlg').hidden = true; r(true); }; el('dlgN').onclick = () => { el('dlg').hidden = true; r(false); }; });
  }
  async function wipe(note) {
    await Store.wipe();
    try { sessionStorage.setItem('mgmtNote', note || ''); } catch (e) {}
    location.reload();
  }
  async function signOut() {
    if (S.queueN && !(await ask('<b>' + S.queueN + ' action(s) not sent yet.</b><br>Signing out deletes them from this phone. Sync first if you can.'))) return;
    await wipe('Signed out. All school data was removed from this phone.');
  }

  /* ---------- start ---------- */
  async function start() {
    if (DEMO) {
      await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'assets/admin-demo.js'; s.onload = res; s.onerror = () => rej(new Error('Demo data missing')); document.head.appendChild(s); });
      el('db').hidden = false;
      el('dNet').onclick = () => { DemoNet.off = !DemoNet.off; bar(); say(DemoNet.off ? '<b>Flight mode (demo).</b> Keep working: IMD, lists and all exam papers still work.' : 'Network is back. Tap <b>Sync</b> to send waiting actions.'); };
      el('dReset').onclick = () => wipe('Demo reset.');
    }
    el('obCo').textContent = CONFIG.COMPANY;
    el('sSync').onclick = () => sync(); el('sOut').onclick = signOut; el('obGo').onclick = signIn;
    el('obPin').addEventListener('keydown', e => { if (e.key === 'Enter') signIn(); });
    window.addEventListener('online', bar); window.addEventListener('offline', bar);
    try {
      S.meta = (await Store.get('meta')) || null; S.bundle = (await Store.get('bundle')) || null;
      S.queueN = ((await Store.get('queue')) || []).length;
    } catch (e) { showSignIn(e.message, 'err'); return; }
    const look = S.bundle && S.bundle.look;
    if (look) { if (look.logo) el('obLogo').src = look.logo; el('obName').textContent = look.name || ''; }
    else if (isOnline()) api('branding').then(b => { if (b.logo) el('obLogo').src = b.logo; el('obName').textContent = b.name || ''; }).catch(() => {});
    if (!el('obLogo').getAttribute('src')) el('obLogo').hidden = true;
    el('obLogo').onload = () => { el('obLogo').hidden = false; };
    bar();
    let note = ''; try { note = sessionStorage.getItem('mgmtNote') || ''; sessionStorage.removeItem('mgmtNote'); } catch (e) {}
    if (S.meta && S.bundle) showSignIn(note || 'Welcome back, ' + S.meta.name + '. Type your Mgmt PIN to unlock.', 'ok');
    else showSignIn(note, 'ok');
  }
  start();
})();
