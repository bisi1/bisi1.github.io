/*
 * WCAG checker page.
 *
 * GitHub Pages is static, so the scan itself runs on Google's PageSpeed
 * Insights API, which loads the page in headless Chrome and runs Lighthouse's
 * axe-core accessibility audits. Results are mapped to WCAG success criteria
 * with js/axe-wcag-map.js (generated from axe-core's rule metadata).
 *
 * Configuration:
 *   PSI_API_KEY  A Google Cloud API key with the "PageSpeed Insights API"
 *                enabled. Restrict it to HTTP referrers on your domain; it is
 *                visible to visitors, which is expected for this API.
 *   SCAN_ENDPOINT  Optional. URL of your own scanner (e.g. the
 *                wcag_testing_tool running in a container). When set, the page
 *                POSTs { url, strategy } there and expects the same normalised
 *                shape that fromLighthouse() returns. Leave empty to use PSI.
 */
(function () {
  'use strict';

  var PSI_API_KEY = '';
  var SCAN_ENDPOINT = '';
  var PSI_URL = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
  var TIMEOUT_MS = 120000;

  var MAP = window.AXE_WCAG_MAP || {};
  var IMPACTS = ['critical', 'serious', 'moderate', 'minor'];
  var LEVEL_RANK = { A: 1, AA: 2, AAA: 3 };

  var $ = function (id) { return document.getElementById(id); };
  var form = $('wcag-form');
  var urlInput = $('wcag-url');
  var submit = $('wcag-submit');
  var statusEl = $('wcag-status');
  var errorEl = $('wcag-url-error');
  var resultsEl = $('wcag-results');
  var lastResult = null;
  var busy = false;

  /* ---------- helpers ---------- */

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'text') node.textContent = attrs[k];
        else if (k === 'className') node.className = attrs[k];
        else node.setAttribute(k, attrs[k]);
      });
    }
    (children || []).forEach(function (c) {
      if (c != null) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  // Lighthouse titles/descriptions use a little Markdown: `code` and [text](url).
  function richText(text) {
    var frag = document.createDocumentFragment();
    var re = /`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
    var last = 0, m;
    text = text || '';
    while ((m = re.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[1]) frag.appendChild(el('code', { text: m[1] }));
      else frag.appendChild(el('a', { href: m[3], target: '_blank', rel: 'noopener', text: m[2] }));
      last = re.lastIndex;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    return frag;
  }

  function normaliseUrl(raw) {
    var value = (raw || '').trim();
    if (!value) return { error: 'Enter the address of the page you want to check.' };
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
    var u;
    try { u = new URL(value); } catch (e) { return { error: 'That does not look like a web address. Try something like https://www.example.com/.' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'Only http and https addresses can be checked.' };
    if (u.username || u.password) return { error: 'Remove the user name or password from the address.' };
    if (!/\./.test(u.hostname) || /^(localhost|127\.|10\.|192\.168\.|0\.)/.test(u.hostname)) {
      return { error: 'Only public websites can be checked. Local or private addresses cannot be reached by the scanner.' };
    }
    return { url: u.href };
  }

  function setStatus(message, kind) {
    statusEl.className = 'wcag-status' + (kind ? ' is-' + kind : '');
    statusEl.textContent = '';
    if (!message) return;
    if (kind === 'loading') statusEl.appendChild(el('span', { className: 'wcag-spinner', 'aria-hidden': 'true' }));
    statusEl.appendChild(el('span', { text: message }));
  }

  function showFieldError(message) {
    errorEl.hidden = !message;
    errorEl.textContent = message || '';
    if (message) urlInput.setAttribute('aria-invalid', 'true');
    else urlInput.removeAttribute('aria-invalid');
  }

  /* ---------- scanning ---------- */

  function scan(url, strategy) {
    var controller = 'AbortController' in window ? new AbortController() : null;
    var timer = setTimeout(function () { if (controller) controller.abort(); }, TIMEOUT_MS);
    var request;
    if (SCAN_ENDPOINT) {
      request = fetch(SCAN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url, strategy: strategy }),
        signal: controller && controller.signal
      }).then(function (r) { return r.json().then(function (body) {
        if (!r.ok) throw new Error(body && body.error || 'The scanner returned an error (' + r.status + ').');
        return body;
      }); });
    } else {
      var params = new URLSearchParams({ url: url, category: 'ACCESSIBILITY', strategy: strategy, locale: 'en' });
      if (PSI_API_KEY) params.set('key', PSI_API_KEY);
      request = fetch(PSI_URL + '?' + params.toString(), { signal: controller && controller.signal })
        .then(function (r) { return r.json(); })
        .then(function (body) {
          if (body.error) throw new Error(explainPsiError(body.error));
          return fromLighthouse(body, url, strategy);
        });
    }
    return request.then(function (result) { clearTimeout(timer); return result; }, function (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('The scan took too long. The site may be slow or blocking automated browsers. Please try again.');
      if (err instanceof TypeError) throw new Error('Could not reach the scanning service. Check your connection and try again.');
      throw err;
    });
  }

  function explainPsiError(error) {
    var msg = String(error.message || '');
    if (error.code === 429 || /quota/i.test(msg)) {
      return PSI_API_KEY
        ? 'The checker is busy right now (daily limit reached). Please try again later.'
        : 'The checker is not configured yet: an API key is needed. Please contact us.';
    }
    if (/FAILED_DOCUMENT_REQUEST|ERRORED_DOCUMENT_REQUEST|DNS_FAILURE|NO_FCP/i.test(msg)) {
      return 'The page could not be loaded. Check the address is correct and publicly reachable.';
    }
    if (error.code === 400) return 'That address could not be checked. Make sure it is a public web page.';
    return 'The scan failed: ' + msg.replace(/^Lighthouse returned error:\s*/i, '');
  }

  // Convert a PageSpeed Insights / Lighthouse response into the page's own shape.
  function fromLighthouse(body, requestedUrl, strategy) {
    var lr = body.lighthouseResult;
    if (!lr || !lr.categories || !lr.categories.accessibility) throw new Error('The scanner returned no accessibility results.');
    if (lr.runtimeError && lr.runtimeError.code && lr.runtimeError.code !== 'NO_ERROR') {
      throw new Error(explainPsiError({ message: lr.runtimeError.code + ' ' + (lr.runtimeError.message || '') }));
    }
    var cat = lr.categories.accessibility;
    var audits = cat.auditRefs.map(function (ref) {
      var a = lr.audits[ref.id] || {};
      var mode = a.scoreDisplayMode;
      var status = mode === 'manual' ? 'manual'
        : mode === 'notApplicable' ? 'na'
        : (mode === 'binary' || mode === 'numeric') ? (a.score === 1 ? 'pass' : 'fail')
        : 'info';
      var items = (a.details && a.details.items) || [];
      return {
        id: ref.id,
        title: a.title || ref.id,
        description: a.description || '',
        status: status,
        nodes: items.map(function (it) {
          var n = it.node || it;
          return { snippet: n.snippet || '', selector: n.selector || '', label: n.nodeLabel || '', explanation: n.explanation || '' };
        })
      };
    });
    return {
      engine: 'Lighthouse ' + (lr.lighthouseVersion || '') + ' (axe-core) via PageSpeed Insights',
      requestedUrl: requestedUrl,
      finalUrl: lr.finalDisplayedUrl || lr.finalUrl || requestedUrl,
      fetchedAt: lr.fetchTime || new Date().toISOString(),
      strategy: strategy,
      score: typeof cat.score === 'number' ? Math.round(cat.score * 100) : null,
      audits: audits
    };
  }

  /* ---------- WCAG mapping and filtering ---------- */

  function meta(id) {
    var m = MAP[id];
    if (!m) return { sc: [], level: '', version: '', impact: 'unknown', bestPractice: true };
    return { sc: m[0] ? m[0].split(' ') : [], level: m[1], version: m[2], impact: m[3] || 'unknown', help: m[4], bestPractice: !m[1] };
  }

  function currentFilter() {
    return {
      standard: $('wcag-standard').value,
      level: $('wcag-level').value,
      bestPractice: $('wcag-bp').checked
    };
  }

  function inScope(m, f) {
    if (m.bestPractice) return f.bestPractice;
    return LEVEL_RANK[m.level] <= LEVEL_RANK[f.level] && parseFloat(m.version) <= parseFloat(f.standard);
  }

  /* ---------- rendering ---------- */

  function render(result) {
    var f = currentFilter();
    var failures = [], passes = [], manual = [];
    result.audits.forEach(function (a) {
      var m = meta(a.id);
      if (a.status === 'manual') { manual.push(a); return; }
      if (!inScope(m, f)) return;
      if (a.status === 'fail') failures.push({ audit: a, meta: m });
      else if (a.status === 'pass') passes.push({ audit: a, meta: m });
    });
    failures.sort(function (x, y) {
      return impactRank(x.meta.impact) - impactRank(y.meta.impact) || y.audit.nodes.length - x.audit.nodes.length;
    });

    $('wcag-target').textContent = '';
    $('wcag-target').appendChild(el('a', { href: result.finalUrl, target: '_blank', rel: 'noopener', text: result.finalUrl }));
    $('wcag-target').appendChild(document.createTextNode(' · ' + (result.strategy === 'mobile' ? 'Mobile' : 'Desktop') +
      ' · WCAG ' + f.standard + ' ' + f.level + ' · ' + new Date(result.fetchedAt).toLocaleString()));

    // Tiles
    var counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
    var occurrences = 0;
    failures.forEach(function (x) { if (counts[x.meta.impact] != null) counts[x.meta.impact]++; occurrences += x.audit.nodes.length; });
    var tiles = $('wcag-tiles');
    tiles.textContent = '';
    if (result.score != null) tiles.appendChild(tile(result.score, 'Lighthouse score', 'score score-' + scoreBand(result.score)));
    tiles.appendChild(tile(failures.length, failures.length === 1 ? 'Failed rule' : 'Failed rules', 'total'));
    tiles.appendChild(tile(occurrences, 'Affected elements', 'total'));
    IMPACTS.forEach(function (i) { tiles.appendChild(tile(counts[i], cap(i), 'impact impact-' + i)); });

    // Quality gate, matching the CLI default (fail on serious or worse)
    var gateFailed = counts.critical + counts.serious > 0;
    var gate = $('wcag-gate');
    gate.className = 'wcag-gate ' + (gateFailed ? 'is-failed' : 'is-passed');
    gate.textContent = gateFailed
      ? 'Quality gate: failed. ' + (counts.critical + counts.serious) + ' critical or serious ' + plural(counts.critical + counts.serious, 'issue') + ' found.'
      : failures.length
        ? 'Quality gate: passed. No critical or serious issues, but ' + failures.length + ' lower-severity ' + plural(failures.length, 'issue') + ' to fix.'
        : 'Quality gate: passed. No automated issues found at this level. Manual review is still needed.';

    // Failures
    var list = $('wcag-failures');
    list.textContent = '';
    $('wcag-fail-count').textContent = '(' + failures.length + ')';
    if (!failures.length) list.appendChild(el('p', { className: 'wcag-empty', text: 'No failed automated checks for the selected standard and level.' }));
    failures.forEach(function (x) { list.appendChild(issueCard(x.audit, x.meta)); });

    // Manual
    var ml = $('wcag-manual');
    ml.textContent = '';
    $('wcag-manual-count').textContent = '(' + manual.length + ')';
    manual.forEach(function (a) {
      ml.appendChild(el('li', null, [el('strong', null, [richText(a.title)]), el('span', null, [richText(stripLearnMore(a.description))])]));
    });

    // Passes
    var pl = $('wcag-passes');
    pl.textContent = '';
    $('wcag-pass-count').textContent = '(' + passes.length + ')';
    passes.forEach(function (x) {
      pl.appendChild(el('li', null, [el('strong', null, [richText(x.audit.title)]), el('span', { text: scLabel(x.meta) })]));
    });

    resultsEl.hidden = false;
  }

  function issueCard(a, m) {
    var details = el('details', { className: 'wcag-issue impact-' + m.impact });
    var summary = el('summary', null, [
      el('span', { className: 'wcag-badge impact-' + m.impact, text: cap(m.impact) }),
      el('span', { className: 'wcag-issue-title' }, [richText(a.title)]),
      el('span', { className: 'wcag-issue-meta', text: scLabel(m) + (a.nodes.length ? ' · ' + a.nodes.length + ' ' + plural(a.nodes.length, 'element') : ' · whole page') })
    ]);
    details.appendChild(summary);
    var body = el('div', { className: 'wcag-issue-body' });
    body.appendChild(el('p', null, [richText(a.description)]));
    if (m.sc.length) {
      var scs = el('p', { className: 'wcag-sc' }, ['WCAG success criteria: ']);
      m.sc.forEach(function (sc, i) {
        if (i) scs.appendChild(document.createTextNode(', '));
        scs.appendChild(el('a', { href: understandingUrl(sc), target: '_blank', rel: 'noopener', text: sc }));
      });
      body.appendChild(scs);
    }
    if (a.nodes.length) {
      var ol = el('ol', { className: 'wcag-nodes' });
      a.nodes.slice(0, 50).forEach(function (n) {
        var li = el('li');
        if (n.label) li.appendChild(el('p', { className: 'wcag-node-label', text: n.label }));
        if (n.snippet) li.appendChild(el('pre', null, [el('code', { text: n.snippet })]));
        if (n.selector) li.appendChild(el('p', { className: 'wcag-node-selector' }, ['Selector: ', el('code', { text: n.selector })]));
        if (n.explanation) li.appendChild(el('p', { className: 'wcag-node-fix', text: n.explanation }));
        ol.appendChild(li);
      });
      body.appendChild(ol);
      if (a.nodes.length > 50) body.appendChild(el('p', { text: 'Showing the first 50 of ' + a.nodes.length + ' elements. Download the JSON for the full list.' }));
    }
    details.appendChild(body);
    return details;
  }

  // W3C "Understanding WCAG 2.2" pages for the success criteria axe-core rules test.
  var SC_SLUGS = {
    '1.1.1': 'non-text-content', '1.2.1': 'audio-only-and-video-only-prerecorded', '1.2.2': 'captions-prerecorded',
    '1.3.1': 'info-and-relationships', '1.3.4': 'orientation', '1.3.5': 'identify-input-purpose',
    '1.4.1': 'use-of-color', '1.4.2': 'audio-control', '1.4.3': 'contrast-minimum', '1.4.4': 'resize-text',
    '1.4.6': 'contrast-enhanced', '1.4.12': 'text-spacing', '2.1.1': 'keyboard', '2.1.3': 'keyboard-no-exception',
    '2.2.1': 'timing-adjustable', '2.2.2': 'pause-stop-hide', '2.2.4': 'interruptions', '2.4.1': 'bypass-blocks',
    '2.4.2': 'page-titled', '2.4.4': 'link-purpose-in-context', '2.4.9': 'link-purpose-link-only',
    '2.5.3': 'label-in-name', '2.5.8': 'target-size-minimum', '3.1.1': 'language-of-page', '3.1.2': 'language-of-parts',
    '3.2.5': 'change-on-request', '3.3.2': 'labels-or-instructions', '4.1.1': 'parsing', '4.1.2': 'name-role-value'
  };
  function understandingUrl(sc) {
    var slug = SC_SLUGS[sc];
    return slug ? 'https://www.w3.org/WAI/WCAG22/Understanding/' + slug + '.html' : 'https://www.w3.org/WAI/WCAG22/quickref/';
  }

  function tile(value, label, kind) {
    return el('div', { className: 'wcag-tile ' + kind }, [el('strong', { text: String(value) }), el('span', { text: label })]);
  }
  function scLabel(m) { return m.bestPractice ? 'Best practice' : 'WCAG ' + m.sc.join(', ') + ' (' + m.level + ')'; }
  function impactRank(i) { var r = IMPACTS.indexOf(i); return r < 0 ? 9 : r; }
  function scoreBand(s) { return s >= 90 ? 'good' : s >= 50 ? 'average' : 'poor'; }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function plural(n, w) { return n === 1 ? w : w + 's'; }
  function stripLearnMore(t) { return (t || '').replace(/\s*\[Learn[^\]]*\]\([^)]*\)\.?/g, ''); }

  /* ---------- events ---------- */

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (busy) return;
    var parsed = normaliseUrl(urlInput.value);
    if (parsed.error) { showFieldError(parsed.error); urlInput.focus(); return; }
    showFieldError('');
    urlInput.value = parsed.url;
    var strategy = form.querySelector('input[name="strategy"]:checked').value;

    busy = true;
    submit.disabled = true;
    form.setAttribute('aria-busy', 'true');
    resultsEl.hidden = true;
    setStatus('Checking ' + parsed.url + '. This usually takes 20 to 60 seconds.', 'loading');
    try { history.replaceState(null, '', '?url=' + encodeURIComponent(parsed.url)); } catch (e) { /* ignore */ }

    scan(parsed.url, strategy).then(function (result) {
      lastResult = result;
      setStatus('');
      render(result);
      $('wcag-results-title').focus();
    }).catch(function (err) {
      setStatus(err.message || 'The scan failed. Please try again.', 'error');
    }).then(function () {
      busy = false;
      submit.disabled = false;
      form.removeAttribute('aria-busy');
    });
  });

  // Changing the standard, level or best-practice option re-filters without a new scan.
  ['wcag-standard', 'wcag-level', 'wcag-bp'].forEach(function (id) {
    $(id).addEventListener('change', function () { if (lastResult) render(lastResult); });
  });

  $('wcag-download').addEventListener('click', function () {
    if (!lastResult) return;
    var f = currentFilter();
    var data = Object.assign({ tool: 'Virtuous IT Solutions WCAG checker', filter: f }, lastResult, {
      audits: lastResult.audits.map(function (a) { return Object.assign({ wcag: meta(a.id) }, a); })
    });
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var link = el('a', { href: URL.createObjectURL(blob), download: 'wcag-report-' + new URL(lastResult.finalUrl).hostname + '.json' });
    document.body.appendChild(link);
    link.click();
    setTimeout(function () { URL.revokeObjectURL(link.href); link.remove(); }, 0);
  });

  $('wcag-print').addEventListener('click', function () {
    document.querySelectorAll('.wcag-issue').forEach(function (d) { d.open = true; });
    window.print();
  });

  // Prefill from a shared link (?url=...), without starting a scan automatically.
  var shared = new URLSearchParams(location.search).get('url');
  if (shared) urlInput.value = shared;

  if (!PSI_API_KEY && !SCAN_ENDPOINT) {
    setStatus('Note for the site owner: add a PageSpeed Insights API key in js/wcag-checker.js to enable scanning.', 'error');
  }

  // Exposed for testing.
  window.WCAGChecker = { fromLighthouse: fromLighthouse, normaliseUrl: normaliseUrl, meta: meta, inScope: inScope, render: function (r) { lastResult = r; render(r); } };
})();
