/* AidView: projector display, download and print for lesson aids (HTML / PDF / images).
   Shared by the YH-EDU sites. Uses the site's own hooks (AidView.init) and keeps the
   site's design language. Original files are never modified: projector styling is added
   only to the copy shown inside the viewer iframe. */
(function (global) {
  "use strict";
  var hooks = {};
  var state = { row: null, kind: "", htmlMode: "projector", fit: "width", zoom: 1, frame: null, html: "", token: 0 };
  var htmlCache = [];

  function toast(t) { if (hooks.toast) hooks.toast(t); else if (global.showToast) global.showToast(t); }
  function lower(s) { return String(s || "").toLowerCase(); }
  function extOf(name) { var m = lower(name).match(/\.([a-z0-9]+)(?:[?#].*)?$/); return m ? m[1] : ""; }
  function pathExt(url) { return extOf(String(url || "").split("?")[0].split("#")[0]); }

  function isHtmlFileAid(row) {
    if (!row) return false;
    if (row.type === "html") return true;
    if (row.html && typeof row.html === "string") return true;
    if (lower(row.contentType).indexOf("text/html") === 0) return true;
    if (row.fileBlob && lower(row.fileBlob.type).indexOf("text/html") === 0) return true;
    var e = pathExt(row.file);
    if (e === "html" || e === "htm") return true;
    e = extOf(row.name);
    return (e === "html" || e === "htm") && row.type !== "lomda-zip" && !/\.zip/i.test(String(row.file || ""));
  }
  function isZipAid(row) {
    if (!row) return false;
    return row.type === "lomda-zip" || /zip/i.test(lower(row.contentType)) || /\.zip($|[?#])/i.test(String(row.file || "")) || /\.zip$/i.test(String(row.name || ""));
  }
  // HTML saved as a worksheet / test / aid (not as a lomda): shown as a projector worksheet.
  function isHtmlWorksheet(row) {
    if (!isHtmlFileAid(row) || isZipAid(row)) return false;
    if (hooks.isLomdaKind && hooks.isLomdaKind(row)) return false;
    if (row.type === "lomda" || row.kind === "לומדה" || row.role === "לומדות") return false;
    return true;
  }
  function isVideoAid(row) { return !!row && (row.type === "video" || row.type === "youtube"); }
  function isPdf(row) {
    if (!row) return false;
    if (row.type === "pdf") return true;
    if (row.fileBlob && /pdf/i.test(row.fileBlob.type || "")) return true;
    if (/pdf/i.test(lower(row.contentType))) return true;
    return pathExt(row.file) === "pdf" || extOf(row.name) === "pdf";
  }
  function hasPages(row) { return !!(row && row.pages && row.pages.length); }
  function downloadable(row) {
    if (!row) return false;
    if (row.type === "youtube" || row.type === "link" || row.type === "quote") return false;
    if ((row.type === "lomda") && row.url && !row.file && !row.fileBlob && !row.html) return false;
    return !!(row.html || row.file || row.fileBlob || hasPages(row));
  }
  function formatOf(row) {
    if (!row) return "";
    if (isZipAid(row)) return "zip";
    if (isHtmlFileAid(row)) return "html";
    if (isPdf(row)) return "pdf";
    if (isVideoAid(row)) return "video";
    var e = pathExt(row.file) || extOf(row.name);
    var ct = lower(row.contentType || (row.fileBlob && row.fileBlob.type) || "");
    if (ct.indexOf("image/") === 0 || /^(png|jpe?g|gif|webp|bmp|svg)$/.test(e) || row.type === "pages" || hasPages(row)) return "image";
    return e || "file";
  }
  var FORMAT_LABEL = { html: "HTML", pdf: "PDF", image: "תמונה", zip: "ZIP", video: "סרטון" };

  function safeName(name, ext) {
    var n = String(name || "עזר").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").trim() || "עזר";
    if (ext && !new RegExp("\\." + ext.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i").test(n)) {
      n = n.replace(/\.(html?|pdf|png|jpe?g|gif|webp|zip|mp4|webm)$/i, "") + "." + ext;
    }
    return n;
  }
  function saveBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 4000);
  }
  function fetchBlob(url) {
    return fetch(url).then(function (r) {
      if (!r.ok && r.status !== 0) throw new Error("http " + r.status);
      return r.blob();
    });
  }
  function withBase(html, row) {
    var file = row && typeof row.file === "string" ? row.file : "";
    if (!file || /^(blob:|data:)/i.test(file) || /<base\s/i.test(html)) return html;
    var href;
    try { href = new URL(file, location.href).href; } catch (e) { return html; }
    var tag = '<base href="' + href.replace(/"/g, "%22") + '">';
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, function (m) { return m + tag; });
    return tag + html;
  }

  function loadHtml(row) {
    if (!row) return Promise.reject(new Error("no row"));
    if (typeof row.html === "string" && row.html.length) return Promise.resolve(row.html);
    for (var i = 0; i < htmlCache.length; i++) if (htmlCache[i].row === row) return Promise.resolve(htmlCache[i].html);
    var job;
    if (row.fileBlob instanceof Blob) job = row.fileBlob.text();
    else if (row.file) job = fetchBlob(row.file).then(function (b) { return b.text(); });
    else return Promise.reject(new Error("no html"));
    return job.then(function (text) {
      htmlCache.push({ row: row, html: text });
      if (htmlCache.length > 12) htmlCache.shift();
      return text;
    });
  }
  function originalBlob(row) {
    if (row.fileBlob instanceof Blob) return Promise.resolve(row.fileBlob);
    if (row.file) return fetchBlob(row.file);
    return Promise.reject(new Error("nofile"));
  }

  function pagesPrintHtml(row, srcs) {
    var title = String(row.name || "דף עבודה").replace(/[<>&]/g, "");
    return Promise.all(srcs.map(function (src) {
      return fetchBlob(src).then(function (b) {
        return new Promise(function (resolve) {
          var fr = new FileReader();
          fr.onload = function () { resolve(fr.result); };
          fr.onerror = function () { resolve(src); };
          fr.readAsDataURL(b);
        });
      }).catch(function () { return src; });
    })).then(function (urls) {
      var sheets = urls.map(function (u) { return '<div class="sheet"><img src="' + String(u).replace(/"/g, "") + '" alt="" /></div>'; }).join("\n");
      return '<!doctype html>\n<html lang="he" dir="rtl"><head><meta charset="utf-8"><title>' + title + '</title>\n<style>@page{size:A4;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff}.sheet{width:210mm;height:297mm;display:flex;align-items:center;justify-content:center;page-break-after:always;break-after:page}img{max-width:100%;max-height:100%;display:block}.sheet:last-child{page-break-after:auto;break-after:auto}</style></head><body>\n' + sheets + '\n</body></html>\n';
    });
  }

  function download(row) {
    if (!downloadable(row)) { toast("אין קובץ להורדה"); return Promise.resolve(); }
    var fmt = formatOf(row);
    if (isHtmlFileAid(row) && !isZipAid(row)) {
      return loadHtml(row).then(function (text) {
        saveBlob(new Blob([text], { type: "text/html;charset=utf-8" }), safeName(row.name, "html"));
      }).catch(function () { toast("ההורדה נכשלה"); });
    }
    if (row.file || row.fileBlob) {
      return originalBlob(row).then(function (b) {
        var ext = extOf(row.name) || pathExt(row.file) || ({ pdf: "pdf", zip: "zip" })[fmt] || "";
        if (!ext && fmt === "image") ext = (lower(b.type).split("/")[1] || "jpg").replace("jpeg", "jpg");
        if (!ext && fmt === "video") ext = (lower(b.type).split("/")[1] || "mp4");
        saveBlob(b, safeName(row.name, ext));
      }).catch(function () {
        // Cross-origin without download support: open the file so it can be saved from there.
        var w = window.open(row.file, "_blank", "noopener");
        if (!w) toast("ההורדה נכשלה");
      });
    }
    if (hasPages(row)) {
      var srcs = row.pages.filter(function (s) { return typeof s === "string"; });
      if (srcs.length === 1) {
        return fetchBlob(srcs[0]).then(function (b) {
          saveBlob(b, safeName(row.name, (lower(b.type).split("/")[1] || "jpg").replace("jpeg", "jpg")));
        }).catch(function () { toast("ההורדה נכשלה"); });
      }
      return pagesPrintHtml(row, srcs).then(function (html) {
        saveBlob(new Blob([html], { type: "text/html;charset=utf-8" }), safeName(row.name, "html"));
      });
    }
    toast("אין קובץ להורדה");
    return Promise.resolve();
  }

  function downloadLabel(row) {
    var f = formatOf(row);
    if (f === "html") return "הורד HTML";
    if (f === "pdf") return "הורד PDF";
    return "הורד";
  }

  /* ---------- projector styling for HTML worksheets ---------- */
  var PROJ_CSS = [
    'html[data-yh-proj="1"]{background:#efe6d4 !important;}',
    'html[data-yh-proj="1"] body{background:#efe6d4 !important;background-image:none !important;padding:10px 0 28px !important;margin:0 !important;display:flex !important;flex-direction:column !important;align-items:center !important;}',
    'html[data-yh-proj="1"] .yh-proj-outer{background:transparent !important;background-image:none !important;box-shadow:none !important;border:0 !important;padding:0 !important;margin:0 !important;max-width:none !important;width:auto !important;min-height:0 !important;}',
    /* Keep the printed A4 size. The viewer scales the whole page, the way a PDF page is scaled. */
    'html[data-yh-proj="1"] .yh-proj-sheet,html[data-yh-proj="1"] .page-container{box-shadow:0 2px 10px rgba(40,24,8,.16) !important;margin:0 auto 16px !important;background-color:#fff !important;}',
    'html[data-yh-proj="1"] .pages-wrapper{width:auto !important;max-width:none !important;overflow:visible !important;align-items:center !important;gap:16px !important;}',
    'html[data-yh-proj="1"] .yh-proj-sheet img,html[data-yh-proj="1"] .page-container img,html[data-yh-proj="1"] .yh-proj-sheet table,html[data-yh-proj="1"] .page-container table{max-width:100% !important;}',
    /* The worksheet's own print/answer buttons sit on top of the answer lines. The site toolbar keeps those actions. */
    'html[data-yh-proj="1"] .floating-controls,html[data-yh-proj="1"] .no-print,html[data-yh-proj="1"] .yh-hide-chrome{display:none !important;}',
    '@media print{html[data-yh-proj] .yh-proj-sheet,html[data-yh-proj] .page-container{box-shadow:none !important;margin:0 !important;}}'
  ].join("\n");

  function colorAlpha(c) {
    var m = String(c || "").match(/rgba?\(([^)]+)\)/);
    if (!m) return c === "transparent" ? 0 : 1;
    var p = m[1].split(",");
    return p.length > 3 ? parseFloat(p[3]) : 1;
  }
  function isGrayish(c) {
    var m = String(c || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!m) return false;
    var r = +m[1], g = +m[2], b = +m[3];
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    return max - min < 28 && max < 246 && min > 120;
  }
  function pxWidth(el, win) {
    var cs = win.getComputedStyle(el);
    return { w: el.getBoundingClientRect().width, css: cs };
  }
  // Marks the "A4 sheet" boxes of a print-styled page and the gray wrappers around them.
  function markPrintLayout(doc) {
    var win = doc.defaultView;
    if (!win || !doc.body) return false;
    var vw = doc.documentElement.clientWidth || win.innerWidth;
    var all = doc.body.querySelectorAll("*");
    var sheets = [];
    for (var i = 0; i < all.length && i < 4000; i++) {
      var el = all[i];
      if (/^(SCRIPT|STYLE|LINK|svg|SVG|CANVAS|IMG|TABLE|IFRAME|VIDEO)$/.test(el.tagName)) continue;
      var info = pxWidth(el, win);
      var cs = info.css;
      if (cs.display === "none" || cs.position === "fixed" || cs.position === "absolute") continue;
      var w = info.w;
      if (w < 380 || w > vw * 0.94) continue;
      var parent = el.parentElement;
      var pw = parent ? parent.getBoundingClientRect().width : vw;
      if (w > pw * 0.965 && parent !== doc.body && pw > vw * 0.94) continue;
      var shadow = cs.boxShadow && cs.boxShadow !== "none";
      var cls = String(el.className && el.className.baseVal != null ? el.className.baseVal : el.className || "");
      var named = /(^|[\s_-])(page|sheet|a4|paper|worksheet|container)([\s_-]|$)/i.test(cls);
      var bordered = parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderBottomWidth) > 0;
      var minh = parseFloat(cs.minHeight) || 0;
      var tall = minh > 600 || el.getBoundingClientRect().height > 500;
      if ((shadow || named || bordered) && tall) sheets.push(el);
    }
    var known = doc.body.querySelectorAll(".page-container, .pages-wrapper > .page, .a4-page, .sheet-a4");
    Array.prototype.forEach.call(known, function (el) {
      var r = el.getBoundingClientRect();
      if (r.width >= 300 && r.width <= vw * 0.97 && sheets.indexOf(el) < 0) sheets.push(el);
    });
    // keep only outermost sheets
    sheets = sheets.filter(function (el) {
      return !sheets.some(function (other) { return other !== el && other.contains(el); });
    });
    if (!sheets.length) return false;
    sheets.forEach(function (s) {
      s.classList.add("yh-proj-sheet");
      var p = s.parentElement;
      while (p && p !== doc.body && p !== doc.documentElement) {
        p.classList.add("yh-proj-outer");
        p = p.parentElement;
      }
    });
    return true;
  }
  function looksInteractiveApp(doc) {
    if (!doc.body) return false;
    var cs = doc.defaultView.getComputedStyle(doc.body);
    if (cs.overflow === "hidden" && doc.documentElement.scrollHeight <= doc.documentElement.clientHeight + 4) return true;
    return false;
  }
  function ensureStyle(doc) {
    var st = doc.getElementById("yh-proj-style");
    if (!st) {
      st = doc.createElement("style");
      st.id = "yh-proj-style";
      st.textContent = PROJ_CSS;
      (doc.head || doc.documentElement).appendChild(st);
    }
  }
  function isPrintControl(el) {
    if (!el || !el.getAttribute) return false;
    var tag = el.tagName;
    var role = el.getAttribute("role") || "";
    var click = String(el.getAttribute("onclick") || "");
    var labeled = tag === "BUTTON" || tag === "A" || role === "button" ||
      (tag === "INPUT" && /^(button|submit)$/i.test(el.type || "")) ||
      /window\.print|\.print\s*\(/.test(click);
    if (!labeled) return false;
    var text = String(el.textContent || el.value || el.getAttribute("aria-label") || "");
    return /window\.print|\.print\s*\(/.test(click) || /הדפס/.test(text);
  }
  // A screen-only bar above the form, with its own print button. The site toolbar already prints.
  function chromeBarFor(btn, doc) {
    var el = btn;
    var best = btn;
    var vw = (doc.body && doc.body.clientWidth) || doc.documentElement.clientWidth || 0;
    while (el && el !== doc.body && el !== doc.documentElement) {
      if (el.querySelector && el.querySelector("input, textarea, select, .write-line, .writing-lines")) break;
      var sheet = el.classList && (el.classList.contains("page-container") || el.classList.contains("yh-proj-sheet"));
      if (sheet && el.offsetHeight > 180) break;
      var wide = vw > 0 && el.offsetWidth >= vw * 0.55;
      var short = el.offsetHeight > 0 && el.offsetHeight <= 180;
      var toolbar = /^(HEADER|NAV)$/.test(el.tagName) && short;
      if ((wide && short) || toolbar) best = el;
      el = el.parentElement;
    }
    return best;
  }
  function hideWorksheetChrome(doc) {
    if (!doc || !doc.body) return;
    var nodes = doc.body.querySelectorAll("button, a, input, [role='button'], [onclick]");
    Array.prototype.forEach.call(nodes, function (btn) {
      if (!isPrintControl(btn)) return;
      var bar = chromeBarFor(btn, doc);
      if (bar && bar.classList) bar.classList.add("yh-hide-chrome");
    });
  }
  function applyHtmlMode(frame, mode, lomda) {
    var doc;
    try { doc = frame.contentDocument; } catch (e) { doc = null; }
    if (!doc || !doc.documentElement) return false;
    ensureStyle(doc);
    if (mode === "projector") {
      var marked = doc.querySelector(".yh-proj-sheet") ? true : markPrintLayout(doc);
      if (lomda && !marked) {
        doc.documentElement.removeAttribute("data-yh-proj");
        return false;
      }
      doc.documentElement.setAttribute("data-yh-proj", "1");
      hideWorksheetChrome(doc);
      return marked;
    }
    doc.documentElement.removeAttribute("data-yh-proj");
    return true;
  }
  function worksheetFullscreen() {
    return document.body.classList.contains("is-fs") || document.body.classList.contains("fs-fallback");
  }
  // Width a worksheet page should occupy: nearly the full screen in fullscreen, capped otherwise.
  function worksheetTargetWidth(frame) {
    var fs = worksheetFullscreen();
    var host = pagesHost();
    var stage = host && host.parentElement;
    var stageW = stage ? stage.clientWidth : window.innerWidth;
    if (frame && frame.clientWidth) stageW = Math.min(stageW, frame.clientWidth);
    var pad = fs ? 0 : 20;
    var availW = Math.max(200, stageW - pad);
    return fs ? availW : Math.min(availW, 1700);
  }
  function fitHtmlFrame(frame) {
    var doc;
    try { doc = frame && frame.contentDocument; } catch (e) { doc = null; }
    if (!doc || !doc.documentElement) return;
    var projector = state.htmlMode === "projector" && doc.documentElement.getAttribute("data-yh-proj") === "1";
    if (!projector) {
      doc.documentElement.style.zoom = state.zoom === 1 ? "" : String(state.zoom);
      state.htmlFit = 1;
      return;
    }
    doc.documentElement.style.zoom = "1";
    var page = doc.querySelector(".page-container") || doc.querySelector(".yh-proj-sheet");
    var natural = page ? (page.offsetWidth || page.getBoundingClientRect().width) : 0;
    var fit = natural > 40 ? worksheetTargetWidth(frame) / natural : 1;
    if (!isFinite(fit) || fit <= 0) fit = 1;
    state.htmlFit = fit;
    var z = fit * state.zoom;
    doc.documentElement.style.zoom = Math.abs(z - 1) < 0.004 ? "" : String(Math.round(z * 1000) / 1000);
  }
  function applyHtmlZoom(frame, zoom) {
    state.zoom = zoom;
    fitHtmlFrame(frame);
  }

  /* ---------- toolbar ---------- */
  function bar() { return hooks.toolbar ? hooks.toolbar() : null; }
  function mkBtn(id, text, title) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "ghost-btn aid-view-btn";
    b.id = id;
    b.textContent = text;
    if (title) b.title = title;
    return b;
  }
  function ensureToolbar() {
    var host = bar();
    if (!host || host.querySelector("#aidDownloadBtn")) return;
    var dl = mkBtn("aidDownloadBtn", "הורד", "הורדת הקובץ המקורי");
    var mode = mkBtn("aidViewModeBtn", "תצוגת הדפסה", "מעבר בין תצוגת מקרן לתצוגת הדפסה");
    var before = hooks.toolbarBefore ? hooks.toolbarBefore() : null;
    host.insertBefore(mode, before);
    host.insertBefore(dl, mode);
    dl.hidden = true;
    mode.hidden = true;
    dl.onclick = function () { if (state.row) download(state.row); };
    mode.onclick = function () { toggleMode(); };
  }
  function injectCss() {
    if (document.getElementById("aid-view-css")) return;
    var st = document.createElement("style");
    st.id = "aid-view-css";
    st.textContent = [
      ".aid-view-btn{font-weight:800;white-space:nowrap;}",
      ".aid-view-btn[hidden]{display:none !important;}",
      ".aid-dl{position:absolute;top:38px;left:6px;z-index:3;display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 10px;border:1px solid #c9a227;border-radius:999px;background:#fff8dc;color:#1c140c;font:800 0.74rem inherit;cursor:pointer;box-shadow:0 2px 6px rgba(20,15,10,.25);}",
      ".aid-dl:hover{background:#f6e7ad;}",
      ".aid-fmt{position:absolute;top:6px;right:6px;z-index:3;padding:2px 8px;border-radius:999px;background:rgba(20,15,10,.78);color:#fff8dc;font:800 0.7rem inherit;letter-spacing:.03em;pointer-events:none;}",
      ".aid-fmt.is-html{background:#1f4e79;color:#fff;}",
      ".aid-fmt.is-pdf{background:#8a2b1f;color:#fff;}"
    ].join("\n") + (hooks.css || "");
    document.head.appendChild(st);
  }

  function setToolbar(row, kind) {
    ensureToolbar();
    var dl = document.getElementById("aidDownloadBtn");
    var mode = document.getElementById("aidViewModeBtn");
    if (!dl || !mode) return;
    var canDl = downloadable(row);
    dl.hidden = !canDl;
    if (canDl) dl.textContent = downloadLabel(row);
    var showMode = kind === "html" || kind === "lomda-html" || kind === "pages";
    mode.hidden = !showMode;
    updateModeLabel();
  }
  function updateModeLabel() {
    var mode = document.getElementById("aidViewModeBtn");
    if (!mode) return;
    if (state.kind === "pages") {
      mode.textContent = state.fit === "width" ? "עמוד שלם" : "לרוחב (מקרן)";
      mode.title = state.fit === "width" ? "הצגת כל העמוד במבט אחד" : "התאמה לרוחב המסך למקרן";
    } else {
      mode.textContent = state.htmlMode === "projector" ? "תצוגת הדפסה" : "תצוגת מקרן";
      mode.title = state.htmlMode === "projector" ? "הצגת פריסת ההדפסה המקורית" : "חזרה לתצוגת מקרן";
    }
  }
  function toggleMode() {
    if (state.kind === "pages") {
      state.fit = state.fit === "width" ? "page" : "width";
      state.zoom = 1;
      applyPagesLayout();
      reportZoom();
    } else if (state.frame) {
      state.htmlMode = state.htmlMode === "projector" ? "print" : "projector";
      applyHtmlMode(state.frame, state.htmlMode, state.kind === "lomda-html");
      applyHtmlZoom(state.frame, state.zoom);
      if (hooks.afterHtmlLayout) hooks.afterHtmlLayout(state.frame);
    }
    updateModeLabel();
  }

  /* ---------- PDF / images layout ---------- */
  function pagesHost() { return hooks.pagesHost ? hooks.pagesHost() : null; }
  function relayoutHtml() {
    if ((state.kind !== "html" && state.kind !== "lomda-html") || !state.frame) return;
    fitHtmlFrame(state.frame);
    if (hooks.afterHtmlLayout) hooks.afterHtmlLayout(state.frame);
  }
  function applyPagesLayout() {
    if (state.kind === "html" || state.kind === "lomda-html") { relayoutHtml(); return; }
    var host = pagesHost();
    if (!host) return;
    var stage = host.parentElement;
    var on = state.kind === "pages" && host.isConnected;
    document.body.classList.toggle("aid-fit-width", on && state.fit === "width");
    document.body.classList.toggle("aid-fit-page", on && state.fit === "page");
    if (stage && hooks.stageClass !== false && stage.id) stage.classList.toggle("aid-proj-stage", on);
    if (!on) { host.style.removeProperty("--aid-w"); return; }
    var availW = worksheetTargetWidth(null);
    var stageH = stage ? stage.clientHeight : window.innerHeight;
    var scroller = stage ? stage.parentElement : null;
    if (stage && ((stage.scrollHeight > stageH + 2) || (scroller && scroller.scrollHeight > scroller.clientHeight + 2 && stageH > scroller.clientHeight))) {
      // The stage grows with its content (the mishnah viewer): use the visible height instead.
      var top = Math.max(0, stage.getBoundingClientRect().top);
      stageH = Math.min(stageH, window.innerHeight - top);
    }
    var availH = Math.max(200, stageH - 16);
    var media = host.querySelector("img, canvas");
    var ratio = 1.4142;
    if (media) {
      var mw = media.naturalWidth || media.width, mh = media.naturalHeight || media.height;
      if (mw && mh) ratio = mh / mw;
    }
    var base;
    if (state.fit === "width") base = availW;
    else base = Math.min(availW, availH / ratio);
    host.style.setProperty("--aid-w", Math.round(base * state.zoom) + "px");
    host.style.transform = "";
  }
  function reportZoom() {
    var r = hooks.zoomReadout ? hooks.zoomReadout() : document.getElementById("aidZoomReadout");
    if (r) r.textContent = Math.round(state.zoom * 100) + "%";
  }

  /* Called by the site's zoom handler. Returns true when AidView handled it. */
  function zoom(next) {
    if (state.kind === "pages") {
      state.zoom = Math.max(0.4, Math.min(3, next));
      applyPagesLayout();
      reportZoom();
      return true;
    }
    if ((state.kind === "html" || state.kind === "lomda-html") && state.frame) {
      state.zoom = Math.max(0.4, Math.min(3, next));
      applyHtmlZoom(state.frame, state.zoom);
      reportZoom();
      if (hooks.afterHtmlLayout) hooks.afterHtmlLayout(state.frame);
      return true;
    }
    return false;
  }
  function zoomValue() { return state.zoom; }

  /* ---------- showing ---------- */
  function reset() {
    state.token++;
    state.row = null;
    state.kind = "";
    state.frame = null;
    state.html = "";
    document.body.classList.remove("aid-fit-width", "aid-fit-page");
    var dl = document.getElementById("aidDownloadBtn");
    var mode = document.getElementById("aidViewModeBtn");
    if (dl) dl.hidden = true;
    if (mode) mode.hidden = true;
  }

  // Shows an HTML worksheet in the given iframe with projector styling by default.
  function showHtml(row, frame, opts) {
    opts = opts || {};
    state.row = row;
    state.kind = opts.lomda ? "lomda-html" : "html";
    state.frame = frame;
    state.htmlMode = opts.lomda ? "print" : "projector";
    state.zoom = 1;
    var token = ++state.token;
    frame.classList.add("aid-html-frame");
    // Keep whatever sandbox the site set: srcdoc pages inherit it, and a sandbox without
    // allow-same-origin would block the projector styling, so same-origin is allowed for
    // sandboxed frames (the content is the teacher's own upload, as before).
    if (frame.hasAttribute("sandbox")) frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-modals allow-popups allow-forms");
    setToolbar(row, state.kind);
    reportZoom();
    return loadHtml(row).then(function (html) {
      if (token !== state.token) return;
      state.html = html;
      frame.removeAttribute("src");
      frame.srcdoc = withBase(html, row);
      frame.addEventListener("load", function onload() {
        if (token !== state.token) return;
        var run = function () {
          if (token !== state.token || !frame.isConnected) return;
          if (opts.lomda) {
            // Lomdot keep their own layout unless they are clearly a print-style page.
            var doc = null;
            try { doc = frame.contentDocument; } catch (e) {}
            if (doc && markPrintLayout(doc) && !looksInteractiveApp(doc)) {
              state.htmlMode = "projector";
              applyHtmlMode(frame, "projector", true);
            }
            updateModeLabel();
          } else {
            applyHtmlMode(frame, state.htmlMode, false);
          }
          fitHtmlFrame(frame);
          if (opts.onReady) opts.onReady(frame);
        };
        var doc = null;
        try { doc = frame.contentDocument; } catch (e) {}
        var ready = doc && doc.fonts && doc.fonts.ready ? doc.fonts.ready : Promise.resolve();
        Promise.resolve(ready).then(function () { setTimeout(run, 60); }, function () { setTimeout(run, 60); });
        [400, 1200, 2500].forEach(function (ms) {
          setTimeout(function () {
            if (token !== state.token || !frame.isConnected) return;
            try {
              var d = frame.contentDocument;
              if (!d || !d.documentElement) return;
              var active = d.documentElement.getAttribute("data-yh-proj") === "1";
              if (!active && !opts.lomda && state.htmlMode === "projector") active = true;
              if (!active) return;
              if (!d.querySelector(".yh-proj-sheet")) markPrintLayout(d);
              if (d.querySelector(".yh-proj-sheet, .page-container")) {
                if (opts.lomda && state.htmlMode !== "projector" && !looksInteractiveApp(d)) { state.htmlMode = "projector"; updateModeLabel(); }
                applyHtmlMode(frame, "projector", false);
                fitHtmlFrame(frame);
                if (opts.onReady) opts.onReady(frame);
              }
            } catch (e) {}
          }, ms);
        });
      });
    }).catch(function () {
      if (token !== state.token) return;
      if (row.file) frame.src = row.file;
      else if (row.html) frame.srcdoc = row.html;
    });
  }

  function shownPages(row) {
    state.row = row;
    state.kind = "pages";
    state.fit = "width";
    state.zoom = 1;
    state.frame = null;
    state.token++;
    setToolbar(row, "pages");
    reportZoom();
    applyPagesLayout();
    var host = pagesHost();
    if (host && global.MutationObserver) {
      var obs = new MutationObserver(function () { if (state.kind === "pages") applyPagesLayout(); });
      obs.observe(host, { childList: true });
      host.querySelectorAll("img").forEach(function (img) {
        if (!img.complete) img.addEventListener("load", function () { if (state.kind === "pages") applyPagesLayout(); });
      });
    }
  }
  function shownOther(row) {
    state.row = row;
    state.kind = "other";
    state.frame = null;
    state.token++;
    document.body.classList.remove("aid-fit-width", "aid-fit-page");
    setToolbar(row, "other");
  }

  /* ---------- print ---------- */
  function printHtml(row) {
    var win = window.open("", "printAid");
    if (!win) { toast("יש לאפשר חלון הדפסה"); return; }
    loadHtml(row).then(function (html) {
      win.document.open();
      win.document.write(html);
      win.document.close();
      var go = function () {
        setTimeout(function () {
          try { win.focus(); } catch (e) {}
          try { win.print(); } catch (e) {}
        }, 500);
      };
      if (win.document.readyState === "complete") go();
      else win.addEventListener("load", go);
      setTimeout(go, 2500);
    }).catch(function () {
      try { win.close(); } catch (e) {}
      toast("ההדפסה נכשלה");
    });
  }

  /* ---------- cards ---------- */
  function decorateCard(card, row) {
    if (!card || !row) return;
    var fmt = formatOf(row);
    if ((fmt === "html" && !isZipAid(row)) || fmt === "pdf") {
      var tag = document.createElement("span");
      tag.className = "aid-fmt is-" + fmt;
      tag.textContent = FORMAT_LABEL[fmt];
      card.appendChild(tag);
    }
    if (!downloadable(row)) return;
    var b = document.createElement("button");
    b.type = "button";
    b.className = "aid-dl";
    b.title = "הורדת הקובץ";
    b.setAttribute("aria-label", "הורדת " + (row.name || "הקובץ"));
    b.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M6 11l6 6 6-6M4 21h16"/></svg><span>הורד</span>';
    b.onclick = function (e) { e.stopPropagation(); e.preventDefault(); download(row); };
    card.appendChild(b);
  }

  function init(h) {
    hooks = h || {};
    injectCss();
    ensureToolbar();
    window.addEventListener("resize", function () { applyPagesLayout(); });
    document.addEventListener("fullscreenchange", function () { setTimeout(applyPagesLayout, 120); });
  }

  global.AidView = {
    init: init,
    state: state,
    isHtmlFileAid: isHtmlFileAid,
    isHtmlWorksheet: isHtmlWorksheet,
    isZipAid: isZipAid,
    isPdf: isPdf,
    formatOf: formatOf,
    downloadable: downloadable,
    download: download,
    loadHtml: loadHtml,
    printHtml: printHtml,
    showHtml: showHtml,
    shownPages: shownPages,
    shownOther: shownOther,
    reset: reset,
    zoom: zoom,
    zoomValue: zoomValue,
    relayout: applyPagesLayout,
    decorateCard: decorateCard,
    markPrintLayout: markPrintLayout
  };
})(window);
