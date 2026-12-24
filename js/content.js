/* 题库内容加载：CDN 回退、流式进度、持久缓存
   模块只负责“取内容”，不依赖页面 DOM；浏览器全局暴露为 ZBContent。 */
(function () {
  'use strict';

  var VERSION = '';
  var CONTENT_REPO = 'miaoxintechnology/miaoxintechnology-szmtk-content';
  var CONTENT_REF = 'latest';
  var CONTENT_BASES = [
    'https://fastly.jsdelivr.net/gh/' + CONTENT_REPO + '@' + CONTENT_REF + '/',
    'https://quantil.jsdelivr.net/gh/' + CONTENT_REPO + '@' + CONTENT_REF + '/',
    'https://gcore.jsdelivr.net/gh/' + CONTENT_REPO + '@' + CONTENT_REF + '/',
    'https://testingcf.jsdelivr.net/gh/' + CONTENT_REPO + '@' + CONTENT_REF + '/',
    'https://cdn.jsdmirror.com/gh/' + CONTENT_REPO + '@' + CONTENT_REF + '/'
  ];
  var CONTENT_BASE = CONTENT_BASES[0];
  var EXPECTED_BYTES = { searchMeta: 472341, searchIndex: 2880779, searchDesc: 2975111, searchSol: 6666030, searchSolRich: 8105331 };
  var REQUEST_TIMEOUT = 240000;
  var CACHE_NAME = 'zhibank-content-v1';
  var CACHE_META_KEY = 'zhibank_content_cache_meta';
  var BUST_KEY = 'zhibank_content_bust';

  function configure(opts) {
    if (opts && opts.version) VERSION = String(opts.version);
  }
  function storageGet(store, key) { try { return window[store].getItem(key); } catch (e) { return null; } }
  function storageSet(store, key, value) { try { window[store].setItem(key, value); return true; } catch (e) { return false; } }
  function storageRemove(store, key) { try { window[store].removeItem(key); } catch (e) {} }
  function withContentVersion(url) {
    var u = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'v=' + encodeURIComponent(VERSION);
    var bust = storageGet('sessionStorage', BUST_KEY);
    if (bust) u += '&_cb=' + encodeURIComponent(bust);
    return u;
  }
  function contentSourceOrder() {
    var list = [CONTENT_BASE];
    CONTENT_BASES.forEach(function (base) { if (base !== CONTENT_BASE) list.push(base); });
    return list;
  }
  function lowPowerDevice() {
    try {
      var nav = navigator || {};
      if (nav.connection && nav.connection.saveData) return true;
      if (nav.deviceMemory && nav.deviceMemory <= 2) return true;
      if (nav.hardwareConcurrency && nav.hardwareConcurrency <= 2) return true;
    } catch (e) {}
    return false;
  }
  function dataPath(rel) {
    var s = String(rel == null ? '' : rel);
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(s) || s.charAt(0) === '/') return s;
    s = s.replace(/^(?:\.\/)+/, '');
    return /^data\//.test(s) ? s : 'data/' + s;
  }
  function assetUrl(src, base) {
    var s = String(src == null ? '' : src);
    if (!s || /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(s) || s.charAt(0) === '/' || s.indexOf('data:') === 0 || s.indexOf('blob:') === 0) return s;
    return (base || CONTENT_BASE) + s.replace(/^(?:\.\/)+/, '');
  }
  function fallbackUrls(src) {
    var s = String(src == null ? '' : src);
    if (!s || /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(s) || s.charAt(0) === '/' || s.indexOf('data:') === 0 || s.indexOf('blob:') === 0) return [];
    var active = CONTENT_BASES.indexOf(CONTENT_BASE);
    var rel = s.replace(/^(?:\.\/)+/, ''), list = [];
    CONTENT_BASES.forEach(function (base, i) { if (i !== active) list.push(base + rel); });
    return list;
  }

  /* ============ 流式读取 + 字节进度 ============ */
  function readJSONResponse(response, onData) {
    if (!response.body || typeof response.body.getReader !== 'function' || typeof TextDecoder === 'undefined') {
      return response.json();
    }
    var reader = response.body.getReader(), decoder = new TextDecoder('utf-8'), chunks = [];
    var loaded = 0, compressedTotal = Number(response.headers.get('content-length')) || 0;
    function pump() {
      return reader.read().then(function (step) {
        if (step.done) {
          chunks.push(decoder.decode());
          return JSON.parse(chunks.join(''));
        }
        loaded += step.value.byteLength;
        if (typeof onData === 'function') { try { onData(loaded, compressedTotal); } catch (e) {} }
        chunks.push(decoder.decode(step.value, { stream: true }));
        return pump();
      });
    }
    return pump();
  }
  function requestJSON(url, timeoutMs, onData, onMeta) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var done = false, timer = null;
    var options = { cache: 'no-cache' };
    if (controller) options.signal = controller.signal;
    var promise = fetch(url, options).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (typeof onMeta === 'function') { try { onMeta({ version: r.headers.get('x-jsd-version') || '' }); } catch (e) {} }
      return readJSONResponse(r, onData);
    }).then(function (data) {
      done = true; clearTimeout(timer);
      return data;
    }, function (err) {
      done = true; clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('请求超时');
      throw err;
    });
    timer = setTimeout(function () {
      if (!done && controller) { try { controller.abort(); } catch (e) {} }
    }, timeoutMs);
    return {
      promise: promise,
      cancel: function () {
        if (done) return;
        done = true; clearTimeout(timer);
        if (controller) { try { controller.abort(); } catch (e) {} }
      }
    };
  }
  function createLoadTracker(expectedBytes, fallbackMs) {
    return {
      expectedBytes: Number(expectedBytes) || 0,
      compressedTotal: 0, loaded: 0, samples: [],
      startedAt: Date.now(), updatedAt: 0,
      fallbackMs: Number(fallbackMs) || 4500, fromCache: false
    };
  }
  function updateLoadTracker(tracker, loaded) {
    var now = Date.now();
    if (loaded > tracker.loaded) {
      tracker.loaded = loaded; tracker.updatedAt = now;
      tracker.samples.push({ t: now, bytes: loaded });
      if (tracker.samples.length > 240) tracker.samples.splice(0, 120);
    } else if (loaded < tracker.loaded) {
      tracker.loaded = loaded; tracker.updatedAt = now;
      tracker.samples = [{ t: now, bytes: loaded }];
    }
  }
  function trackerSpeed(tracker) {
    var s = tracker && tracker.samples;
    if (!s || s.length < 2) return 0;
    var last = s[s.length - 1], cutoff = last.t - 2000, base = s[0];
    for (var i = s.length - 2; i >= 0; i--) if (s[i].t <= cutoff) { base = s[i]; break; }
    var dt = (last.t - base.t) / 1000;
    if (dt < 0.15) return 0;
    return Math.max(0, (last.bytes - base.bytes) / dt);
  }
  function estimateLoadingRemaining(tracker) {
    if (!tracker || tracker.loaded <= 0) return null;
    var total = Number(tracker.expectedBytes) || 0;
    if (!total && tracker.compressedTotal) total = Math.round(tracker.compressedTotal * 4.5);
    if (total > 0 && tracker.loaded > total * 1.02 && tracker.compressedTotal) total = Math.round(tracker.compressedTotal * 4.5);
    if (!total) return null;
    var remaining = Math.max(0, total - tracker.loaded);
    if (remaining <= 0) return 1;
    var speed = trackerSpeed(tracker);
    if (!(speed > 0)) return null;
    return Math.min(99, Math.max(1, Math.ceil(remaining / speed)));
  }

  /* ============ 浏览器持久缓存（Cache Storage） ============ */
  function canCache() { return typeof caches !== 'undefined' && caches && typeof caches.open === 'function'; }
  function cacheKey(rel) { return location.origin + '/__zibank_content_cache__/' + encodeURIComponent(rel); }
  function cacheGet(rel) {
    if (!canCache()) return Promise.resolve(null);
    return caches.open(CACHE_NAME).then(function (cache) { return cache.match(cacheKey(rel)); })
      .then(function (r) { return r ? r.json() : null; }).catch(function () { return null; });
  }
  function cachePut(rel, data) {
    if (!canCache()) return Promise.resolve();
    var text;
    try { text = JSON.stringify(data); } catch (e) { return Promise.resolve(); }
    return caches.open(CACHE_NAME).then(function (cache) {
      return cache.put(cacheKey(rel), new Response(text, { headers: { 'Content-Type': 'application/json; charset=utf-8' } }));
    }).catch(function () {});
  }
  function hasCached(rel) {
    if (!canCache()) return Promise.resolve(false);
    return caches.open(CACHE_NAME).then(function (cache) { return cache.match(cacheKey(rel)); })
      .then(function (r) { return !!r; }).catch(function () { return false; });
  }
  function metaGet() { try { return JSON.parse(storageGet('localStorage', CACHE_META_KEY) || 'null'); } catch (e) { return null; } }
  function metaSet(meta) { storageSet('localStorage', CACHE_META_KEY, JSON.stringify(meta)); }
  function fingerprint(value) {
    var s = JSON.stringify(value), h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return { hash: (h >>> 0).toString(16) + ':' + s.length, size: s.length };
  }
  function deleteOwnCache() {
    storageRemove('localStorage', CACHE_META_KEY);
    if (!canCache() || typeof caches.delete !== 'function') return Promise.resolve();
    return caches.delete(CACHE_NAME).catch(function () {});
  }
  function clearAllCaches() {
    storageRemove('localStorage', CACHE_META_KEY);
    if (!canCache()) return Promise.resolve();
    if (typeof caches.keys !== 'function') return typeof caches.delete === 'function' ? caches.delete(CACHE_NAME).catch(function () {}) : Promise.resolve();
    return caches.keys().then(function (keys) { return Promise.all(keys.map(function (k) { return caches.delete(k); })); }).catch(function () {});
  }
  function commitManifest(raw, responseVersion) {
    var fp = fingerprint(raw), meta = metaGet();
    var v = responseVersion && !/^HEAD$/i.test(responseVersion) ? responseVersion : '';
    var changed = false;
    if (meta) {
      if (meta.hash !== fp.hash) changed = true;
      else if (meta.version && v && meta.version !== v) changed = true;
    }
    return (changed ? deleteOwnCache() : Promise.resolve()).then(function () {
      metaSet({ version: v || (meta && meta.version) || '', hash: fp.hash, size: fp.size, savedAt: Date.now() });
      return cachePut('data/library.json', raw).then(function () { return changed; });
    });
  }
  function clearContentCacheToken() { return String(Date.now()); }

  /* ============ 网络加载 + 稳定顺序的并行兜底 ============ */
  function loadFromNetwork(s, tracker, opts) {
    var bases = contentSourceOrder(), attemptTimeout = REQUEST_TIMEOUT, hedgeDelay = lowPowerDevice() ? 1500 : 450;
    return new Promise(function (resolve, reject) {
      var requests = [], nextIndex = 0, pending = 0, settled = false, hedgeTimer = null, lastErr = null;
      var attempts = [];
      function reportTracker() {
        if (!tracker) return;
        var best = null;
        for (var i = 0; i < attempts.length; i++) {
          var a = attempts[i];
          if (a.active && (!best || a.loaded > best.loaded)) best = a;
        }
        if (!best) return;
        if (best.total) tracker.compressedTotal = Math.max(tracker.compressedTotal || 0, best.total);
        updateLoadTracker(tracker, best.loaded);
      }
      function stopAll() {
        if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
        requests.forEach(function (req) { req.cancel(); });
      }
      function succeed(base, data, attempt) {
        if (settled) return;
        settled = true; stopAll();
        if (base !== CONTENT_BASE) {
          console.warn('[题库内容] 内容源已回退到 ' + base.replace(/^https:\/\//, '').replace(/\/gh\/.*/, ''));
          CONTENT_BASE = base;
        }
        if (!opts.disableCache) cachePut(s, data);
        if (typeof opts.onMeta === 'function') { try { opts.onMeta({ version: attempt.version || '' }); } catch (e) {} }
        resolve(data);
      }
      function fail(err) {
        lastErr = err; pending--;
        if (settled) return;
        if (nextIndex < bases.length) launchNext();
        else if (pending === 0) {
          settled = true; stopAll();
          reject(new Error('所有内容源均不可用：' + (lastErr && lastErr.message ? lastErr.message : '网络错误')));
        }
      }
      function launchNext() {
        if (settled || nextIndex >= bases.length) return;
        if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
        var base = bases[nextIndex++];
        pending++;
        var attempt = { active: true, loaded: 0, total: 0, version: '' };
        attempts.push(attempt);
        var req = requestJSON(withContentVersion(base + s), attemptTimeout, function (loaded, total) {
          if (settled) return;
          attempt.loaded = loaded; attempt.total = total;
          reportTracker();
        }, function (meta) { attempt.version = meta.version || ''; });
        requests.push(req);
        req.promise.then(function (data) { attempt.active = false; succeed(base, data, attempt); }, function (err) {
          attempt.active = false;
          if (!settled) reportTracker();
          fail(err);
        });
        if (nextIndex < bases.length) {
          hedgeTimer = setTimeout(function () { hedgeTimer = null; launchNext(); }, hedgeDelay);
        }
      }
      launchNext();
    });
  }
  function loadContentJSON(rel, tracker, opts) {
    opts = opts || {};
    var s = String(rel == null ? '' : rel);
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(s) || s.charAt(0) === '/') {
      return requestJSON(withContentVersion(s), REQUEST_TIMEOUT, function (loaded) {
        if (tracker) updateLoadTracker(tracker, loaded);
      }).promise;
    }
    s = s.replace(/^(?:\.\/)+/, '');
    if (opts.cacheOnly) {
      return cacheGet(s).then(function (cached) {
        if (cached === null || cached === undefined) throw new Error('没有可用的离线缓存');
        if (tracker) { tracker.loaded = tracker.expectedBytes || 1; tracker.fromCache = true; }
        return cached;
      });
    }
    if (opts.networkOnly) return loadFromNetwork(s, tracker, opts);
    return cacheGet(s).then(function (cached) {
      if (cached !== null && cached !== undefined) {
        if (tracker) { tracker.loaded = tracker.expectedBytes || 1; tracker.fromCache = true; }
        return cached;
      }
      return loadFromNetwork(s, tracker, opts);
    });
  }

  window.ZBContent = {
    configure: configure,
    loadJSON: loadContentJSON,
    dataPath: dataPath,
    assetUrl: assetUrl,
    fallbackUrls: fallbackUrls,
    createLoadTracker: createLoadTracker,
    estimateLoadingRemaining: estimateLoadingRemaining,
    expectedBytes: EXPECTED_BYTES,
    commitManifest: commitManifest,
    hasCached: hasCached,
    clearAllCaches: clearAllCaches,
    clearContentCacheToken: clearContentCacheToken,
    getVersion: function () { return VERSION; },
    baseList: function () { return CONTENT_BASES.slice(); }
  };
})();
