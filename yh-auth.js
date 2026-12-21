/* Shared YH-EDU accounts module. Copy this file unchanged into each site.
   TODO: Later, optionally add a stronger custom password / additional sign-in step on top of Google sign-in. Not urgent. */
(function (global) {
  "use strict";

  var SDK = "10.14.1";
  var OWNER_EMAILS = ["yosefyotam@gmail.com", "1003870383@jerschools.org.il"];
  var SITES = { tefillin: 1, kiddushin: 1, berakhot: 1 };
  var TYPES = { youtube: 1, link: 1, lomda: 1, quote: 1, html: 1, pages: 1, video: 1, file: 1, "lomda-zip": 1 };
  var QUOTE_MAX = 20000;
  var HTML_MAX = 700 * 1024;
  var FILE_MAX = 50 * 1024 * 1024;
  var FILE_TOAST = "העלאת קבצים תופעל בקרוב";
  var LOCAL_DB = "yh-local-aids";
  var LOCAL_STORE = "files";
  var LEGACY_DBS = ["tefillin-teachers", "berakhot-teachers"];
  var TEFILLIN_SUGYOT = { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1, h: 1, i: 1, j: 1, k: 1, l: 1, m: 1, mid: 1 };
  var KIDDUSHIN_SUGYOT = { "12a": 1 };

  (function seedKiddushin() {
    var n;
    for (n = 1; n <= 44; n++) {
      KIDDUSHIN_SUGYOT[n < 10 ? "0" + n : String(n)] = 1;
      if (n >= 10) KIDDUSHIN_SUGYOT[String(n)] = 1;
    }
  })();

  var sdk = null;
  var app = null;
  var auth = null;
  var db = null;
  var storage = null;
  var fbUser = null;
  var mode = "boot";
  var adminCache = false;
  var readyOnce = false;
  var resolveReady = function () {};
  var readyPromise = new Promise(function (resolve) { resolveReady = resolve; });
  var urlCache = {};
  var aidPaths = {};
  var migrationBusy = false;
  var migrationOffered = false;
  var migrationUid = "";

  function storageOn() { return global.YH_STORAGE_ENABLED === true; }
  function emuOn() { return /(?:\?|&)emu=1(?:&|$)/.test(global.location ? global.location.search : ""); }

  function finishReady() {
    if (readyOnce) return;
    readyOnce = true;
    resolveReady();
  }

  function emit(name) {
    if (name === "yh-aids-changed") clearAidCaches();
    try { global.dispatchEvent(new CustomEvent(name)); } catch (e) {}
  }

  function toast(msg) {
    try {
      if (typeof global.showToast === "function") { global.showToast(msg); return; }
    } catch (e) {}
    var el = global.document && document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("is-on");
    setTimeout(function () { el.classList.remove("is-on"); }, 3200);
  }

  function showOfflineBanner() {
    if (!global.document) return;
    if (document.getElementById("yhOfflineBanner")) return;
    var bar = document.createElement("div");
    bar.id = "yhOfflineBanner";
    bar.setAttribute("role", "status");
    bar.textContent = "מצב לא מקוון";
    bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:220;background:#8a1c1c;color:#fff;text-align:center;font:700 15px Assistant,Frank Ruhl Libre,serif;padding:8px 12px;";
    (document.body || document.documentElement).appendChild(bar);
  }

  function goOffline() {
    mode = "offline";
    showOfflineBanner();
    finishReady();
    emit("yh-auth");
  }

  function loadModule(name) {
    return import("https://www.gstatic.com/firebasejs/" + SDK + "/firebase-" + name + ".js");
  }


  function photoOf(u) {
    if (!u) return "";
    if (u.photoURL) return u.photoURL;
    var list = u.providerData || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].photoURL) return list[i].photoURL;
    }
    return "";
  }
  function user() {
    if (!fbUser) return null;
    return {
      uid: fbUser.uid,
      name: fbUser.displayName || "",
      email: fbUser.email || "",
      photoURL: photoOf(fbUser)
    };
  }

  function isOwner() {
    if (!fbUser || !fbUser.email) return false;
    if (fbUser.emailVerified !== true) return false;
    var email = String(fbUser.email).trim().toLowerCase();
    return OWNER_EMAILS.some(function (item) { return item === email; });
  }

  function isAdmin() { return adminCache === true; }

  function refreshAdmin() {
    adminCache = false;
    if (!db || !sdk || !fbUser) return Promise.resolve(false);
    return sdk.getDoc(sdk.doc(db, "admins", fbUser.uid)).then(function (snap) {
      adminCache = !!(snap && snap.exists());
      return adminCache;
    }).catch(function () {
      adminCache = false;
      return false;
    });
  }

  function ensureProfile() {
    if (!isOwner() || !db || !sdk || !fbUser) return Promise.resolve();
    var u = user();
    return sdk.setDoc(sdk.doc(db, "users", u.uid), {
      displayName: u.name || "",
      email: u.email || "",
      updatedAt: sdk.serverTimestamp()
    }, { merge: true }).catch(function () {});
  }

  function markMigrated() {
    if (!isOwner() || !db || !sdk || !fbUser) return Promise.resolve();
    var u = user();
    try { localStorage.setItem("yh-migrated:" + u.uid, "1"); } catch (e) {}
    try { localStorage.setItem("yh-legacy-migrated", "1"); } catch (e) {}
    return sdk.setDoc(sdk.doc(db, "users", u.uid), {
      displayName: u.name || "",
      email: u.email || "",
      migratedAt: sdk.serverTimestamp(),
      updatedAt: sdk.serverTimestamp()
    }, { merge: true }).catch(function () {});
  }

  function toInt(v) {
    if (v == null || v === "") return null;
    var n = Number(v);
    if (!isFinite(n)) return null;
    return Math.trunc(n);
  }

  function siteForSugya(sugya, fallback) {
    var id = sugya == null ? "" : String(sugya);
    if (id && KIDDUSHIN_SUGYOT[id]) return "kiddushin";
    if (id && TEFILLIN_SUGYOT[id]) return "tefillin";
    return fallback || "";
  }

  function safeName(name) {
    var base = String(name || "file").split(/[/\\]/).pop();
    base = base.replace(/[^\w.\-\u0590-\u05FF ]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!base || base === "." || base === "..") base = "file";
    return base;
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function blobUrl(id, part, blob) {
    if (!(blob instanceof Blob)) return "";
    var key = String(id) + ":" + part;
    if (urlCache[key]) return urlCache[key];
    var url = URL.createObjectURL(blob);
    urlCache[key] = url;
    return url;
  }

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (e) { return fallback; }
  }

  function eachKey(fn) {
    try {
      var i;
      for (i = 0; i < localStorage.length; i++) fn(localStorage.key(i));
    } catch (e) {}
  }

  function keepUser(name) {
    name = String(name || "").trim();
    if (!name || name === "guest" || name === "_guest") return "";
    return name;
  }

  function fileToPages(file, opts) {
    var type = (file.type || "").toLowerCase();
    var name = (file.name || "").toLowerCase();
    if (type.indexOf("image/") === 0) {
      return file.arrayBuffer().then(function (buf) {
        return { type: "pages", pages: [new Blob([buf], { type: file.type || "image/jpeg" })], fileBlob: new Blob([buf], { type: file.type }) };
      });
    }
    if (type.indexOf("video/") === 0 || /\.(mp4|webm|mov|m4v)$/.test(name)) {
      return file.arrayBuffer().then(function (buf) {
        return { type: "video", pages: [], fileBlob: new Blob([buf], { type: file.type || "video/mp4" }) };
      });
    }
    if (type.indexOf("pdf") !== -1 || name.slice(-4) === ".pdf") {
      if (!global.pdfjsLib) {
        return file.arrayBuffer().then(function (buf) {
          return { type: "file", pages: [], fileBlob: new Blob([buf], { type: "application/pdf" }) };
        });
      }
      return file.arrayBuffer().then(function (buf) {
        var copy = buf.slice(0);
        return global.pdfjsLib.getDocument({ data: buf }).promise.then(function (doc) {
          var jobs = [];
          var pageNo;
          for (pageNo = 1; pageNo <= Math.min(doc.numPages, 20); pageNo++) {
            jobs.push(doc.getPage(pageNo).then(function (page) {
              var viewport = page.getViewport({ scale: 1.6 });
              var canvas = document.createElement("canvas");
              canvas.width = viewport.width;
              canvas.height = viewport.height;
              return page.render({ canvasContext: canvas.getContext("2d"), viewport: viewport }).promise.then(function () {
                return new Promise(function (resolve) {
                  canvas.toBlob(function (blob) { resolve(blob); }, "image/jpeg", 0.86);
                });
              });
            }));
          }
          return Promise.all(jobs).then(function (pages) {
            return { type: "pages", pages: pages.filter(Boolean), fileBlob: new Blob([copy], { type: "application/pdf" }) };
          });
        });
      });
    }
    if (opts && opts.lomda) {
      return file.arrayBuffer().then(function (buf) {
        var typ = file.type || "application/octet-stream";
        var zip = typ.indexOf("zip") !== -1 || /\.zip$/i.test(name);
        return { type: zip ? "lomda-zip" : "lomda", pages: [], fileBlob: new Blob([buf], { type: typ }) };
      });
    }
    return Promise.reject(new Error("type"));
  }

  function asFile(blob, name) {
    if (blob instanceof File) return blob;
    try { return new File([blob], name || "file", { type: blob.type || "application/octet-stream" }); }
    catch (e) { return blob; }
  }

  function openLocal() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) { reject(new Error("idb")); return; }
      var req = indexedDB.open(LOCAL_DB, 1);
      req.onupgradeneeded = function () {
        var base = req.result;
        if (!base.objectStoreNames.contains(LOCAL_STORE)) {
          var os = base.createObjectStore(LOCAL_STORE, { keyPath: "id" });
          os.createIndex("site", "site", { unique: false });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function withLocal(modeName, fn) {
    return openLocal().then(function (base) {
      return new Promise(function (resolve, reject) {
        var tx = base.transaction(LOCAL_STORE, modeName);
        var store = tx.objectStore(LOCAL_STORE);
        var value;
        Promise.resolve().then(function () { return fn(store); }).then(function (v) {
          value = v;
        }).catch(function (err) { reject(err); });
        tx.oncomplete = function () { base.close(); resolve(value); };
        tx.onerror = function () { base.close(); reject(tx.error); };
        tx.onabort = function () { base.close(); reject(tx.error || new Error("abort")); };
      });
    });
  }

  function saveLocalRow(row) {
    return withLocal("readwrite", function (store) { store.put(row); return row; });
  }

  function deleteLocalRow(id) {
    return withLocal("readwrite", function (store) { store.delete(id); }).catch(function () {});
  }

  function allLocalRows() {
    return withLocal("readonly", function (store) {
      return new Promise(function (resolve, reject) {
        var req = store.getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { reject(req.error); };
      });
    }).catch(function () { return []; });
  }

  function hydrateStored(row) {
    var out = {};
    Object.keys(row || {}).forEach(function (k) { out[k] = row[k]; });
    if (row.pages && row.pages.length && typeof row.pages[0] !== "string") {
      out.pages = row.pages.map(function (blob, i) { return blobUrl(row.id, "p" + i, blob); });
    }
    if (row.fileBlob instanceof Blob) out.file = blobUrl(row.id, "file", row.fileBlob);
    out.personal = true;
    if (out.browserOnly) out.localNote = "רק בדפדפן הזה";
    return out;
  }

  function creatorFromRef(ref) {
    try {
      if (ref && ref.parent && ref.parent.parent && ref.parent.id === "aids") return ref.parent.parent.id;
    } catch (e) {}
    var path = ref && ref.path ? String(ref.path) : "";
    var match = path.match(/(?:^|\/)users\/([^/]+)\/aids\/[^/]+$/);
    return match ? match[1] : "";
  }

  function rememberAid(id, creatorUid) {
    if (id && creatorUid) aidPaths[id] = creatorUid;
  }

  function mapCloud(id, data, creatorUid) {
    var row = {
      id: id,
      site: data.site,
      type: data.type,
      role: data.role,
      kind: data.kind,
      name: data.name,
      personal: true,
      fromCloud: true
    };
    if (creatorUid) {
      row.creatorUid = creatorUid;
      rememberAid(id, creatorUid);
    }
    ["sugya", "url", "youtubeId", "text", "html", "storagePath", "contentType", "legacyId"].forEach(function (k) {
      if (data[k] != null && data[k] !== "") row[k] = data[k];
    });
    if (data.perek != null) row.perek = data.perek;
    if (data.mish != null) row.mish = data.mish;
    if (data.pageCount != null) row.pageCount = data.pageCount;
    if (data.size != null) row.size = data.size;
    return row;
  }

  function attachStorageUrls(row) {
    if (!storageOn() || !storage || !sdk || !row.storagePath) return Promise.resolve(row);
    var base = String(row.storagePath).replace(/\/[^/]+$/, "");
    var jobs = [cachedDownloadUrl(row.storagePath, function () { return sdk.getDownloadURL(sdk.ref(storage, row.storagePath)); }).then(function (url) { row.file = url; }).catch(function () {})];
    var count = Number(row.pageCount) || 0;
    if (count > 0) {
      row.pages = [];
      var i;
      for (i = 1; i <= count; i++) {
        (function (n) {
          jobs.push(cachedDownloadUrl(base + "/p" + pad2(n) + ".jpg", function () { return sdk.getDownloadURL(sdk.ref(storage, base + "/p" + pad2(n) + ".jpg")); }).then(function (url) {
            row.pages[n - 1] = url;
          }).catch(function () {}));
        })(i);
      }
    }
    return Promise.all(jobs).then(function () {
      if (row.pages) row.pages = row.pages.filter(Boolean);
      return row;
    });
  }


  /* In-memory caches: the cloud list per user+site and Storage download URLs.
     Cleared when this tab saves/deletes an aid, and when the signed-in user changes. */
  var cloudListCache = {};
  var cloudListInflight = {};
  var downloadUrlCache = {};
  var CLOUD_CACHE_MS = 120000;
  function clearAidCaches() { cloudListCache = {}; cloudListInflight = {}; downloadUrlCache = {}; }
  function cachedCloudList(key, loader) {
    var hit = cloudListCache[key];
    if (hit && Date.now() - hit.at < CLOUD_CACHE_MS) return Promise.resolve(hit.rows);
    if (cloudListInflight[key]) return cloudListInflight[key];
    var job = loader().then(function (rows) {
      if (cloudListInflight[key] === job) {
        cloudListCache[key] = { at: Date.now(), rows: rows };
        delete cloudListInflight[key];
      }
      return rows;
    }, function (err) {
      if (cloudListInflight[key] === job) delete cloudListInflight[key];
      throw err;
    });
    cloudListInflight[key] = job;
    return job;
  }
  function cachedDownloadUrl(path, loader) {
    if (downloadUrlCache[path]) return downloadUrlCache[path];
    var job = loader().then(function (url) {
      if (!url) delete downloadUrlCache[path];
      return url;
    }, function (err) { delete downloadUrlCache[path]; throw err; });
    downloadUrlCache[path] = job;
    return job;
  }

  function loadCloud(site) {
    if (!db || !sdk || !fbUser) return Promise.resolve([]);
    var key = fbUser.uid + "|" + site;
    return cachedCloudList(key, function () { return loadCloudFresh(site); }).then(function (rows) {
      return rows.map(function (row) { return Object.assign({}, row, row.mishnayot ? { mishnayot: row.mishnayot.slice() } : {}); });
    });
  }

  function loadCloudFresh(site) {
    if (!db || !sdk || !fbUser) return Promise.resolve([]);
    var q = sdk.query(sdk.collectionGroup(db, "aids"), sdk.where("site", "==", site));
    return sdk.getDocs(q).then(function (snap) {
      var rows = [];
      snap.forEach(function (docSnap) {
        rows.push(mapCloud(docSnap.id, docSnap.data() || {}, creatorFromRef(docSnap.ref)));
      });
      return rows;
    }).catch(function () {
      if (!isOwner()) return [];
      return sdk.getDocs(sdk.collection(db, "users", fbUser.uid, "aids")).then(function (snap) {
        var rows = [];
        snap.forEach(function (docSnap) {
          var data = docSnap.data() || {};
          if (data.site === site) rows.push(mapCloud(docSnap.id, data, creatorFromRef(docSnap.ref) || fbUser.uid));
        });
        return rows;
      }).catch(function () { return []; });
    });
  }

  function matches(row, filter) {
    if (!filter) return true;
    if (filter.sugya && String(row.sugya || "") !== String(filter.sugya)) return false;
    if (filter.perek != null && Number(row.perek) !== Number(filter.perek)) return false;
    if (filter.mish != null) {
      var mishOk = Number(row.mish) === Number(filter.mish);
      var list = row.mishnayot || [];
      var listOk = list.some(function (n) { return Number(n) === Number(filter.mish); });
      if (!mishOk && !listOk) return false;
    }
    return true;
  }

  function parseAidList(raw) {
    if (!raw) return [];
    if (typeof raw === "string") {
      try { raw = JSON.parse(raw); } catch (e) { return []; }
    }
    return Array.isArray(raw) ? raw : [];
  }

  function rowsFromKey(key) {
    var m = String(key || "").match(/^(tefillin-yt|tefillin-quotes|kiddushin-yt|kiddushin-quotes):(.*)$/);
    var b = !m && String(key || "").match(/^berakhot-yt-(.+)$/);
    if (!m && !b) return [];
    var username = keepUser(m ? m[2] : b[1]);
    if (!username) return [];
    var kind = m ? m[1] : "berakhot-yt";
    var fallback = kind.indexOf("kiddushin") === 0 ? "kiddushin" : (kind.indexOf("berakhot") === 0 ? "berakhot" : "tefillin");
    return parseAidList(readJson(key, [])).map(function (row) {
      var site = fallback === "berakhot" ? "berakhot" : siteForSugya(row && row.sugya, fallback);
      return { row: row, site: site, username: username, source: "ls:" + key };
    });
  }

  function legacyLocalRows() {
    var found = [];
    eachKey(function (key) {
      rowsFromKey(key).forEach(function (item) {
        if (item.site) found.push(item);
      });
    });
    return found;
  }

  function readIdb(dbName) {
    return new Promise(function (resolve) {
      if (!global.indexedDB) { resolve([]); return; }
      var req = indexedDB.open(dbName);
      req.onerror = function () { resolve([]); };
      req.onsuccess = function () {
        var base = req.result;
        if (!base.objectStoreNames.contains("files")) { base.close(); resolve([]); return; }
        try {
          var tx = base.transaction("files", "readonly");
          var g = tx.objectStore("files").getAll();
          g.onsuccess = function () { base.close(); resolve(g.result || []); };
          g.onerror = function () { base.close(); resolve([]); };
        } catch (e) { base.close(); resolve([]); }
      };
    });
  }

  function legacyIdbRows() {
    var listed = Promise.resolve([]);
    if (global.indexedDB && indexedDB.databases) {
      listed = indexedDB.databases().then(function (all) {
        var have = {};
        (all || []).forEach(function (d) { if (d && d.name) have[d.name] = 1; });
        return LEGACY_DBS.filter(function (name) { return have[name]; });
      }).catch(function () { return []; });
    }
    return listed.then(function (names) {
      return Promise.all(names.map(function (name) {
        return readIdb(name).then(function (rows) {
          return rows.map(function (row) {
            var site = name === "berakhot-teachers" ? "berakhot" : siteForSugya(row && row.sugya, "");
            if (!site && row && row.perek != null && row.mish != null && !row.sugya) site = "berakhot";
            return { row: row, site: site, username: keepUser(row && row.username), source: "idb:" + name };
          }).filter(function (item) { return item.site && item.row; });
        });
      }));
    }).then(function (groups) {
      var flat = [];
      groups.forEach(function (list) { flat = flat.concat(list); });
      return flat;
    });
  }

  function isFileRow(row) {
    if (!row) return false;
    if (row.fileBlob instanceof Blob && row.type !== "youtube" && row.type !== "link" && row.type !== "quote") {
      if (row.html && String(row.html).length <= HTML_MAX) return false;
      return true;
    }
    return row.type === "pages" || row.type === "video" || row.type === "file" || row.type === "lomda-zip";
  }

  function uiFromLegacy(item) {
    var row = hydrateStored(item.row || {});
    row.site = item.site;
    row.personal = true;
    row.legacy = true;
    if (!row.username && item.username) row.username = item.username;
    if (isFileRow(item.row)) {
      row.browserOnly = true;
      row.localNote = "רק בדפדפן הזה";
    }
    return row;
  }

  function listAids(site, filter) {
    return readyPromise.then(function () {
      if (!SITES[site]) return [];
      if (mode === "offline") {
        return legacyIdbRows().then(function (idb) {
          var rows = legacyLocalRows().concat(idb).filter(function (item) { return item.site === site; }).map(uiFromLegacy);
          return allLocalRows().then(function (local) {
            local.forEach(function (row) {
              if (row.site === site) rows.push(hydrateStored(row));
            });
            return rows.filter(function (row) { return matches(row, filter); });
          });
        });
      }
      if (!fbUser) return [];
      return loadCloud(site).then(function (cloud) {
        // Resolve Storage URLs only for the aids of the current mishnah / filter.
        cloud = cloud.filter(function (row) { return matches(row, filter); });
        return Promise.all(cloud.map(attachStorageUrls)).then(function (readyRows) {
          return allLocalRows().then(function (local) {
            var extra = [];
            local.forEach(function (row) {
              if (row.site === site) extra.push(hydrateStored(row));
            });
            var wantLegacy = isOwner() || mode === "offline";
            var legacyJob = wantLegacy ? legacyIdbRows().then(function (idb) {
              return legacyLocalRows().concat(idb).filter(function (item) { return item.site === site; }).map(uiFromLegacy);
            }) : Promise.resolve([]);
            return legacyJob.then(function (legacy) {
              var ids = {};
              var legacyIds = {};
              readyRows.forEach(function (row) {
                ids[row.id] = 1;
                if (row.legacyId) legacyIds[String(row.legacyId)] = 1;
              });
              extra.concat(legacy).forEach(function (row) {
                if (row.id && (ids[row.id] || legacyIds[String(row.id)] || legacyIds[String(row.legacyId || "")])) return;
                ids[row.id] = 1;
                readyRows.push(row);
              });
              return readyRows.filter(function (row) { return matches(row, filter); });
            });
          });
        });
      }).catch(function () { return []; });
    });
  }

  function byteLen(value) {
    var text = String(value || "");
    if (global.TextEncoder) {
      try { return new TextEncoder().encode(text).length; } catch (e) {}
    }
    return text.length;
  }

  function cloudableWithoutFile(row, type, html, text) {
    if (type === "youtube") return !!row.youtubeId;
    if (type === "link") return !!row.url;
    if (type === "lomda") return !!row.url && !html;
    if (type === "quote") return !!text && String(text).length <= QUOTE_MAX;
    if (type === "html") return !!html && byteLen(html) <= HTML_MAX;
    return false;
  }

  function buildPayload(site, row, extra) {
    var data = {
      site: site,
      type: extra.type,
      role: String(row.role || "עזרים"),
      kind: String(row.kind || extra.type || "עזר"),
      name: String(row.name || "עזר").slice(0, 300),
      createdAt: sdk.serverTimestamp(),
      updatedAt: sdk.serverTimestamp()
    };
    if (row.sugya) data.sugya = String(row.sugya);
    var perek = toInt(row.perek);
    var mish = toInt(row.mish);
    if (perek != null) data.perek = perek;
    if (mish != null) data.mish = mish;
    if (row.url) data.url = String(row.url);
    if (row.youtubeId) data.youtubeId = String(row.youtubeId);
    if (extra.text) data.text = String(extra.text);
    if (extra.html) data.html = String(extra.html);
    if (extra.storagePath) data.storagePath = extra.storagePath;
    if (extra.contentType) data.contentType = extra.contentType;
    if (extra.size != null) data.size = extra.size;
    if (extra.pageCount) data.pageCount = extra.pageCount;
    if (row.legacyId) data.legacyId = String(row.legacyId);
    return data;
  }

  function uploadParsed(uid, aidId, parsed, file) {
    var base = "users/" + uid + "/aids/" + aidId;
    var blob = (parsed && parsed.fileBlob) || file;
    var name = safeName((file && file.name) || (blob && blob.name) || (parsed && parsed.type) || "file");
    var mainPath = base + "/" + name;
    var jobs = [];
    var contentType = (blob && blob.type) || (file && file.type) || "";
    if (/\.html?$/i.test(name) && (!contentType || contentType === "application/octet-stream")) contentType = "text/html";
    if (blob) jobs.push(sdk.uploadBytes(sdk.ref(storage, mainPath), blob, contentType ? { contentType: contentType } : undefined));
    var pages = (parsed && parsed.pages) || [];
    pages.forEach(function (page, i) {
      if (!(page instanceof Blob)) return;
      var path = base + "/p" + pad2(i + 1) + ".jpg";
      jobs.push(sdk.uploadBytes(sdk.ref(storage, path), page, { contentType: page.type || "image/jpeg" }));
    });
    return Promise.all(jobs).then(function () {
      return {
        storagePath: mainPath,
        contentType: contentType,
        size: blob ? blob.size : (file && file.size) || 0,
        pageCount: pages.length
      };
    });
  }

  function rememberLocal(site, row, parsed, file) {
    var id = "local-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
    var stored = {
      id: id,
      site: site,
      username: user() ? user().uid : "",
      name: row.name || (file && file.name) || "עזר",
      role: row.role || "עזרים",
      kind: row.kind || "עזר",
      type: (parsed && parsed.type) || row.type || "file",
      perek: row.perek,
      mish: row.mish,
      sugya: row.sugya || "",
      url: row.url || "",
      youtubeId: row.youtubeId || "",
      pages: (parsed && parsed.pages) || [],
      fileBlob: (parsed && parsed.fileBlob) || file || null,
      browserOnly: true,
      createdAt: Date.now()
    };
    if (stored.type === "pdf") stored.type = "file";
    return saveLocalRow(stored).then(function () { return hydrateStored(stored); });
  }

  // Firestore counts UTF-16 code units (max 700000); keep a margin.
  function htmlFitsDoc(html) {
    return byteLen(html) <= HTML_MAX && String(html).length <= 690000;
  }

  function addAid(site, row, file) {
    return Promise.resolve(addAidUncached(site, row, file)).then(function (saved) { clearAidCaches(); return saved; }, function (err) { clearAidCaches(); throw err; });
  }

  function addAidUncached(site, row, file) {
    row = row || {};
    if (!isOwner()) return Promise.resolve(null);
    if (!SITES[site]) return Promise.reject(new Error("site"));
    if (mode === "offline" || !db || !sdk) {
      if (file) return rememberLocal(site, row, null, file);
      return Promise.reject(new Error("offline"));
    }
    var htmlUpload = !!(file && (String(file.type || "").toLowerCase() === "text/html" || /\.html?$/i.test(file.name || "")) && !/\.zip$/i.test(file.name || ""));
    var asLomda = row.type === "lomda" || row.kind === "לומדה";
    var lomda = asLomda || (file && /\.(html?|zip)$/i.test(file.name || ""));
    var parsedJob = file ? fileToPages(file, lomda ? { lomda: true } : null) : Promise.resolve(null);
    return parsedJob.then(function (parsed) {
      var type = row.type;
      if (parsed && parsed.type === "pages") type = "pages";
      else if (parsed && parsed.type === "video") type = "video";
      else if (parsed && parsed.type === "lomda-zip") type = "lomda-zip";
      else if (parsed && parsed.type === "lomda") type = (row.type === "html" || (htmlUpload && !asLomda)) ? "html" : "lomda";
      else if (parsed && (parsed.type === "file" || parsed.type === "pdf")) type = "file";
      if (!TYPES[type]) type = "file";

      var html = row.html ? String(row.html) : "";
      var text = row.text ? String(row.text) : "";
      if (type === "quote" && String(text).length > QUOTE_MAX) return Promise.reject(new Error("size"));

      var htmlFile = file && (String(file.type || "").indexOf("html") !== -1 || /\.html?$/i.test(file.name || ""));
      if (htmlFile && file.size <= HTML_MAX && type !== "lomda-zip") {
        var read = file.text ? file.text() : Promise.reject(new Error("text"));
        return read.then(function (body) {
          if (!htmlFitsDoc(body)) return storeFile(site, row, parsed, file, htmlUpload && !asLomda ? "html" : type);
          return writeDoc(site, row, { type: "html", html: String(body) });
        });
      }
      if (file) return storeFile(site, row, parsed, file, type);
      if (type === "html" && html && byteLen(html) <= HTML_MAX) return writeDoc(site, row, { type: "html", html: html });
      if (cloudableWithoutFile(row, type, html, text)) return writeDoc(site, row, { type: type, text: text, html: html });
      return Promise.reject(new Error("type"));
    });

    function storeFile(siteName, meta, parsed, blob, type) {
      if (blob && blob.size > FILE_MAX) return Promise.reject(new Error("size"));
      if (!storageOn() || !storage) {
        toast(FILE_TOAST);
        return rememberLocal(siteName, Object.assign({}, meta, { type: type }), parsed, blob);
      }
      var ref = sdk.doc(sdk.collection(db, "users", fbUser.uid, "aids"));
      return uploadParsed(fbUser.uid, ref.id, parsed, blob).then(function (uploaded) {
        var payload = buildPayload(siteName, meta, {
          type: type,
          storagePath: uploaded.storagePath,
          contentType: uploaded.contentType,
          size: uploaded.size,
          pageCount: uploaded.pageCount
        });
        return sdk.setDoc(ref, payload).then(function () {
          var saved = mapCloud(ref.id, Object.assign({}, payload, { pageCount: uploaded.pageCount, storagePath: uploaded.storagePath }), fbUser.uid);
          return attachStorageUrls(saved);
        });
      });
    }
  }

  function writeDoc(site, row, extra) {
    if (extra.text && String(extra.text).length > QUOTE_MAX) return Promise.reject(new Error("size"));
    if (extra.html && byteLen(extra.html) > HTML_MAX) return Promise.reject(new Error("size"));
    var payload = buildPayload(site, row, extra);
    var ref = sdk.doc(sdk.collection(db, "users", fbUser.uid, "aids"));
    return sdk.setDoc(ref, payload).then(function () {
      return mapCloud(ref.id, Object.assign({}, payload), fbUser.uid);
    });
  }

  function deleteLegacyId(id) {
    if (!id) return Promise.resolve();
    eachKey(function (key) {
      if (!/^(?:tefillin-yt|tefillin-quotes|kiddushin-yt|kiddushin-quotes):/.test(key) && !/^berakhot-yt-/.test(key)) return;
      var list = parseAidList(readJson(key, []));
      var next = list.filter(function (row) { return !row || row.id !== id; });
      if (next.length === list.length) return;
      try { localStorage.setItem(key, JSON.stringify(next)); } catch (e) {}
    });
    var names = global.indexedDB && indexedDB.databases
      ? indexedDB.databases().then(function (all) {
        var have = {};
        (all || []).forEach(function (d) { if (d && d.name) have[d.name] = 1; });
        return LEGACY_DBS.filter(function (name) { return have[name]; });
      }).catch(function () { return []; })
      : Promise.resolve([]);
    return names.then(function (list) {
      return Promise.all(list.map(function (name) {
        return new Promise(function (resolve) {
          var req = indexedDB.open(name);
          req.onerror = function () { resolve(); };
          req.onsuccess = function () {
            var base = req.result;
            if (!base.objectStoreNames.contains("files")) { base.close(); resolve(); return; }
            try {
              var tx = base.transaction("files", "readwrite");
              tx.objectStore("files").delete(id);
              tx.oncomplete = function () { base.close(); resolve(); };
              tx.onerror = function () { base.close(); resolve(); };
            } catch (e) { base.close(); resolve(); }
          };
        });
      }));
    });
  }

  function deleteAid(id, creatorUid) {
    if (id && typeof id === "object") {
      creatorUid = id.creatorUid || creatorUid;
      id = id.id;
    }
    if (!id) return Promise.resolve();
    if (!isOwner()) return Promise.resolve();
    var ownerUid = creatorUid || aidPaths[id] || "";
    var cloud = Promise.resolve();
    if (ownerUid && db && sdk && mode !== "offline") {
      var ref = sdk.doc(db, "users", ownerUid, "aids", id);
      cloud = sdk.getDoc(ref).then(function (snap) {
        var data = snap && snap.exists() ? snap.data() : null;
        return sdk.deleteDoc(ref).catch(function () {}).then(function () {
          if (!storageOn() || !storage || !data || !data.storagePath) return;
          var paths = [data.storagePath];
          var base = String(data.storagePath).replace(/\/[^/]+$/, "");
          var n;
          for (n = 1; n <= (Number(data.pageCount) || 0); n++) paths.push(base + "/p" + pad2(n) + ".jpg");
          return Promise.all(paths.map(function (path) {
            return sdk.deleteObject(sdk.ref(storage, path)).catch(function () {});
          }));
        });
      }).catch(function () {});
    }
    return cloud.then(function () {
      delete aidPaths[id];
      return deleteLocalRow(id);
    }).then(function () { return deleteLegacyId(id); }).then(function () {
      emit("yh-aids-changed");
    });
  }

  function existingLegacyIds() {
    if (!db || !sdk || !fbUser) return Promise.resolve({});
    var sites = ["tefillin", "kiddushin", "berakhot"];
    return Promise.all(sites.map(function (site) {
      var q = sdk.query(sdk.collectionGroup(db, "aids"), sdk.where("site", "==", site));
      return sdk.getDocs(q).then(function (snap) {
        var set = {};
        snap.forEach(function (docSnap) {
          var legacy = docSnap.data() && docSnap.data().legacyId;
          if (legacy) set[String(legacy)] = 1;
        });
        return set;
      }).catch(function () { return {}; });
    })).then(function (sets) {
      var all = {};
      sets.forEach(function (set) {
        Object.keys(set).forEach(function (key) { all[key] = 1; });
      });
      return all;
    });
  }

  function collectLegacy() {
    return legacyIdbRows().then(function (idb) {
      var items = legacyLocalRows().concat(idb);
      var accounts = {};
      function addAccount(name) {
        name = keepUser(name);
        if (!name) return;
        if (!accounts[name]) accounts[name] = { username: name, count: 0, files: 0 };
      }
      ["tefillin-users", "berakhot-users"].forEach(function (key) {
        var list = readJson(key, []);
        if (!Array.isArray(list)) return;
        list.forEach(function (u) { addAccount(u && u.username); });
      });
      ["tefillin-admin-auth", "berakhot-admin-auth"].forEach(function (key) {
        var saved = readJson(key, null);
        if (saved && saved.username) addAccount(saved.username);
      });
      items.forEach(function (item) {
        addAccount(item.username || (item.row && item.row.username));
        var name = keepUser(item.username || (item.row && item.row.username));
        if (!name || !accounts[name]) return;
        accounts[name].count += 1;
        if (isFileRow(item.row) && !(item.row && item.row.html && String(item.row.html).length <= HTML_MAX && !item.row.fileBlob)) {
          if (item.row && item.row.fileBlob) accounts[name].files += 1;
          else if (isFileRow(item.row) && item.row.type !== "youtube" && item.row.type !== "link" && item.row.type !== "quote") accounts[name].files += 1;
        }
      });
      var names = Object.keys(accounts).filter(function (name) { return accounts[name].count > 0; });
      return { accounts: names.map(function (name) { return accounts[name]; }), items: items };
    });
  }

  function smallHtmlFromBlob(blob) {
    if (!(blob instanceof Blob)) return Promise.resolve("");
    var typ = String(blob.type || "");
    var name = String(blob.name || "");
    if (typ.indexOf("html") === -1 && !/\.html?$/i.test(name)) return Promise.resolve("");
    if (blob.size > HTML_MAX) return Promise.resolve("");
    var read = blob.text ? blob.text() : new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || "")); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsText(blob);
    });
    return read.then(function (text) {
      return String(text || "").length <= HTML_MAX ? String(text || "") : "";
    }).catch(function () { return ""; });
  }

  function migrateItems(items, usernames) {
    var chosen = {};
    usernames.forEach(function (name) { chosen[name] = 1; });
    return existingLegacyIds().then(function (have) {
      var job = Promise.resolve();
      var wrote = 0;
      var deferred = 0;
      items.forEach(function (item) {
        var name = keepUser(item.username || (item.row && item.row.username));
        if (!name || !chosen[name] || !item.row) return;
        var legacyId = item.row.id ? String(item.row.id) : "";
        if (legacyId && have[legacyId]) return;
        job = job.then(function () {
          if (legacyId && have[legacyId]) return;
          var row = Object.assign({}, item.row, { legacyId: legacyId || undefined });
          var blob = row.fileBlob instanceof Blob ? row.fileBlob : null;
          return smallHtmlFromBlob(blob).then(function (html) {
            if (html) {
              row.html = html;
              row.type = "html";
              blob = null;
            }
            if (blob && !storageOn()) { deferred += 1; return; }
            if (!blob && !cloudableWithoutFile(row, row.type, row.html, row.text) && row.type !== "html") {
              if (row.type === "lomda" && row.url) {
                /* url lomda is cloudable */
              } else if (isFileRow(row)) {
                deferred += 1;
                return;
              }
            }
            var upload = blob && storageOn() ? asFile(blob, row.name) : null;
            return addAid(item.site, row, upload).then(function (saved) {
              if (saved && saved.id) {
                wrote += 1;
                if (legacyId) have[legacyId] = 1;
              } else if (saved && saved.browserOnly) deferred += 1;
            });
          }).catch(function () { deferred += 1; });
        });
      });
      return job.then(function () { return { wrote: wrote, deferred: deferred }; });
    });
  }

  function chosenNames(box) {
    var names = [];
    box.querySelectorAll("input[type=checkbox][data-user]").forEach(function (input) {
      if (input.checked) names.push(input.getAttribute("data-user"));
    });
    return names;
  }

  function closeDialog(node) {
    if (node && node.parentNode) node.parentNode.removeChild(node);
    migrationBusy = false;
  }

  function showMigrationDialog(found) {
    if (!global.document || document.getElementById("yhMigrate")) return;
    migrationBusy = true;
    var wrap = document.createElement("div");
    wrap.id = "yhMigrate";
    wrap.style.cssText = "position:fixed;inset:0;z-index:230;background:rgba(18,12,6,.62);display:flex;align-items:center;justify-content:center;padding:18px;";
    var card = document.createElement("div");
    card.dir = "rtl";
    card.style.cssText = "width:min(440px,100%);background:#fffaf0;color:#1c140c;border:1px solid #e6c86a;border-radius:18px;padding:18px 18px 14px;box-shadow:0 24px 80px rgba(0,0,0,.38);font-family:Assistant,Frank Ruhl Libre,serif;";
    var title = document.createElement("h2");
    title.textContent = "העבר את העזרים שלי לחשבון";
    title.style.cssText = "margin:0 0 8px;font-family:Frank Ruhl Libre,serif;font-size:1.35rem;";
    var sub = document.createElement("p");
    sub.textContent = "נמצאו עזרים שנשמרו בדפדפן הזה. סמנו את שמות המשתמש ששייכים לכם. שום דבר לא נמחק מהדפדפן.";
    sub.style.cssText = "margin:0 0 12px;font-weight:600;";
    card.appendChild(title);
    card.appendChild(sub);
    var files = 0;
    found.accounts.forEach(function (acc) { files += acc.files || 0; });
    if (!storageOn() && files) {
      var note = document.createElement("p");
      note.textContent = "העלאת קבצים תופעל בקרוב. קבצים יישארו רק בדפדפן הזה, וקישורים, סרטונים וציטוטים יועברו לחשבון.";
      note.style.cssText = "margin:0 0 12px;font-weight:700;color:#8a6b14;";
      card.appendChild(note);
    }
    var box = document.createElement("div");
    found.accounts.forEach(function (acc) {
      var line = document.createElement("label");
      line.style.cssText = "display:flex;gap:8px;align-items:center;margin:0 0 8px;font-weight:700;";
      var input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("data-user", acc.username);
      if (found.accounts.length === 1) input.checked = true;
      var text = document.createElement("span");
      text.textContent = acc.username + " · " + acc.count + " עזרים";
      line.appendChild(input);
      line.appendChild(text);
      box.appendChild(line);
    });
    card.appendChild(box);
    var err = document.createElement("p");
    err.style.cssText = "min-height:1.2em;margin:0 0 8px;color:#8a1c1c;font-weight:700;";
    card.appendChild(err);
    var actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;";
    var later = document.createElement("button");
    later.type = "button";
    later.textContent = "לא עכשיו";
    later.style.cssText = "font:inherit;font-weight:700;border:1px solid #c9a227;background:#fff;border-radius:999px;padding:8px 14px;cursor:pointer;";
    var go = document.createElement("button");
    go.type = "button";
    go.textContent = "העבר";
    go.style.cssText = "font:inherit;font-weight:800;border:0;background:#1e3a5f;color:#fff;border-radius:999px;padding:8px 16px;cursor:pointer;";
    later.onclick = function () {
      try { sessionStorage.setItem("yh-migrate-skip:" + fbUser.uid, "1"); } catch (e) {}
      closeDialog(wrap);
    };
    go.onclick = function () {
      var names = chosenNames(box);
      if (!names.length) { err.textContent = "סמנו לפחות שם משתמש אחד"; return; }
      go.disabled = true;
      err.textContent = "";
      migrateItems(found.items, names).then(function (result) {
        try { localStorage.setItem("yh-migrate-users:" + fbUser.uid, JSON.stringify(names)); } catch (e) {}
        return markMigrated().then(function () {
          closeDialog(wrap);
          if (result.deferred && !storageOn()) toast("הקישורים הועברו. קבצים נשארו רק בדפדפן הזה");
          else toast("העזרים הועברו לחשבון");
          emit("yh-aids-changed");
        });
      }).catch(function () {
        go.disabled = false;
        err.textContent = "ההעברה לא הושלמה";
      });
    };
    actions.appendChild(later);
    actions.appendChild(go);
    card.appendChild(actions);
    wrap.appendChild(card);
    document.body.appendChild(wrap);
  }

  function offerMigration() {
    if (!isOwner() || !fbUser || migrationBusy || migrationOffered || mode === "offline" || !db || !sdk) return Promise.resolve();
    var uid = fbUser.uid;
    var skip = false;
    try { skip = sessionStorage.getItem("yh-migrate-skip:" + uid) === "1"; } catch (e) {}
    if (skip) return Promise.resolve();
    var browserDone = false;
    try { browserDone = localStorage.getItem("yh-legacy-migrated") === "1"; } catch (e) {}
    if (browserDone) return Promise.resolve();
    migrationOffered = true;
    return sdk.getDoc(sdk.doc(db, "users", uid)).then(function (snap) {
      var data = snap && snap.exists() ? snap.data() : {};
      if (data && data.migratedAt) {
        try { localStorage.setItem("yh-migrated:" + uid, "1"); } catch (e) {}
        return;
      }
      var flagged = false;
      try { flagged = localStorage.getItem("yh-migrated:" + uid) === "1"; } catch (e) {}
      if (flagged) return;
      var claimed = "";
      try { claimed = localStorage.getItem("yh-migrate-owner") || ""; } catch (e) {}
      if (claimed && claimed !== uid) return;
      return collectLegacy().then(function (found) {
        if (!found.accounts.length) return;
        try { localStorage.setItem("yh-migrate-owner", uid); } catch (e) {}
        showMigrationDialog(found);
      });
    }).catch(function () {});
  }

  function signIn() {
    if (mode === "offline" || !auth || !sdk) return Promise.reject(new Error("offline"));
    var provider = new sdk.GoogleAuthProvider();
    try { provider.setCustomParameters({ prompt: "select_account" }); } catch (e) {}
    return sdk.signInWithPopup(auth, provider).catch(function (err) {
      var code = err && err.code;
      if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
        return sdk.signInWithRedirect(auth, provider);
      }
      return Promise.reject(err);
    });
  }

  function signOut() {
    fbUser = null;
    clearAidCaches();
    adminCache = false;
    if (!auth || !sdk) return Promise.resolve();
    return sdk.signOut(auth).catch(function () {});
  }

  function boot() {
    var cfg = global.YH_FIREBASE_CONFIG;
    if (!cfg || !cfg.apiKey || !cfg.projectId) { goOffline(); return; }
    Promise.all([loadModule("app"), loadModule("auth"), loadModule("firestore"), loadModule("storage")]).then(function (mods) {
      var appMod = mods[0];
      var authMod = mods[1];
      var fsMod = mods[2];
      var stMod = mods[3];
      sdk = {
        initializeApp: appMod.initializeApp,
        getAuth: authMod.getAuth,
        signInWithPopup: authMod.signInWithPopup,
        signInWithRedirect: authMod.signInWithRedirect,
        getRedirectResult: authMod.getRedirectResult,
        onAuthStateChanged: authMod.onAuthStateChanged,
        signOut: authMod.signOut,
        connectAuthEmulator: authMod.connectAuthEmulator,
        GoogleAuthProvider: authMod.GoogleAuthProvider,
        initializeFirestore: fsMod.initializeFirestore,
        getFirestore: fsMod.getFirestore,
        persistentLocalCache: fsMod.persistentLocalCache,
        persistentMultipleTabManager: fsMod.persistentMultipleTabManager,
        memoryLocalCache: fsMod.memoryLocalCache,
        connectFirestoreEmulator: fsMod.connectFirestoreEmulator,
        collection: fsMod.collection,
        collectionGroup: fsMod.collectionGroup,
        doc: fsMod.doc,
        getDoc: fsMod.getDoc,
        getDocs: fsMod.getDocs,
        setDoc: fsMod.setDoc,
        deleteDoc: fsMod.deleteDoc,
        query: fsMod.query,
        where: fsMod.where,
        serverTimestamp: fsMod.serverTimestamp,
        getStorage: stMod.getStorage,
        ref: stMod.ref,
        uploadBytes: stMod.uploadBytes,
        getDownloadURL: stMod.getDownloadURL,
        deleteObject: stMod.deleteObject,
        connectStorageEmulator: stMod.connectStorageEmulator
      };
      try { if (fsMod.setLogLevel) fsMod.setLogLevel("silent"); } catch (e) {}
      app = sdk.initializeApp(cfg);
      try {
        db = sdk.initializeFirestore(app, {
          localCache: sdk.persistentLocalCache({ tabManager: sdk.persistentMultipleTabManager() })
        });
      } catch (e1) {
        try { db = sdk.initializeFirestore(app, { localCache: sdk.persistentLocalCache() }); }
        catch (e2) {
          try { db = sdk.initializeFirestore(app, { localCache: sdk.memoryLocalCache() }); }
          catch (e3) { db = sdk.getFirestore(app); }
        }
      }
      auth = sdk.getAuth(app);
      try { storage = sdk.getStorage(app); } catch (e) { storage = null; }
      if (emuOn()) {
        try { sdk.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true }); } catch (e) {}
        try { sdk.connectFirestoreEmulator(db, "127.0.0.1", 8080); } catch (e) {}
        try { if (storage) sdk.connectStorageEmulator(storage, "127.0.0.1", 9199); } catch (e) {}
      }
      sdk.onAuthStateChanged(auth, function (next) {
        if ((next && next.uid) !== (fbUser && fbUser.uid)) clearAidCaches();
        fbUser = next || null;
        if (!next || next.uid !== migrationUid) {
          migrationOffered = false;
          migrationUid = next ? next.uid : "";
        }
        refreshAdmin().then(function () {
          mode = "ready";
          finishReady();
          emit("yh-auth");
          if (fbUser && isOwner()) ensureProfile().then(offerMigration);
        });
      });
      sdk.getRedirectResult(auth).catch(function () {});
      setTimeout(function () { if (mode !== "offline") finishReady(); }, 12000);
    }).catch(function () { goOffline(); });
  }

  boot();

  global.YHAccounts = {
    ready: function () { return readyPromise; },
    signIn: signIn,
    signOut: signOut,
    user: user,
    isAdmin: isAdmin,
    isOwner: isOwner,
    offline: function () { return mode === "offline"; },
    listAids: listAids,
    addAid: addAid,
    deleteAid: deleteAid,
    fileToPages: fileToPages
  };
})(window);
