/*
 * Mindority Report — shared webview / browser client.
 *
 * This file is loaded verbatim by three hosts:
 *   1. the VS Code editor panel      (transport: vscode.postMessage)
 *   2. the VS Code sidebar view      (transport: vscode.postMessage)
 *   3. the local browser mic page    (transport: WebSocket)
 *
 * It is a real .js file on purpose: the previous version generated this code
 * from a TypeScript template literal, which silently mangled regex escapes and
 * left the panel with a script that could not even be parsed.
 */
(function () {
  'use strict';

  // ===========================================================================
  // Host / transport
  // ===========================================================================
  var CONFIG = window.MINDORITY_CONFIG || {};
  var isVsCode = typeof acquireVsCodeApi === 'function';
  var vscode = isVsCode ? acquireVsCodeApi() : null;

  var transport = isVsCode ? createVsCodeTransport() : createWebSocketTransport();

  function createVsCodeTransport() {
    window.addEventListener('message', function (event) {
      handleMessage(event.data);
    });
    return {
      kind: 'vscode',
      send: function (msg) {
        vscode.postMessage(msg);
      },
      ready: function () {
        return true;
      },
    };
  }

  function createWebSocketTransport() {
    var ws = null;
    var retry = 0;
    var closedByUs = false;

    function connect() {
      var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
      ws = new WebSocket(proto + location.host + '/?t=' + encodeURIComponent(CONFIG.token || ''));
      ws.onopen = function () {
        retry = 0;
        setLink(true);
        send({ type: 'hello' });
      };
      ws.onmessage = function (event) {
        var msg;
        try {
          msg = JSON.parse(event.data);
        } catch (e) {
          return;
        }
        handleMessage(msg);
      };
      ws.onclose = function () {
        setLink(false);
        if (closedByUs) return;
        retry++;
        var delay = Math.min(8000, 500 * Math.pow(1.7, retry));
        setTimeout(connect, delay);
      };
      ws.onerror = function () {
        setLink(false);
      };
    }

    function setLink(up) {
      if (!up) {
        state.connected = false;
        renderStatus();
        stopRecording('transport-down');
        flushAudio();
      }
      state.transportUp = up;
      renderStatus();
    }

    function send(msg) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
        return true;
      }
      return false;
    }

    connect();
    window.addEventListener('beforeunload', function () {
      closedByUs = true;
      if (ws) ws.close();
    });

    return { kind: 'browser', send: send, ready: function () { return !!ws && ws.readyState === WebSocket.OPEN; } };
  }

  function post(msg) {
    try {
      transport.send(msg);
    } catch (e) {
      /* transport gone */
    }
  }

  function logRemote(category, message, data) {
    post({ type: 'client-log', category: category, message: message, data: data });
  }

  window.addEventListener('error', function (event) {
    logRemote('client-error', event.message || 'Unhandled window error', {
      filename: event.filename || null,
      lineno: event.lineno || null,
      stack: event.error && event.error.stack ? String(event.error.stack).slice(0, 2000) : null,
    });
  });
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    logRemote('client-error', 'Unhandled promise rejection', {
      reason: reason && reason.message ? reason.message : String(reason),
    });
  });

  // ===========================================================================
  // State + DOM
  // ===========================================================================
  var state = {
    connected: false,
    transportUp: transport.kind === 'vscode',
    status: 'starting',
    statusDetail: '',
    speaking: false,
    recording: false,
    micBusy: false,
    muted: false,
    pauseMic: CONFIG.pauseMicWhileSpeaking !== false,
    pendingTranscript: '',
    currentBubble: null,
    activity: null,
    hasContent: false,
  };

  var $ = function (id) { return document.getElementById(id); };
  var feed = $('feed');
  var orb = $('orb');
  var wave = $('wave');
  var statusEl = $('status');
  var overlay = $('overlay');
  var overlayContent = $('overlayContent');
  var bannerEl = $('banner');
  var bannerText = $('bannerText');
  var bannerBtn = $('bannerBtn');
  var toastEl = $('toast');
  var micBtn = $('mic');
  var txt = $('txt');

  var ICONS = {
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    expand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  };

  // ===========================================================================
  // Small helpers
  // ===========================================================================
  function esc(text) {
    var d = document.createElement('div');
    d.textContent = text == null ? '' : String(text);
    return d.innerHTML;
  }

  function nearBottom() {
    return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
  }

  function scrollToEnd(force) {
    if (!force && !nearBottom()) return;
    requestAnimationFrame(function () {
      feed.scrollTop = feed.scrollHeight;
    });
  }

  function appendBlock(el) {
    clearEmptyState();
    var stick = nearBottom();
    // Keep the activity indicator as the last element in the feed.
    if (state.activity && state.activity.parentNode === feed) {
      feed.insertBefore(el, state.activity);
    } else {
      feed.appendChild(el);
    }
    state.hasContent = true;
    scrollToEnd(stick);
    return el;
  }

  function toast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () {
      toastEl.classList.remove('on');
    }, 1800);
  }

  function copyText(text, done) {
    var ok = function () { if (done) done(true); };
    var fail = function () {
      // Clipboard API is not always available inside webviews — fall back.
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        if (done) done(true);
      } catch (e) {
        if (done) done(false);
      }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok, fail);
    } else {
      fail();
    }
  }

  function iconButton(title, svg, onClick) {
    var b = document.createElement('button');
    b.className = 'icon-btn';
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = svg;
    b.addEventListener('click', function (event) {
      event.stopPropagation();
      onClick(b);
    });
    return b;
  }

  function copyButton(getText) {
    return iconButton('Copy', ICONS.copy, function (btn) {
      copyText(getText(), function (ok) {
        if (!ok) {
          toast('Could not copy');
          return;
        }
        var original = btn.innerHTML;
        btn.innerHTML = ICONS.check;
        toast('Copied');
        setTimeout(function () { btn.innerHTML = original; }, 1400);
      });
    });
  }

  // ===========================================================================
  // Markdown (small, safe subset)
  // ===========================================================================
  function renderInlineMarkdown(text) {
    return esc(text)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  function markdownToHtml(markdown) {
    var lines = String(markdown || '').replace(/\r/g, '').split('\n');
    var html = [];
    var paragraph = [];
    var listType = '';
    var codeLines = null;

    function flushParagraph() {
      if (!paragraph.length) return;
      html.push('<p>' + renderInlineMarkdown(paragraph.join(' ')) + '</p>');
      paragraph = [];
    }
    function closeList() {
      if (!listType) return;
      html.push('</' + listType + '>');
      listType = '';
    }

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var trimmed = raw.trim();

      if (trimmed.indexOf('```') === 0) {
        if (codeLines) {
          html.push('<pre class="md-pre"><code>' + esc(codeLines.join('\n')) + '</code></pre>');
          codeLines = null;
        } else {
          flushParagraph();
          closeList();
          codeLines = [];
        }
        continue;
      }
      if (codeLines) {
        codeLines.push(raw);
        continue;
      }

      if (!trimmed) {
        flushParagraph();
        closeList();
        continue;
      }

      var heading = trimmed.match(/^(#{1,3})\s+(.*)$/);
      if (heading) {
        flushParagraph();
        closeList();
        var level = Math.min(3, heading[1].length);
        html.push('<h' + level + '>' + renderInlineMarkdown(heading[2]) + '</h' + level + '>');
        continue;
      }

      var ulItem = trimmed.match(/^[-*]\s+(.*)$/);
      if (ulItem) {
        flushParagraph();
        if (listType !== 'ul') {
          closeList();
          listType = 'ul';
          html.push('<ul>');
        }
        html.push('<li>' + renderInlineMarkdown(ulItem[1]) + '</li>');
        continue;
      }

      var olItem = trimmed.match(/^\d+\.\s+(.*)$/);
      if (olItem) {
        flushParagraph();
        if (listType !== 'ol') {
          closeList();
          listType = 'ol';
          html.push('<ol>');
        }
        html.push('<li>' + renderInlineMarkdown(olItem[1]) + '</li>');
        continue;
      }

      paragraph.push(trimmed);
    }

    if (codeLines) {
      html.push('<pre class="md-pre"><code>' + esc(codeLines.join('\n')) + '</code></pre>');
    }
    flushParagraph();
    closeList();
    return html.join('');
  }

  // ===========================================================================
  // Mermaid
  // ===========================================================================
  var mermaidReady = false;
  var mermaidFailed = false;
  var mermaidWaiters = [];
  var mermaidSeq = 0;

  function mermaidApi() {
    return window.mermaid;
  }

  function initMermaid() {
    var api = mermaidApi();
    if (!api || typeof api.initialize !== 'function') return false;
    if (mermaidReady) return true;
    try {
      api.initialize({
        startOnLoad: false,
        theme: 'dark',
        securityLevel: 'strict',
        maxTextSize: 200000,
        themeVariables: {
          darkMode: true,
          background: '#111113',
          primaryColor: '#18181b',
          primaryTextColor: '#fafafa',
          primaryBorderColor: '#22d3ee',
          lineColor: '#22d3ee',
          secondaryColor: '#27272a',
          secondaryTextColor: '#fafafa',
          tertiaryColor: '#1f1f23',
          tertiaryTextColor: '#fafafa',
          textColor: '#e4e4e7',
          // Mermaid's defaults for notes, labels and sequence actors are
          // light-on-light, which is unreadable on this background.
          noteBkgColor: '#1f1f23',
          noteTextColor: '#e4e4e7',
          noteBorderColor: '#3f3f46',
          labelBoxBkgColor: '#18181b',
          labelBoxBorderColor: '#22d3ee',
          labelTextColor: '#fafafa',
          actorBkg: '#18181b',
          actorBorder: '#22d3ee',
          actorTextColor: '#fafafa',
          actorLineColor: '#3f3f46',
          signalColor: '#a1a1aa',
          signalTextColor: '#e4e4e7',
          sequenceNumberColor: '#09090b',
          altBackground: '#141417',
          edgeLabelBackground: '#111113',
          clusterBkg: '#141417',
          clusterBorder: '#3f3f46',
          nodeTextColor: '#fafafa',
          mainBkg: '#18181b',
          fontSize: '14px',
        },
      });
      mermaidReady = true;
      while (mermaidWaiters.length) mermaidWaiters.shift()();
      return true;
    } catch (e) {
      logRemote('mermaid', 'Mermaid initialize failed', { error: String(e && e.message) });
      return false;
    }
  }

  function whenMermaidReady(cb) {
    if (initMermaid()) {
      cb();
      return;
    }
    if (mermaidFailed) {
      cb();
      return;
    }
    mermaidWaiters.push(cb);
  }

  function mermaidGaveUp() {
    if (mermaidReady || mermaidFailed) return;
    mermaidFailed = true;
    logRemote('mermaid', 'Mermaid library could not be loaded — diagrams fall back to source');
    while (mermaidWaiters.length) mermaidWaiters.shift()();
  }

  /*
   * Load mermaid from the bundled copy first (works offline and behind
   * proxies), then from the CDN. No inline handlers, so this survives a strict
   * CSP if one is ever added.
   */
  function loadMermaid(sources, index) {
    if (initMermaid()) return;
    if (!sources || index >= sources.length) {
      mermaidGaveUp();
      return;
    }
    var tag = document.createElement('script');
    tag.src = sources[index];
    tag.async = true;
    tag.onload = function () {
      if (!initMermaid()) loadMermaid(sources, index + 1);
    };
    tag.onerror = function () {
      logRemote('mermaid', 'Mermaid source failed', { src: sources[index] });
      loadMermaid(sources, index + 1);
    };
    document.head.appendChild(tag);
  }

  loadMermaid(CONFIG.mermaidSources || [], 0);
  // Hard timeout so diagrams degrade to source text instead of hanging.
  setTimeout(mermaidGaveUp, 20000);

  var MERMAID_STARTS = [
    'flowchart', 'graph', 'sequenceDiagram', 'classDiagram', 'stateDiagram',
    'erDiagram', 'gantt', 'pie', 'journey', 'gitGraph', 'mindmap', 'timeline',
    'quadrantChart', 'requirementDiagram', 'C4Context', 'block-beta',
  ];

  function sanitizeMermaid(code) {
    return String(code || '')
      .replace(/```mermaid/gi, '')
      .replace(/```/g, '')
      .replace(/\t/g, '  ')
      .trim();
  }

  function diagramFallback(el, message, source) {
    el.innerHTML =
      '<div style="padding:10px;color:var(--text-3);font-size:12px;font-family:var(--mono);">' +
      esc(message) +
      '<pre style="margin-top:8px;white-space:pre-wrap;color:var(--text-2);">' +
      esc(source) +
      '</pre></div>';
  }

  function renderMermaid(el, code) {
    var source = sanitizeMermaid(code);
    var firstWord = source.split(/[\s\n]/)[0] || '';
    var looksValid = MERMAID_STARTS.some(function (s) {
      return firstWord.toLowerCase().indexOf(s.toLowerCase()) === 0;
    });
    if (!looksValid) {
      diagramFallback(el, 'Could not render this diagram (unrecognised syntax).', source);
      return;
    }

    el.innerHTML = '<div style="padding:10px;color:var(--text-3);font-size:11px;font-family:var(--mono);">Rendering diagram…</div>';

    whenMermaidReady(function () {
      var api = mermaidApi();
      if (!mermaidReady || !api || typeof api.render !== 'function') {
        diagramFallback(el, 'Diagram renderer is unavailable — showing the source instead.', source);
        return;
      }
      var id = 'mmd-' + ++mermaidSeq;
      try {
        var result = api.render(id, source);
        if (result && typeof result.then === 'function') {
          result.then(
            function (out) { el.innerHTML = out.svg; },
            function (error) {
              diagramFallback(el, 'Diagram syntax error: ' + (error && error.message ? error.message : error), source);
              cleanupMermaidGhost(id);
            }
          );
        } else if (result) {
          el.innerHTML = typeof result === 'string' ? result : result.svg;
        }
      } catch (error) {
        diagramFallback(el, 'Diagram syntax error: ' + (error && error.message ? error.message : error), source);
        cleanupMermaidGhost(id);
      }
    });
  }

  // mermaid leaves an orphan element behind when rendering throws.
  function cleanupMermaidGhost(id) {
    var ghost = document.getElementById('d' + id) || document.getElementById(id);
    if (ghost && ghost.parentNode === document.body) ghost.parentNode.removeChild(ghost);
  }

  // ===========================================================================
  // Feed renderers
  // ===========================================================================
  function clearEmptyState() {
    var empty = $('empty');
    if (empty) empty.remove();
  }

  function card(role, html) {
    var c = document.createElement('div');
    c.className = 'c ' + (role === 'user' ? 'u' : 'a');
    var tag = document.createElement('div');
    tag.className = 'c-tag';
    tag.textContent = role === 'user' ? 'You' : 'Mindority';
    var body = document.createElement('div');
    body.className = 'c-body';
    if (typeof html === 'string') body.innerHTML = html;
    else body.appendChild(html);
    c.appendChild(tag);
    c.appendChild(body);
    appendBlock(c);
    return body;
  }

  function errorCard(message, actions) {
    var box = document.createElement('div');
    box.className = 'err';
    box.innerHTML = '<div>' + esc(message) + '</div>';
    if (actions && actions.length) {
      var row = document.createElement('div');
      row.className = 'err-actions';
      actions.forEach(function (action) {
        var b = document.createElement('button');
        b.className = 'banner-btn';
        b.type = 'button';
        b.textContent = action.label;
        b.addEventListener('click', action.run);
        row.appendChild(b);
      });
      box.appendChild(row);
    }
    appendBlock(box);
    return box;
  }

  function addDiagram(code, caption) {
    var dia = document.createElement('div');
    dia.className = 'dia';

    var inner = document.createElement('div');
    inner.className = 'dia-inner';
    var target = document.createElement('div');
    target.className = 'mermaid';
    inner.appendChild(target);
    inner.title = 'Click to expand';
    inner.addEventListener('click', function () {
      openOverlay(code);
    });
    dia.appendChild(inner);

    var cap = document.createElement('div');
    cap.className = 'dia-cap';
    var capText = document.createElement('span');
    capText.className = 'dia-cap-text';
    capText.textContent = caption || 'Diagram';
    cap.appendChild(capText);
    var actions = document.createElement('div');
    actions.className = 'block-actions';
    actions.appendChild(iconButton('Expand', ICONS.expand, function () { openOverlay(code); }));
    actions.appendChild(copyButton(function () { return sanitizeMermaid(code); }));
    cap.appendChild(actions);
    dia.appendChild(cap);

    appendBlock(dia);
    renderMermaid(target, code);
  }

  function openOverlay(code) {
    overlayContent.innerHTML = '';
    var target = document.createElement('div');
    target.className = 'mermaid';
    overlayContent.appendChild(target);
    overlay.classList.add('open');
    renderMermaid(target, code);
  }

  function addCodeRef(path, line, endLine, description) {
    var r = document.createElement('button');
    r.type = 'button';
    r.className = 'cref';
    r.addEventListener('click', function () {
      post({ type: 'open-file', path: path, line: line, endLine: endLine });
    });
    var location = line ? (endLine && endLine !== line ? ':' + line + '-' + endLine : ':' + line) : '';
    r.innerHTML =
      '<span class="cref-icon" style="width:14px;height:14px;display:block">' + ICONS.file + '</span>' +
      '<span class="cref-main"><span style="display:block"><span class="cref-path">' + esc(path) + '</span>' +
      '<span class="cref-line">' + esc(location) + '</span></span>' +
      (description ? '<span class="cref-desc">' + esc(description) + '</span>' : '') +
      '</span><span class="cref-open">open</span>';
    appendBlock(r);
  }

  function addCodeBlock(code, language, filePath, startLine) {
    var block = document.createElement('div');
    block.className = 'blk';

    var hdr = document.createElement('div');
    hdr.className = 'blk-hdr';

    var main = document.createElement(filePath ? 'button' : 'div');
    main.className = 'blk-hdr-main';
    if (filePath) {
      main.type = 'button';
      main.title = 'Open in editor';
      main.addEventListener('click', function () {
        post({ type: 'open-file', path: filePath, line: startLine || 1 });
      });
    }
    var label = document.createElement('span');
    label.className = 'blk-path';
    label.textContent = filePath ? filePath + (startLine ? ':' + startLine : '') : (language || 'code');
    main.appendChild(label);
    hdr.appendChild(main);

    if (filePath && language) {
      var badge = document.createElement('span');
      badge.className = 'blk-badge';
      badge.textContent = language;
      hdr.appendChild(badge);
    }
    hdr.appendChild(copyButton(function () { return code; }));
    block.appendChild(hdr);

    var pre = document.createElement('pre');
    var lines = String(code).split('\n');
    var base = startLine || 1;
    pre.innerHTML = lines
      .map(function (l, i) {
        return '<span class="ln">' + (base + i) + '</span>' + esc(l);
      })
      .join('\n');
    block.appendChild(pre);

    appendBlock(block);
  }

  function addPromptBlock(prompt, targetAgent) {
    var block = document.createElement('div');
    block.className = 'blk';

    var hdr = document.createElement('div');
    hdr.className = 'blk-hdr';
    var main = document.createElement('div');
    main.className = 'blk-hdr-main';
    main.innerHTML =
      '<span class="blk-badge accent">Prompt</span>' +
      '<span class="blk-path">for ' + esc(targetAgent || 'a coding agent') + '</span>';
    hdr.appendChild(main);
    hdr.appendChild(copyButton(function () { return prompt; }));
    block.appendChild(hdr);

    var body = document.createElement('div');
    body.className = 'pblock-body';
    body.textContent = prompt;
    block.appendChild(body);

    appendBlock(block);
  }

  function addMarkdownContent(markdown, title) {
    var w = document.createElement('div');
    w.className = 'mdoc';

    var hdr = document.createElement('div');
    hdr.className = 'mdoc-hdr';
    var titleEl = document.createElement('span');
    titleEl.className = 'mdoc-hdr-title';
    titleEl.textContent = title || 'Walkthrough';
    hdr.appendChild(titleEl);
    hdr.appendChild(copyButton(function () { return markdown; }));
    w.appendChild(hdr);

    var body = document.createElement('div');
    body.className = 'mdoc-body';
    body.innerHTML = markdownToHtml(markdown);
    w.appendChild(body);

    appendBlock(w);
  }

  function addInfographic(base64, caption) {
    var w = document.createElement('div');
    w.className = 'infographic';
    var img = document.createElement('img');
    img.src = 'data:image/png;base64,' + base64;
    img.alt = caption || 'Generated infographic';
    img.title = caption || '';
    w.appendChild(img);
    appendBlock(w);
  }

  function addHtml(html) {
    var w = document.createElement('div');
    w.className = 'hframe';
    var frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts';
    frame.srcdoc = html;
    w.appendChild(frame);
    appendBlock(w);
  }

  // ===========================================================================
  // Activity indicator
  // ===========================================================================
  function showActivity(text) {
    if (!state.activity) {
      var d = document.createElement('div');
      d.className = 'think';
      d.innerHTML = '<div class="think-spin"></div><span class="think-text"></span>';
      state.activity = d;
      clearEmptyState();
    }
    feed.appendChild(state.activity); // always keep it last in the feed
    state.activity.querySelector('.think-text').textContent = text || 'Thinking…';
    scrollToEnd();
  }

  function hideActivity() {
    if (state.activity && state.activity.parentNode) {
      state.activity.parentNode.removeChild(state.activity);
    }
    state.activity = null;
  }

  // ===========================================================================
  // Status / banner
  // ===========================================================================
  var STATUS_LABELS = {
    starting: 'starting…',
    connecting: 'connecting…',
    connected: 'connected',
    reconnecting: 'reconnecting…',
    disconnected: 'offline',
    error: 'error',
    'needs-key': 'no API key',
  };

  function renderStatus() {
    var status = state.status;
    orb.classList.toggle('on', status === 'connected');
    orb.classList.toggle('pending', status === 'connecting' || status === 'reconnecting' || status === 'starting');
    orb.classList.toggle('bad', status === 'error' || status === 'needs-key' || (status === 'disconnected' && state.hasContent));
    if (statusEl) {
      statusEl.textContent = state.statusDetail || STATUS_LABELS[status] || status;
    }
  }

  function showBanner(text, options) {
    options = options || {};
    bannerText.textContent = text;
    bannerEl.classList.add('on');
    bannerEl.classList.toggle('error', !!options.error);
    if (options.action) {
      bannerBtn.textContent = options.action.label;
      bannerBtn.style.display = '';
      bannerBtn.onclick = options.action.run;
    } else {
      bannerBtn.style.display = 'none';
      bannerBtn.onclick = null;
    }
  }

  function hideBanner() {
    bannerEl.classList.remove('on');
    bannerBtn.onclick = null;
  }

  // ===========================================================================
  // Audio playback (24 kHz PCM from Gemini Live)
  // ===========================================================================
  var OUTPUT_SAMPLE_RATE = 24000;
  var INPUT_SAMPLE_RATE = 16000;
  var CHUNK_SAMPLES = 4800; // 200 ms at 24 kHz
  var LEAD_TIME = 0.18;
  var SCHEDULE_AHEAD = 0.5;

  var audioCtx = null;
  var audioInit = null;
  var gainNode = null;
  var playQueue = [];
  var pendingBeforeInit = [];
  var activeSources = new Set();
  var scheduledTime = 0;
  var scheduleTimer = null;
  var drainTimer = null;
  var flushGeneration = 0;
  var playbackRate = OUTPUT_SAMPLE_RATE;
  var resampleCarry = 0;

  function setSpeaking(value) {
    if (state.speaking === value) return;
    state.speaking = value;
    wave.classList.toggle('on', value);
  }

  function ensureAudio() {
    if (audioInit) return audioInit;
    audioInit = new Promise(function (resolve) {
      try {
        // Ask for a 24 kHz context so the browser never has to resample each
        // individual buffer — per-buffer resampling is what made playback
        // crackle at every chunk boundary.
        audioCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE, latencyHint: 'playback' });
      } catch (e) {
        audioCtx = new AudioContext({ latencyHint: 'playback' });
      }
      playbackRate = audioCtx.sampleRate;
      gainNode = audioCtx.createGain();
      gainNode.connect(audioCtx.destination);
      logRemote('audio', 'AudioContext created', {
        sampleRate: audioCtx.sampleRate,
        wanted: OUTPUT_SAMPLE_RATE,
        resampled: audioCtx.sampleRate !== OUTPUT_SAMPLE_RATE,
      });
      var done = function () {
        while (pendingBeforeInit.length) enqueueSamples(pendingBeforeInit.shift());
        resolve();
      };
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().then(done, done);
      } else {
        done();
      }
    });
    return audioInit;
  }

  function resumeAudio() {
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(function () {});
    }
  }

  function decodePcm16(base64) {
    var raw;
    try {
      raw = atob(base64);
    } catch (e) {
      return null;
    }
    if (raw.length < 2) return null;
    var len = raw.length & ~1;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) bytes[i] = raw.charCodeAt(i);
    var view = new DataView(bytes.buffer);
    var samples = new Float32Array(len / 2);
    for (var j = 0; j < samples.length; j++) {
      samples[j] = view.getInt16(j * 2, true) / 32768;
    }
    return samples;
  }

  /*
   * If the browser refused a 24 kHz context we resample once here, with the
   * fractional read position carried across chunks. Letting createBuffer() do
   * it per chunk instead is exactly what produced the crackle at every seam.
   */
  function toContextRate(samples) {
    if (playbackRate === OUTPUT_SAMPLE_RATE) return samples;
    var ratio = OUTPUT_SAMPLE_RATE / playbackRate;
    var out = [];
    var pos = resampleCarry;
    while (pos < samples.length - 1) {
      var index = Math.floor(pos);
      var frac = pos - index;
      out.push(samples[index] * (1 - frac) + samples[index + 1] * frac);
      pos += ratio;
    }
    resampleCarry = pos - (samples.length - 1);
    return Float32Array.from(out);
  }

  function enqueueSamples(samples) {
    if (!audioCtx || !gainNode) {
      pendingBeforeInit.push(samples);
      return;
    }
    var data = toContextRate(samples);
    if (!data.length) return;
    var wasIdle = playQueue.length === 0 && activeSources.size === 0;
    var chunk = Math.max(1, Math.round(CHUNK_SAMPLES * (playbackRate / OUTPUT_SAMPLE_RATE)));
    var offset = 0;
    while (offset < data.length) {
      var size = Math.min(chunk, data.length - offset);
      playQueue.push(data.subarray(offset, offset + size));
      offset += size;
    }
    if (wasIdle) {
      scheduledTime = audioCtx.currentTime + LEAD_TIME;
    }
    schedule();
  }

  function schedule() {
    if (!audioCtx || !gainNode) return;
    clearTimeout(scheduleTimer);
    scheduleTimer = null;

    while (playQueue.length && scheduledTime < audioCtx.currentTime + SCHEDULE_AHEAD) {
      var data = playQueue.shift();
      var buffer = audioCtx.createBuffer(1, data.length, playbackRate);
      buffer.getChannelData(0).set(data);
      var source = audioCtx.createBufferSource();
      source.buffer = buffer;
      source.connect(gainNode);
      var generation = flushGeneration;
      source.onended = (function (s, g) {
        return function () {
          activeSources.delete(s);
          if (g !== flushGeneration) return;
          if (!playQueue.length && !activeSources.size) setSpeaking(false);
        };
      })(source, generation);
      var startAt = Math.max(scheduledTime, audioCtx.currentTime + 0.005);
      source.start(startAt);
      activeSources.add(source);
      scheduledTime = startAt + buffer.duration;
      setSpeaking(true);
    }

    if (playQueue.length) {
      var waitMs = Math.max(20, (scheduledTime - audioCtx.currentTime) * 1000 - 200);
      scheduleTimer = setTimeout(schedule, waitMs);
      return;
    }

    if (activeSources.size && !drainTimer) {
      drainTimer = setInterval(function () {
        if (playQueue.length) {
          clearInterval(drainTimer);
          drainTimer = null;
          schedule();
        } else if (!activeSources.size) {
          clearInterval(drainTimer);
          drainTimer = null;
          setSpeaking(false);
        }
      }, 100);
    }
  }

  function flushAudio() {
    flushGeneration++;
    clearTimeout(scheduleTimer);
    scheduleTimer = null;
    clearInterval(drainTimer);
    drainTimer = null;
    playQueue.length = 0;
    pendingBeforeInit.length = 0;
    resampleCarry = 0;
    if (audioCtx && gainNode) {
      // Short ramp instead of a hard stop so barge-in does not pop.
      var now = audioCtx.currentTime;
      try {
        gainNode.gain.cancelScheduledValues(now);
        gainNode.gain.setValueAtTime(gainNode.gain.value, now);
        gainNode.gain.linearRampToValueAtTime(0, now + 0.02);
      } catch (e) { /* ignore */ }
      var dying = gainNode;
      var sources = Array.from(activeSources);
      setTimeout(function () {
        sources.forEach(function (s) {
          try { s.onended = null; s.stop(); } catch (e) { /* already stopped */ }
        });
        try { dying.disconnect(); } catch (e) { /* ignore */ }
      }, 30);
      activeSources.clear();
      gainNode = audioCtx.createGain();
      gainNode.connect(audioCtx.destination);
      scheduledTime = audioCtx.currentTime;
    } else {
      activeSources.clear();
      scheduledTime = 0;
    }
    setSpeaking(false);
  }

  function playAudioChunk(base64) {
    if (state.muted) return;
    var samples = decodePcm16(base64);
    if (!samples || !samples.length) return;
    var generation = flushGeneration;
    if (!audioInit) {
      ensureAudio().then(function () {
        if (generation !== flushGeneration) return;
        enqueueSamples(samples);
      });
    } else {
      enqueueSamples(samples);
      resumeAudio();
    }
  }

  // ===========================================================================
  // Microphone capture
  // ===========================================================================
  var capture = { ctx: null, stream: null, source: null, processor: null, sink: null };

  function downsample(buffer, inputRate, outputRate) {
    if (outputRate >= inputRate) return buffer;
    var ratio = inputRate / outputRate;
    var length = Math.round(buffer.length / ratio);
    var result = new Float32Array(length);
    var offsetResult = 0;
    var offsetBuffer = 0;
    while (offsetResult < length) {
      var next = Math.round((offsetResult + 1) * ratio);
      var accum = 0;
      var count = 0;
      for (var i = offsetBuffer; i < next && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : 0;
      offsetResult++;
      offsetBuffer = next;
    }
    return result;
  }

  function encodePcm16(float32) {
    var int16 = new Int16Array(float32.length);
    for (var i = 0; i < float32.length; i++) {
      var s = Math.max(-1, Math.min(1, float32[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    var bytes = new Uint8Array(int16.buffer);
    var binary = '';
    var step = 0x8000;
    for (var offset = 0; offset < bytes.length; offset += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + step));
    }
    return btoa(binary);
  }

  function setRecordingUi(value) {
    state.recording = value;
    micBtn.classList.toggle('recording', value);
    micBtn.title = value ? 'Stop listening' : 'Start listening';
    micBtn.setAttribute('aria-pressed', value ? 'true' : 'false');
  }

  function setMicBusy(value) {
    state.micBusy = value;
    micBtn.classList.toggle('busy', value);
  }

  function startRecording() {
    if (state.recording || state.micBusy) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      micUnavailable('This host does not expose a microphone API.');
      return;
    }
    setMicBusy(true);
    ensureAudio();
    resumeAudio();

    navigator.mediaDevices
      .getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      .then(function (stream) {
        capture.stream = stream;
        try {
          capture.ctx = new AudioContext({ sampleRate: INPUT_SAMPLE_RATE });
        } catch (e) {
          capture.ctx = new AudioContext();
        }
        capture.source = capture.ctx.createMediaStreamSource(stream);
        capture.processor = capture.ctx.createScriptProcessor(4096, 1, 1);
        capture.sink = capture.ctx.createGain();
        capture.sink.gain.value = 0;

        var sent = 0;
        capture.processor.onaudioprocess = function (event) {
          if (!state.recording) return;
          var rate = event.inputBuffer.sampleRate || INPUT_SAMPLE_RATE;
          var input = event.inputBuffer.getChannelData(0);
          var pcm = rate === INPUT_SAMPLE_RATE ? input : downsample(input, rate, INPUT_SAMPLE_RATE);
          post({ type: 'audio', data: encodePcm16(pcm) });
          sent++;
          if (sent === 1) logRemote('audio-input', 'Microphone streaming started', { rate: rate });
        };

        capture.source.connect(capture.processor);
        capture.processor.connect(capture.sink);
        capture.sink.connect(capture.ctx.destination);
        if (capture.ctx.state === 'suspended') capture.ctx.resume().catch(function () {});

        setMicBusy(false);
        setRecordingUi(true);
        hideBanner();
        post({ type: 'mic-state', data: true });
        toast('Listening — just talk');
      })
      .catch(function (error) {
        setMicBusy(false);
        stopRecording('start-failed');
        logRemote('audio-input', 'getUserMedia failed', { error: String(error && (error.name + ': ' + error.message)) });
        micUnavailable(error && error.message ? error.message : String(error));
      });
  }

  function micUnavailable(detail) {
    if (isVsCode) {
      showBanner('Microphone is not available inside this panel (' + detail + ').', {
        error: true,
        action: {
          label: 'Use browser mic',
          run: function () {
            post({ type: 'open-mic-page' });
            hideBanner();
          },
        },
      });
    } else {
      showBanner('Could not access the microphone: ' + detail, { error: true });
    }
  }

  function stopRecording(reason) {
    if (capture.processor) {
      capture.processor.onaudioprocess = null;
      try { capture.processor.disconnect(); } catch (e) { /* ignore */ }
      capture.processor = null;
    }
    if (capture.source) {
      try { capture.source.disconnect(); } catch (e) { /* ignore */ }
      capture.source = null;
    }
    if (capture.sink) {
      try { capture.sink.disconnect(); } catch (e) { /* ignore */ }
      capture.sink = null;
    }
    if (capture.stream) {
      capture.stream.getTracks().forEach(function (t) { t.stop(); });
      capture.stream = null;
    }
    if (capture.ctx) {
      var ctx = capture.ctx;
      capture.ctx = null;
      ctx.close().catch(function () {});
    }
    if (state.recording) {
      logRemote('audio-input', 'Microphone stopped', { reason: reason });
      post({ type: 'mic-state', data: false });
    }
    setRecordingUi(false);
    setMicBusy(false);
  }

  function toggleRecording() {
    if (state.recording) stopRecording('user');
    else startRecording();
  }

  // ===========================================================================
  // Sending
  // ===========================================================================
  function sendText(text) {
    var value = String(text || '').trim();
    if (!value) return;
    ensureAudio();
    resumeAudio();
    // The bubble is rendered from the host's echo, not locally, so every open
    // surface (sidebar, panel, browser tab) shows the same conversation.
    showActivity('Thinking…');
    post({ type: 'text', data: value });
  }

  function sendFromComposer() {
    var value = txt.value.trim();
    if (!value) return;
    sendText(value);
    txt.value = '';
    txt.style.height = 'auto';
  }

  // ===========================================================================
  // Transcript hygiene
  //
  // Gemini occasionally leaks protocol-ish text into the spoken transcript.
  // Filter the obvious cases instead of showing JSON to the user.
  // ===========================================================================
  var LEAK_MARKERS = [
    'functioncalls', 'functionresponses', '"result"', '"response"',
    'show_mermaid_diagram', 'show_code_reference', 'show_code_block',
    'show_prompt', 'show_markdown_content', 'show_html_content',
    'generate_infographic', 'get_file_structure', 'search_symbols',
  ];

  function filterTranscript(text) {
    if (!text) return '';
    var lower = text.toLowerCase();
    for (var i = 0; i < LEAK_MARKERS.length; i++) {
      if (lower.indexOf(LEAK_MARKERS[i]) !== -1) return '';
    }
    var punct = text.match(/[{}[\]<>]/g);
    if (punct && punct.length > 3) return '';
    return text.replace(/`/g, '');
  }

  function mergeTranscript(previous, chunk) {
    if (!previous) return chunk.replace(/^\s+/, '');
    if (!chunk) return previous;
    var limit = Math.min(previous.length, chunk.length, 80);
    for (var size = limit; size > 0; size--) {
      if (previous.slice(-size) === chunk.slice(0, size)) {
        return previous + chunk.slice(size);
      }
    }
    if (/^[\s,.;:!?)]/.test(chunk) || /[\s(/-]$/.test(previous)) {
      return previous + chunk;
    }
    return previous + ' ' + chunk.replace(/^\s+/, '');
  }

  // ===========================================================================
  // Inbound messages
  // ===========================================================================
  function handleMessage(m) {
    if (!m || typeof m !== 'object') return;

    switch (m.type) {
      case 'state':
        applyState(m);
        break;

      case 'status':
        state.status = m.status;
        state.statusDetail = m.detail || '';
        state.connected = m.status === 'connected';
        renderStatus();
        if (m.status === 'needs-key') {
          showBanner(m.detail || 'A Google Gemini API key is required.', {
            error: true,
            action: { label: 'Add key', run: function () { post({ type: 'set-api-key' }); } },
          });
        } else if (m.status === 'connected') {
          hideBanner();
        }
        break;

      case 'banner':
        if (m.text) {
          showBanner(m.text, {
            error: !!m.error,
            action: m.actionLabel ? { label: m.actionLabel, run: function () { post({ type: 'banner-action', id: m.actionId }); } } : null,
          });
        } else {
          hideBanner();
        }
        break;

      case 'audio':
        playAudioChunk(m.data);
        break;

      case 'activity':
        if (m.data) showActivity(m.data);
        else hideActivity();
        break;

      case 'user-text':
        clearEmptyState();
        card('user', esc(m.data));
        showActivity('Thinking…');
        break;

      case 'input-transcription':
        if (m.data && m.data.trim()) {
          card('user', esc(m.data));
          showActivity('Thinking…');
        }
        break;

      case 'output-transcription': {
        var clean = filterTranscript(m.data);
        if (clean && clean.trim()) {
          hideActivity();
          state.pendingTranscript = mergeTranscript(state.pendingTranscript, clean);
          if (!state.currentBubble) {
            state.currentBubble = card('assistant', esc(state.pendingTranscript));
          } else {
            state.currentBubble.textContent = state.pendingTranscript;
            scrollToEnd();
          }
        }
        break;
      }

      case 'mermaid': hideActivity(); addDiagram(m.data, m.caption); break;
      case 'code-reference': hideActivity(); addCodeRef(m.path, m.line, m.endLine, m.description); break;
      case 'code-block': hideActivity(); addCodeBlock(m.code, m.language, m.filePath, m.startLine); break;
      case 'prompt-block': hideActivity(); addPromptBlock(m.prompt, m.targetAgent); break;
      case 'markdown-content': hideActivity(); addMarkdownContent(m.markdown, m.title); break;
      case 'infographic': hideActivity(); addInfographic(m.data, m.caption); break;
      case 'html-content': hideActivity(); addHtml(m.html); break;

      case 'interrupted':
        flushAudio();
        state.currentBubble = null;
        state.pendingTranscript = '';
        break;

      case 'turn-complete':
        hideActivity();
        state.currentBubble = null;
        state.pendingTranscript = '';
        break;

      case 'error':
        hideActivity();
        flushAudio();
        errorCard(m.data, m.canRetry ? [{ label: 'Reconnect', run: function () { post({ type: 'reconnect' }); } }] : null);
        break;

      case 'clear':
        resetFeed();
        break;

      case 'set-pause-mic':
        state.pauseMic = !!m.data;
        if ($('pauseMicToggle')) $('pauseMicToggle').checked = state.pauseMic;
        break;

      case 'set-mute-audio':
        applyMute(!!m.data);
        break;

      case 'stop-mic':
        stopRecording('host-request');
        break;

      case 'toast':
        toast(m.data);
        break;

      default:
        break;
    }
  }

  function applyState(m) {
    if (typeof m.pauseMicWhileSpeaking === 'boolean') {
      state.pauseMic = m.pauseMicWhileSpeaking;
      if ($('pauseMicToggle')) $('pauseMicToggle').checked = state.pauseMic;
    }
    if (typeof m.muted === 'boolean') applyMute(m.muted);
    if (m.status) {
      state.status = m.status;
      state.statusDetail = m.detail || '';
      state.connected = m.status === 'connected';
      renderStatus();
    }
    if (Array.isArray(m.history)) {
      resetFeed();
      m.history.forEach(function (item) { handleMessage(item); });
      hideActivity();
      state.currentBubble = null;
      state.pendingTranscript = '';
      scrollToEnd(true);
    }
  }

  function applyMute(muted) {
    state.muted = muted;
    var btn = $('muteBtn');
    if (btn) {
      btn.classList.toggle('active', muted);
      btn.title = muted ? 'Unmute spoken answers' : 'Mute spoken answers';
      var label = $('muteLabel');
      if (label) label.textContent = muted ? 'Unmute' : 'Mute';
      ['mutePath1', 'mutePath2'].forEach(function (id) {
        var p = $(id);
        if (p) p.style.display = muted ? 'none' : '';
      });
    }
    if (muted) flushAudio();
  }

  function resetFeed() {
    feed.innerHTML = '';
    state.activity = null;
    state.currentBubble = null;
    state.pendingTranscript = '';
    state.hasContent = false;
    renderEmptyState();
  }

  // ===========================================================================
  // Empty state
  // ===========================================================================
  var SUGGESTIONS = [
    'What is this repository about?',
    'Show me the architecture as a diagram',
    'Guide me through the main entry point',
    'Where is the data model defined?',
    'Write a prompt for a coding agent to add tests',
  ];

  function renderEmptyState() {
    var wrap = document.createElement('div');
    wrap.className = 'empty';
    wrap.id = 'empty';

    var title = document.createElement('div');
    title.className = 'empty-title';
    title.textContent = 'Talk to your codebase';
    wrap.appendChild(title);

    var sub = document.createElement('div');
    sub.className = 'empty-sub';
    sub.textContent = isVsCode
      ? 'Ask a question by voice or text. Answers come back as spoken explanations plus diagrams and clickable code links.'
      : 'This page has microphone access. Click the mic and start talking — everything shows up here and in VS Code.';
    wrap.appendChild(sub);

    var chips = document.createElement('div');
    chips.className = 'chips';
    SUGGESTIONS.forEach(function (s) {
      var chip = document.createElement('button');
      chip.className = 'chip';
      chip.type = 'button';
      chip.textContent = s;
      chip.addEventListener('click', function () { sendText(s); });
      chips.appendChild(chip);
    });
    wrap.appendChild(chips);

    feed.appendChild(wrap);
  }

  // ===========================================================================
  // Wiring
  // ===========================================================================
  micBtn.addEventListener('click', toggleRecording);

  txt.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendFromComposer();
    }
  });
  txt.addEventListener('input', function () {
    txt.style.height = 'auto';
    txt.style.height = Math.min(txt.scrollHeight, 140) + 'px';
  });
  $('snd').addEventListener('click', sendFromComposer);

  if ($('pauseMicToggle')) {
    $('pauseMicToggle').addEventListener('change', function () {
      state.pauseMic = this.checked;
      post({ type: 'set-pause-mic', data: this.checked });
    });
  }
  if ($('muteBtn')) {
    $('muteBtn').addEventListener('click', function () {
      applyMute(!state.muted);
      post({ type: 'set-mute-audio', data: state.muted });
    });
  }
  if ($('reconnectBtn')) {
    $('reconnectBtn').addEventListener('click', function () {
      post({ type: 'reconnect' });
      toast('Reconnecting…');
    });
  }
  if ($('clearBtn')) {
    $('clearBtn').addEventListener('click', function () {
      post({ type: 'new-session' });
      resetFeed();
    });
  }
  if ($('browserBtn')) {
    $('browserBtn').addEventListener('click', function () {
      post({ type: 'open-mic-page' });
    });
  }

  overlay.addEventListener('click', function (e) {
    if (e.target === overlay) overlay.classList.remove('open');
  });
  $('overlayClose').addEventListener('click', function () {
    overlay.classList.remove('open');
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && overlay.classList.contains('open')) {
      overlay.classList.remove('open');
    }
  });

  // Browsers only let us start an AudioContext after a user gesture.
  document.addEventListener('click', function () {
    ensureAudio().then(resumeAudio);
  }, { once: false });

  // Browser page: big "start speaking" modal.
  if ($('micModal')) {
    $('modalMicBtn').addEventListener('click', function () {
      $('micModal').classList.add('hidden');
      ensureAudio().then(function () {
        resumeAudio();
        startRecording();
      });
    });
    if ($('modalSkip')) {
      $('modalSkip').addEventListener('click', function () {
        $('micModal').classList.add('hidden');
      });
    }
  }

  renderEmptyState();
  renderStatus();
  post({ type: 'ready' });
  logRemote('client', 'Client booted', { host: transport.kind });
})();
