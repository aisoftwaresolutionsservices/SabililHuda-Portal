/* admin-sync.js — one Sync = PUSH the offline queue, then PULL the current term, then PHOTOS and
 * QUESTION PAPERS that are new or changed. Push comes first so your offline approvals are inside the
 * fresh data. Every step saves as it goes: a sync cut by bad network simply continues next time.
 * Concepts: async/await, batching (10 photos per call), delta sync (compare photo paths / paper keys),
 * idempotency (every queued action has an opId; the server applies it once).
 */
const Sync = (() => {
  const PHOTO_PX = 240, PHOTO_Q = 0.8;

  /* Make a small JPEG thumbnail (about 15–25 KB) from whatever the server sent */
  function shrink(dataUrl) {
    return new Promise(res => {
      if (!dataUrl) return res('');
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, PHOTO_PX / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        try { res(c.toDataURL('image/jpeg', PHOTO_Q)); } catch (e) { res(dataUrl); }
      };
      img.onerror = () => res('');
      img.src = dataUrl;
    });
  }

  /* io = { token(), say(html), saveMeta(), onQueue(n) } supplied by admin-app.js */
  async function run(io) {
    const notes = [];
    // 1. PUSH
    let queue = (await Store.get('queue')) || [];
    for (let i = 0; queue.length; i++) {
      const op = queue[0];
      io.say('Sending waiting actions… ' + (i + 1));
      const r = await api('adminPush', { token: io.token(), op: { opId: op.opId, fn: op.fn, args: op.args } });
      if (r.result && r.result !== 'Done') notes.push((op.label || op.fn) + ': ' + r.result);
      queue.shift(); await Store.set('queue', queue); io.onQueue(queue.length);
    }
    // 2. PULL
    io.say('Downloading the term… <b>Settings · Classes · Students · Scores · Exams</b>');
    const bundle = await api('adminPull', { token: io.token() });
    await Store.set('bundle', bundle);
    // 3. PHOTOS (only new or changed: AppSheet gives a new file name when a photo changes)
    const photos = (await Store.get('photos')) || {}, idx = bundle.photoIndex || {};
    Object.keys(photos).forEach(sid => { if (!(sid in idx)) delete photos[sid]; });
    const need = Object.keys(idx).filter(sid => idx[sid] && (!photos[sid] || photos[sid].path !== idx[sid]));
    for (let i = 0; i < need.length; i += 10) {
      io.say('Photos ' + Math.min(i + 10, need.length) + ' of ' + need.length + (Object.keys(photos).length ? ' (only new or changed)' : ''));
      const items = need.slice(i, i + 10).map(sid => ({ sid, photoPath: idx[sid] }));
      const r = await api('adminPhotos', { token: io.token(), items });
      for (const it of items) photos[it.sid] = { path: it.photoPath, data: await shrink(r.photos[it.sid]) };
      await Store.set('photos', photos);
      if (r.why) notes.push('Some photos: ' + r.why);
    }
    // 4. APPROVED QUESTION PAPERS (so "with approved questions" prints offline)
    const qpdf = (await Store.get('qpdf')) || {}, list = bundle.approved || [];
    const want = list.filter(a => !qpdf[a.alloId] || qpdf[a.alloId].key !== a.key);
    for (let i = 0; i < want.length; i++) {
      io.say('Question papers ' + (i + 1) + ' of ' + want.length);
      const r = await api('admin', { token: io.token(), fn: 'exPaper', args: { alloId: want[i].alloId } });
      qpdf[want[i].alloId] = { key: want[i].key, b64: r.b64, status: r.status };
      await Store.set('qpdf', qpdf);
    }
    return { bundle, notes: notes.concat(bundle.warnings || []), photos: need.length, papers: want.length };
  }
  return { run, shrink };
})();
