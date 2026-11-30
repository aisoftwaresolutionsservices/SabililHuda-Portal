/* ExamPdf.js — draws Exam PaperHeads, OBJ Answer Sheets and Booklets with pdf-lib.
 * Runs in the admin's browser (Exam Papers page) and in Node for tests.
 * Everything is drawn directly (text, lines, circles, images), so A4/A5/landscape are exact
 * and there is no 6-minute server limit: the server only sends data and images.
 */
(function (root) {
  // The PDF library is looked up when Generate is pressed (not when the page opens),
  // so a slow or blocked library never stops the engine itself from loading.
  let PDFDocument, StandardFonts, rgb, C;
  const hex = h => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
  function init() {
    let L = null;
    if (typeof PDFLib !== 'undefined') L = PDFLib;
    else if (typeof require === 'function') L = require('pdf-lib');
    if (!L) throw new Error('The PDF library did not load. Check your internet connection and reload the page.');
    ({ PDFDocument, StandardFonts, rgb } = L);
    C = { red: hex('#c1121f'), ash: hex('#3b4045'), blue: hex('#1f4e9a'), ink: hex('#111111'), grey: hex('#777777'),
          line: hex('#9fc3e7'), margin: hex('#e07a7a'), pale: hex('#eceeef'), white: rgb(1, 1, 1), frame: hex('#c9cfd8') };
  }
  const A4 = [595.28, 841.89], A4L = [841.89, 595.28], A5 = [419.53, 595.28];

  async function build(job) {
    init();
    const doc = await PDFDocument.create();
    doc.setTitle(job.title || 'Exam papers'); doc.setCreator('Exam Papers');
    const F = { r: await doc.embedFont(StandardFonts.Helvetica), b: await doc.embedFont(StandardFonts.HelveticaBold),
                t: await doc.embedFont(StandardFonts.TimesRoman), tb: await doc.embedFont(StandardFonts.TimesRomanBold),
                ti: await doc.embedFont(StandardFonts.TimesRomanItalic), hb: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
                cb: await doc.embedFont(StandardFonts.CourierBold) };
    const img = async (b64) => { if (!b64) return null; const bytes = toBytes(b64);
      try { return (bytes[0] === 0x89) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes); } catch (e) { return null; } };
    const ctx = { doc, F, logo: await img(job.look.logo), qr: await img(job.look.qr), job };
    const students = job.students.slice().sort((a, b) => a.name.localeCompare(b.name));
    for (const s of students) s.photoImg = await img(s.photo);

    if (job.type === 'paperhead') await paperHeads(ctx, students);
    else if (job.type === 'obj') objSheets(ctx, students);
    else if (job.type === 'booklet') booklets(ctx, students);
    else if (job.type === 'scoresheet') scoresheet(ctx, students);
    else throw new Error('Unknown paper type');
    return doc.save();
  }

  /* ---------- text helpers (standard PDF fonts only know Western characters) ---------- */
  function safe(font, s) {
    s = String(s == null ? '' : s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
    let out = '';
    for (const ch of s) { try { font.encodeText(ch); out += ch; } catch (e) { out += '?'; } }
    return out;
  }
  function fit(font, s, size, maxW) {      // shrink a line until it fits
    s = safe(font, s);
    while (size > 6 && font.widthOfTextAtSize(s, size) > maxW) size -= 0.5;
    return { s, size };
  }
  function text(p, font, s, x, y, size, color, opt) {
    opt = opt || {};
    const f = opt.maxW ? fit(font, s, size, opt.maxW) : { s: safe(font, s), size };
    let xx = x;
    if (opt.center) xx = x - font.widthOfTextAtSize(f.s, f.size) / 2;
    if (opt.right) xx = x - font.widthOfTextAtSize(f.s, f.size);
    p.drawText(f.s, { x: xx, y, size: f.size, font, color: color || C.ink });
  }
  function drawImg(p, im, x, y, w, h) {   // fit inside box, keep shape
    if (!im) return false;
    const r = Math.min(w / im.width, h / im.height), iw = im.width * r, ih = im.height * r;
    p.drawImage(im, { x: x + (w - iw) / 2, y: y + (h - ih) / 2, width: iw, height: ih }); return true;
  }

  /* ---------- the letterhead: logo | school | photo, then the info grid ----------
     (x, top) = top-left corner, w = width, k = scale (1 for A4, ~0.7 for A5). Returns the y under it. */
  function header(ctx, p, s, x, top, w, k) {
    const { F, logo, job } = ctx, L = job.look, M = job.meta;
    const hTop = 92 * k, photoW = 70 * k, photoH = 86 * k;
    drawImg(p, logo, x, top - hTop + 4 * k, 84 * k, hTop - 8 * k);
    // photo frame
    p.drawRectangle({ x: x + w - photoW, y: top - photoH - 2 * k, width: photoW, height: photoH, borderColor: C.blue, borderWidth: 1.4 * k, color: s.photoImg ? undefined : hex('#e3e9f2') });
    if (!drawImg(p, s.photoImg, x + w - photoW + 2 * k, top - photoH, photoW - 4 * k, photoH - 4 * k))
      text(p, F.r, 'PHOTO', x + w - photoW / 2, top - photoH / 2 - 3 * k, 8 * k, C.grey, { center: true });
    const cx = x + w / 2, inner = w - 2 * (photoW + 10 * k);
    text(p, F.b, L.name, cx, top - 24 * k, 20 * k, C.red, { center: true, maxW: inner });
    if (L.motto) text(p, F.ti, 'MOTTO: ' + L.motto, cx, top - 40 * k, 9.5 * k, C.ash, { center: true, maxW: inner });
    if (L.addr) text(p, F.tb, L.addr, cx, top - (L.motto ? 53 : 44) * k, 9 * k, C.ink, { center: true, maxW: inner });   // no motto: no gap
    // black title pill
    const t = safe(F.hb, job.pillTitle), tw = F.hb.widthOfTextAtSize(t, 11.5 * k) + 22 * k;
    p.drawRectangle({ x: cx - tw / 2, y: top - 78 * k, width: tw, height: 17 * k, color: rgb(0, 0, 0) });
    text(p, F.hb, t, cx, top - 73 * k, 11.5 * k, C.white, { center: true });
    // double rule
    let y = top - Math.max(hTop, photoH) - 8 * k;
    p.drawLine({ start: { x, y }, end: { x: x + w, y }, thickness: 1.6 * k, color: C.ash });
    p.drawLine({ start: { x, y: y - 3 * k }, end: { x: x + w, y: y - 3 * k }, thickness: 0.6 * k, color: C.ash });
    y -= 6 * k;
    // info grid: 4 rows x 2 pairs (label | value)
    const rows = [['STUDENT NAME', s.name, 'IDENTIFICATION NO.', s.idn],
                  ['CLASS', M.cls, 'SESSION / TERM', M.session + ' · ' + M.term],
                  ['SUBJECT', M.subject, 'SUBJECT CODE', M.subCode],
                  ['SUBJECT TEACHER', M.teacher, 'TEACHER ID', M.staffId],
                  ['SERIAL NO.', s.serial || '', null, null]];
    // School website QR sits under the student photo; the grid uses the rest of the width
    const qrCol = ctx.qr ? photoW + 6 * k : 0, gw = w - qrCol;
    // OBJ (A5) profile: taller rows + bolder, bigger text so it reads easily at half size
    const small = k < 1, rh = (small ? 19.5 : 17) * k, lw = 0.18 * gw, vw = 0.32 * gw;
    if (ctx.qr) {
      const q = small ? rows.length * rh - 8 * k : 62;   // A4 papers: smaller QR; OBJ keeps its size
      drawImg(p, ctx.qr, x + w - photoW + (photoW - q) / 2, y - q, q, q);
      text(p, F.r, 'Scan: school website', x + w - photoW / 2, y - q - 6.5 * k, 5.5 * k, C.grey, { center: true, maxW: photoW + 4 * k });
    }
    rows.forEach((r, i) => {
      const yy = y - (i + 1) * rh;
      const cells = r[2] === null ? [[x, lw, r[0], true], [x + lw, gw - lw, r[1], false]]          // serial row spans
                                  : [[x, lw, r[0], true], [x + lw, vw, r[1], false], [x + lw + vw, lw, r[2], true], [x + 2 * lw + vw, vw, r[3], false]];
      cells.forEach(([cx0, cw, v, isL]) => {
        p.drawRectangle({ x: cx0, y: yy, width: cw, height: rh, borderColor: C.frame, borderWidth: 0.6, color: isL ? C.pale : undefined });
        const serial = r[2] === null && !isL, nameCell = i === 0 && !isL && cx0 === x + lw;
        const vf = small ? (serial ? F.cb : F.tb) : (serial ? F.cb : nameCell ? F.tb : F.t);
        const vs = small ? (isL ? 8.2 : nameCell ? 13 : serial ? 10.5 : 11.5) * k : (isL ? 7 : nameCell ? 10.5 : serial ? 9 : 9.5) * k;
        text(p, isL ? F.b : vf, v, cx0 + 4 * k, yy + (small ? 6 : 5) * k, vs,
             isL ? C.ash : serial ? C.red : C.blue, { maxW: cw - 8 * k });
      });
    });
    return y - rows.length * rh - 6 * k;
  }
  function company(ctx, p, x, w, y, k) {
    text(p, ctx.F.r, ctx.job.company || '', x + w / 2, y, 6.5 * k, C.grey, { center: true, maxW: w });
  }
  // small name strip on continuation pages
  function strip(ctx, p, s, x, top, w, label) {
    const { F, job } = ctx;
    p.drawRectangle({ x, y: top - 16, width: w, height: 16, color: C.pale });
    text(p, F.b, s.name, x + 5, top - 11.5, 8.5, C.ash, { maxW: w * 0.28 });
    text(p, F.r, s.idn + '  ·  ' + job.meta.cls + '  ·  ' + job.meta.subject + (s.serial ? '  ·  S/N ' + s.serial : ''), x + w * 0.3, top - 11.5, 7, C.ash, { maxW: w * 0.55 });
    text(p, F.r, label, x + w - 5, top - 11.5, 7.5, C.ash, { right: true });
  }

  /* ---------- 1. Exam PaperHead (A4): header + the subject's question pages ---------- */
  async function paperHeads(ctx, students) {
    const { doc, job } = ctx, [W, H] = A4, m = 34;
    let q = null, qPages = [], first = null;
    if (job.questions) {
      q = await PDFDocument.load(toBytes(job.questions), { ignoreEncryption: true });
      qPages = await doc.embedPdf(q, q.getPageIndices());
      const p0 = q.getPage(0), sz = p0.getSize(), trim = 14;
      first = await doc.embedPage(p0, { left: 0, bottom: trim, right: sz.width, top: sz.height - trim });
    }
    for (const s of students) {
      const p = doc.addPage(A4);
      const y = header(ctx, p, s, m, H - 26, W - 2 * m, 1);
      if (qPages.length) {
        // Page 1 of the questions is CLIPPED to a box (small 14 pt trim top/bottom, never real text),
        // then scaled to fit fully under the header: nothing can overlap the student details.
        const ep = first, availH = y - 30, availW = W - 2 * m + 24;
        const sc = Math.min(availH / ep.height, availW / ep.width, 1);
        p.drawPage(ep, { x: (W - ep.width * sc) / 2, y: 30 + (availH - ep.height * sc), xScale: sc, yScale: sc });
        company(ctx, p, m, W - 2 * m, 14, 1);
        for (let i = 1; i < qPages.length; i++) {
          const pp = doc.addPage(A4), e = qPages[i], s2 = Math.min(1, (H - 30) / e.height);
          pp.drawPage(e, { x: (W - e.width * s2) / 2, y: 0, xScale: s2, yScale: s2 });
          strip(ctx, pp, s, m, H - 10, W - 2 * m, 'Page ' + (i + 1) + ' of ' + qPages.length);
        }
      } else {
        company(ctx, p, m, W - 2 * m, 14, 1);
      }
    }
  }

  /* ---------- 2. OBJ Answer Sheet: A5, two students on one A4 landscape ---------- */
  function objSheets(ctx, students) {
    const n = Math.max(5, Math.min(100, +ctx.job.objCount || 60)), opts = (ctx.job.objOptions || 'ABCD').split('');
    for (let i = 0; i < students.length; i += 2) {
      const p = ctx.doc.addPage(A4L);
      objHalf(ctx, p, students[i], 0, n, opts);
      if (students[i + 1]) objHalf(ctx, p, students[i + 1], A4L[0] / 2, n, opts);
      // dashed cut line
      for (let y = 10; y < A4L[1] - 10; y += 8) p.drawLine({ start: { x: A4L[0] / 2, y }, end: { x: A4L[0] / 2, y: y + 4 }, thickness: 0.6, color: C.grey });
      text(p, ctx.F.r, 'cut', A4L[0] / 2 + 3, 12, 6, C.grey);
    }
  }
  function objHalf(ctx, p, s, ox, n, opts) {
    const { F } = ctx, W = A5[0], H = A5[1], m = 20, k = 0.66;
    let y = header(ctx, p, s, ox + m, H - 16, W - 2 * m, k);
    text(p, F.b, 'OBJECTIVE ANSWER SHEET', ox + W / 2, y - 6, 10, C.ash, { center: true });
    text(p, F.r, 'Shade or tick ONE option for each question. Use a pen. Do not write outside the boxes.', ox + W / 2, y - 16, 6.5, C.grey, { center: true });
    y -= 24;
    // grid: pick columns so rows fit the height and options fit the width
    const bottom = 26, availH = y - bottom, availW = W - 2 * m;
    let cols = n <= 20 ? 1 : n <= 40 ? 2 : n <= 75 ? 3 : 4;
    let rows = Math.ceil(n / cols), rowH = Math.min(18, availH / rows);
    while (rowH < 10 && cols < 5) { cols++; rows = Math.ceil(n / cols); rowH = Math.min(18, availH / rows); }
    const colW = availW / cols, numW = 18, gap = Math.min(19, (colW - numW - 6) / opts.length), r = Math.min(5.6, gap / 2 - 1.2, rowH / 2 - 1.2);
    for (let q = 0; q < n; q++) {
      const c = Math.floor(q / rows), rr = q % rows, x0 = ox + m + c * colW, yy = y - (rr + 1) * rowH + rowH / 2;
      if (rr % 2 === 0) p.drawRectangle({ x: x0, y: yy - rowH / 2, width: colW - 6, height: rowH, color: hex('#f4f6f8') });
      text(p, F.b, String(q + 1) + '.', x0 + numW - 2, yy - 3, 7.5, C.ink, { right: true });
      opts.forEach((o, j) => {
        const cx = x0 + numW + 4 + gap * j + gap / 2;
        p.drawCircle({ x: cx, y: yy, size: r, borderColor: C.ash, borderWidth: 0.7 });
        text(p, F.r, o, cx, yy - 2.2, Math.max(5, r * 1.15), C.ash, { center: true });
      });
    }
    p.drawRectangle({ x: ox + m, y: bottom - 2, width: availW, height: y - bottom + 4, borderColor: C.frame, borderWidth: 0.6 });
    text(p, F.r, 'Score: ________ / ' + n, ox + m, 12, 8, C.ink);
    text(p, F.r, "Marker's sign: __________", ox + W - m, 12, 8, C.ink, { right: true });
  }

  /* ---------- 3. Booklet: A4 exercise-book pages, page 1 with the header ---------- */
  function booklets(ctx, students) {
    const pages = Math.max(1, Math.min(24, +ctx.job.bookletPages || 4)), [W, H] = A4, m = 34;
    for (const s of students) {
      for (let i = 0; i < pages; i++) {
        const p = ctx.doc.addPage(A4);
        let top;
        if (i === 0) top = header(ctx, p, s, m, H - 26, W - 2 * m, 1) - 4;
        else { strip(ctx, p, s, m, H - 18, W - 2 * m, 'Page ' + (i + 1) + ' of ' + pages); top = H - 44; }
        ruled(p, m, W - m, top, 34);
        if (i === 0) company(ctx, p, m, W - 2 * m, 14, 1);
        else text(p, ctx.F.r, 'Page ' + (i + 1), W / 2, 16, 8, C.grey, { center: true });
      }
    }
  }
  function ruled(p, x1, x2, top, bottom) {
    const gap = 22;
    for (let y = top - gap; y > bottom; y -= gap) p.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: 0.5, color: C.line });
    // red margins like an exercise book: left moved back for more writing space, plus one on the right
    p.drawLine({ start: { x: x1 + 26, y: top }, end: { x: x1 + 26, y: bottom }, thickness: 0.9, color: C.margin });
    p.drawLine({ start: { x: x2 - 18, y: top }, end: { x: x2 - 18, y: bottom }, thickness: 0.9, color: C.margin });
  }

  function toBytes(b64) {
    if (b64 instanceof Uint8Array) return b64;
    b64 = String(b64).replace(/^data:[^,]+,/, '');
    if (typeof atob === 'function') return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    return Uint8Array.from(Buffer.from(b64, 'base64'));
  }

  /* ---------- 4. Manual Scoresheet: A4 landscape, whole class, 6 subjects per page ----------
     job.subjects = [{subCode, subject, teacher}], job.max = {CA1, CA2, EXAM}. Only Reg No + names are filled. */
  function scoresheet(ctx, students) {
    const { doc, F, job, logo } = ctx, [W, H] = A4L, m = 22;
    const subs = job.subjects || [], max = job.max || { CA1: 20, CA2: 20, EXAM: 60 };
    const per = Math.min(6, Math.max(1, subs.length));          // 1 subject = wide columns; up to 6 per page
    const regW = 92, nameW = 168, gw = (W - 2 * m - regW - nameW) / per;
    const top = H - 70, hdrH = 46, room = top - hdrH - 52;
    // rows shrink (to 14.5 pt, still easy to write in) so a class of ~30 fits one page per 6 subjects
    const rowH = Math.max(14.5, Math.min(20, room / Math.max(students.length, 1)));
    const rowsPerPage = Math.floor(room / rowH + 0.001);
    const blocks = []; for (let i = 0; i < Math.max(subs.length, 1); i += per) blocks.push(subs.slice(i, i + per));
    const chunks = []; for (let i = 0; i < Math.max(students.length, 1); i += rowsPerPage) chunks.push(students.slice(i, i + rowsPerPage));
    const totalPages = blocks.length * chunks.length; let pageNo = 0;
    blocks.forEach((blk, bi) => chunks.forEach((rows, ci) => {
      const p = doc.addPage(A4L); pageNo++;
      // letterhead strip
      drawImg(p, logo, m, H - 62, 52, 48);
      text(p, F.b, job.look.name, m + 62, H - 30, 15, C.red, { maxW: W * 0.5 });
      if (job.look.addr) text(p, F.tb, job.look.addr, m + 62, H - 44, 8, C.ink, { maxW: W * 0.5 });
      const t = safe(F.hb, 'MANUAL SCORESHEET'), tw = F.hb.widthOfTextAtSize(t, 11) + 20;
      p.drawRectangle({ x: m + 62, y: H - 64, width: tw, height: 15, color: rgb(0, 0, 0) });
      text(p, F.hb, t, m + 62 + tw / 2, H - 60, 11, C.white, { center: true });
      text(p, F.b, 'CLASS: ' + job.meta.cls, W - m, H - 30, 12, C.ink, { right: true });
      text(p, F.r, job.meta.session + ' · ' + job.meta.term + '   ·   Subjects ' + (bi * per + 1) + '–' + (bi * per + blk.length) + ' of ' + subs.length, W - m, H - 44, 8.5, C.ash, { right: true });
      text(p, F.r, 'Page ' + pageNo + ' of ' + totalPages + (chunks.length > 1 ? '  (students ' + (ci * rowsPerPage + 1) + '–' + (ci * rowsPerPage + rows.length) + ')' : ''), W - m, H - 57, 8, C.grey, { right: true });
      // header: Reg No | Full Names | per subject: name + code / CA1 CA2 EXAM / maximum
      const x0 = m, y0 = top, line = (x1, y1, x2, y2, t) => p.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: t || 0.5, color: C.ink });
      p.drawRectangle({ x: x0, y: y0 - hdrH, width: W - 2 * m, height: hdrH, color: C.pale });
      text(p, F.b, 'REG No', x0 + 4, y0 - hdrH + 6, 8.5, C.ink);
      text(p, F.b, 'FULL NAMES', x0 + regW + nameW / 2, y0 - hdrH / 2 - 3, 9, C.ink, { center: true });
      const colW = [gw * 0.31, gw * 0.31, gw * 0.38], labels = ['CA 1', 'CA 2', 'EXAM'], maxes = [max.CA1, max.CA2, max.EXAM];
      blk.forEach((sb, k) => {
        const gx = x0 + regW + nameW + k * gw;
        text(p, F.b, sb.subject, gx + gw / 2, y0 - 11, 7.8, C.blue, { center: true, maxW: gw - 6 });
        text(p, F.r, sb.subCode + (sb.teacher ? ' · ' + sb.teacher : ''), gx + gw / 2, y0 - 19.5, 5.8, C.ash, { center: true, maxW: gw - 6 });
        let cx = gx;
        labels.forEach((lb, j) => {
          text(p, F.b, lb, cx + colW[j] / 2, y0 - 31, 7.5, C.ink, { center: true, maxW: colW[j] - 2 });
          text(p, F.b, String(maxes[j]), cx + colW[j] / 2, y0 - hdrH + 4, 7.5, C.ink, { center: true });
          cx += colW[j];
        });
      });
      // grid lines (heavy lines between subjects, like the sample)
      const yb = y0 - hdrH - rowsPerPage * rowH;
      for (let r = 0; r <= rowsPerPage; r++) line(x0, y0 - hdrH - r * rowH, W - m, y0 - hdrH - r * rowH, r === 0 ? 1.2 : 0.4);
      line(x0, y0, W - m, y0, 1.2); line(x0 + regW + nameW, y0 - 24, W - m, y0 - 24, 0.5); line(x0 + regW + nameW, y0 - 35, W - m, y0 - 35, 0.5);
      line(x0, y0, x0, yb, 1.2); line(x0 + regW, y0 - hdrH, x0 + regW, yb, 0.6); line(x0 + regW + nameW, y0, x0 + regW + nameW, yb, 1.2);
      for (let k = 0; k < per; k++) {
        const gx = x0 + regW + nameW + k * gw;
        line(gx + gw, y0, gx + gw, yb, 1.2);
        line(gx + colW[0], y0 - 24, gx + colW[0], yb, 0.5); line(gx + colW[0] + colW[1], y0 - 24, gx + colW[0] + colW[1], yb, 0.5);
      }
      // students: only Reg No and names are printed; score boxes stay empty for the pen
      rows.forEach((s, r) => {
        const yy = y0 - hdrH - (r + 1) * rowH + 5.5;
        text(p, F.r, s.idn, x0 + 3, yy, 7.4, C.ink, { maxW: regW - 5 });
        text(p, F.r, s.name, x0 + regW + 4, yy, 8.4, C.ink, { maxW: nameW - 7 });
      });
      // subject teacher signature row
      const ys = yb - 20;
      text(p, F.b, "Subject teacher's sign / date:", x0 + 4, ys + 6, 8, C.ash);
      for (let k = 0; k < blk.length; k++) { const gx = x0 + regW + nameW + k * gw; line(gx + 6, ys + 4, gx + gw - 6, ys + 4, 0.5); }
      text(p, F.r, job.company || '', W / 2, 12, 6.5, C.grey, { center: true, maxW: W - 2 * m });
    }));
  }

  /* ---------- 5. Letterhead PDF lists for the Management Dashboard ----------
     job = { look, company, title, sub, meta, cols:[[label, widthShare, 'r'?]], groups:[{head, rows:[[...]]}] } */
  async function list(job) {
    init();
    const doc = await PDFDocument.create();
    doc.setTitle(job.title || 'List');
    const F = { r: await doc.embedFont(StandardFonts.Helvetica), b: await doc.embedFont(StandardFonts.HelveticaBold),
                ti: await doc.embedFont(StandardFonts.TimesRomanItalic), tb: await doc.embedFont(StandardFonts.TimesRomanBold), hb: await doc.embedFont(StandardFonts.HelveticaBoldOblique) };
    let logo = null;
    if (job.look && job.look.logo) { const by = toBytes(job.look.logo); try { logo = by[0] === 0x89 ? await doc.embedPng(by) : await doc.embedJpg(by); } catch (e) {} }
    const [W, H] = A4, m = 36, w = W - 2 * m, rowH = 16, fs = 8.6;
    const xs = []; let acc = m; job.cols.forEach(c => { xs.push(acc); acc += c[1] * w; });
    const pages = [];
    let p, y;
    function head(first) {
      p = doc.addPage(A4); pages.push(p);
      if (first) {
        drawImg(p, logo, m, H - 96, 72, 66);
        const L = job.look || {};
        text(p, F.b, L.name || '', W / 2, H - 48, 17, C.red, { center: true, maxW: w - 160 });
        if (L.motto) text(p, F.ti, 'MOTTO: ' + L.motto, W / 2, H - 62, 8.5, C.ash, { center: true, maxW: w - 160 });
        if (L.addr) text(p, F.tb, L.addr, W / 2, H - (L.motto ? 74 : 64), 8, C.ink, { center: true, maxW: w - 160 });
        const t = safe(F.hb, job.title), tw = F.hb.widthOfTextAtSize(t, 11) + 22;
        p.drawRectangle({ x: W / 2 - tw / 2, y: H - 98, width: tw, height: 17, color: rgb(0, 0, 0) });
        text(p, F.hb, t, W / 2, H - 93, 11, C.white, { center: true });
        p.drawLine({ start: { x: m, y: H - 108 }, end: { x: W - m, y: H - 108 }, thickness: 1.4, color: C.ash });
        text(p, F.r, (job.sub || '') + (job.meta ? '   ·   ' + job.meta : ''), m, H - 122, 8.5, C.ash, { maxW: w });
        y = H - 132;
      } else {
        text(p, F.b, (job.look && job.look.name || '') + '  ·  ' + job.title, m, H - 30, 8.5, C.ash, { maxW: w });
        y = H - 40;
      }
      // column header (repeated on every page)
      p.drawRectangle({ x: m, y: y - rowH, width: w, height: rowH, color: C.blue });
      job.cols.forEach((c, i) => text(p, F.b, c[0], c[2] ? xs[i] + c[1] * w - 4 : xs[i] + 4, y - 11.5, 8, C.white, c[2] ? { right: true } : { maxW: c[1] * w - 8 }));
      y -= rowH;
    }
    const room = need => { if (y - need < 40) head(false); };
    head(true);
    job.groups.forEach(g => {
      room(rowH * 2);
      p.drawRectangle({ x: m, y: y - rowH, width: w, height: rowH, color: C.pale });
      text(p, F.b, g.head, m + 4, y - 11.5, 8.6, C.ash, { maxW: w - 8 });
      y -= rowH;
      g.rows.forEach((r, ri) => {
        room(rowH);
        if (ri % 2) p.drawRectangle({ x: m, y: y - rowH, width: w, height: rowH, color: hex('#f4f6f8') });
        r.forEach((v, i) => { const c = job.cols[i]; text(p, F.r, v, c[2] ? xs[i] + c[1] * w - 4 : xs[i] + 4, y - 11.5, fs, C.ink, c[2] ? { right: true } : { maxW: c[1] * w - 8 }); });
        p.drawLine({ start: { x: m, y: y - rowH }, end: { x: W - m, y: y - rowH }, thickness: 0.3, color: C.frame });
        y -= rowH;
      });
      y -= 6;
    });
    const total = pages.length, when = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    pages.forEach((pg, i) => {
      text(pg, F.r, (job.company || '') , m, 20, 6.5, C.grey, { maxW: w * 0.62 });
      text(pg, F.r, 'Printed ' + when + '   ·   Page ' + (i + 1) + ' of ' + total, W - m, 20, 7, C.grey, { right: true });
    });
    return doc.save();
  }

  const api = { build: build, list: list };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ExamPdf = api;
})(typeof window !== 'undefined' ? window : this);
