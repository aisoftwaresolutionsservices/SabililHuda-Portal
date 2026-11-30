/* admin-store.js — the phone's private store for the Management App (IndexedDB).
 * IndexedDB is the browser's own database for THIS website only: it is not in the gallery or the
 * file manager. Keys used:
 *   meta    sign-in record: Staff ID, name, token, PIN HASH + salt (never the PIN), last online, tries
 *   bundle  the whole current term from adminPull (classes, IMD, papers, scoresheets) — no PINs
 *   photos  { sid: { path, data } }  small JPEG thumbnails
 *   qpdf    { alloId: { key, b64, status } }  approved/viewed question papers
 *   queue   [ { opId, fn, args, at } ]  offline actions waiting to be sent
 */
const Store = (() => {
  const DB = 'mgmtApp', OS = 'kv';
  let dbp = null;
  function open() {
    if (!dbp) dbp = new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error('This browser cannot store data offline. Use Chrome.'));
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(OS);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error || new Error('Phone storage could not be opened.'));
    });
    return dbp;
  }
  function run(mode, fn) {
    return open().then(db => new Promise((res, rej) => {
      const t = db.transaction(OS, mode), req = fn(t.objectStore(OS));
      t.oncomplete = () => res(req && 'result' in req ? req.result : undefined);
      t.onerror = () => rej(t.error || new Error('Phone storage error.'));
      t.onabort = () => rej(t.error || new Error('Phone storage is full. Free some space and Sync again.'));
    }));
  }
  return {
    get: k => run('readonly', s => s.get(k)),
    set: (k, v) => run('readwrite', s => s.put(v, k)),
    del: k => run('readwrite', s => s.delete(k)),
    wipe: () => run('readwrite', s => s.clear())          // Sign out: everything gone from this phone
  };
})();
