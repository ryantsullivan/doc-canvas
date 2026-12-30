import { aiTags } from '@doc-canvas/core';
import { REVIEW_LIMITS } from './review.js';

/**
 * The script inside an exported page: shows the doc's comment threads beside the text and lets a
 * reviewer comment on a selection, reply, resolve and reopen, without the plugin. Their work is kept in
 * the browser's storage for this copy and saved as a review file that `import_review` folds back.
 *
 * Plain ES2019 with no dependencies, kept as a string so the export is one file. Offsets follow core's
 * `indexText`: every text block carries `data-o`, its start in the doc's text; inline atoms
 * (`data-atom`) count one character; page furniture (`data-ui`) counts none.
 */
export const REVIEW_APP = String.raw`
(function () {
  'use strict';
  var CONTEXT = 32;
  // The import's own limits, so a review written here always folds back.
  var MAX_BODY = ${REVIEW_LIMITS.body};
  var MAX_QUOTE = ${REVIEW_LIMITS.quote};
  var ASKS_AI = ${new RegExp(aiTags().source, 'iu')};
  var data = JSON.parse(document.getElementById('dc:data').textContent);
  var article = document.querySelector('.dc-doc');
  var rail = document.getElementById('dc:threads');
  var empty = document.getElementById('dc:empty');
  var status = document.getElementById('dc:status');
  var nameInput = document.getElementById('dc:reviewer');
  var addButton = document.getElementById('dc:add');
  var KEY = 'doc-canvas-review:' + data.exportId;
  var NAME_KEY = 'doc-canvas-reviewer';
  var state = load();
  var pending = null;
  var floating = null;

  function load() {
    try {
      var s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s && Array.isArray(s.comments) && Array.isArray(s.statusChanges)) {
        s.positions = s.positions || {};
        return s;
      }
    } catch (e) { /* storage may be unavailable for files; start empty */ }
    var name = '';
    try { name = localStorage.getItem(NAME_KEY) || ''; } catch (e) { /* ignore */ }
    return { reviewer: name, comments: [], statusChanges: [], positions: {}, saved: true };
  }

  var NOT_KEPT = 'This browser is not keeping your comments between visits. Download the review before you close the page.';
  var notKept = false;
  function save() {
    state.saved = false;
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      localStorage.setItem(NAME_KEY, state.reviewer);
      notKept = false;
    } catch (e) {
      notKept = true;
      say('');
    }
  }

  // While the browser keeps nothing, every message carries the warning, so a later message
  // cannot hide it.
  var sayTimer = 0;
  var showTimer = 0;
  function say(text) {
    if (notKept) text = text ? text + ' ' + NOT_KEPT : NOT_KEPT;
    status.textContent = '';
    clearTimeout(sayTimer);
    clearTimeout(showTimer);
    showTimer = setTimeout(function () { status.textContent = text; }, 30);
    sayTimer = setTimeout(function () { status.textContent = ''; }, notKept ? 20000 : 6000);
  }

  function newId() {
    var t = Date.now().toString(36);
    while (t.length < 9) t = '0' + t;
    var b = new Uint8Array(6);
    crypto.getRandomValues(b);
    var r = '';
    for (var i = 0; i < b.length; i++) r += (b[i] % 36).toString(36);
    return 'c_' + t + r;
  }

  // Offsets ---------------------------------------------------------------------------------

  function blockOf(node) {
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    while (el && el !== article) {
      if (el.hasAttribute('data-ui')) {
        // Furniture inside an image, chart or embed belongs to that block; any other is not text.
        var atom = el.parentElement && el.parentElement.closest('[data-block-atom]');
        return atom && article.contains(atom) && atom.hasAttribute('data-o') ? atom : null;
      }
      if (el.hasAttribute('data-o')) return el;
      el = el.parentElement;
    }
    return null;
  }

  /** Characters of the doc's text in block before the DOM point (container, offset). */
  function countIn(block, container, offset) {
    var total = 0;
    var done = false;
    function visit(node) {
      if (done) return;
      if (node.nodeType === 3) {
        if (node === container) { total += Math.min(offset, node.data.length); done = true; }
        else total += node.data.length;
        return;
      }
      if (node.nodeType !== 1) return;
      if (node !== block && node.hasAttribute('data-ui')) {
        if (node === container || node.contains(container)) done = true;
        return;
      }
      if (node !== block && node.hasAttribute('data-atom')) {
        if (node === container || node.contains(container)) { done = true; return; }
        total += 1;
        return;
      }
      if (node === container) {
        for (var i = 0; i < offset && i < node.childNodes.length; i++) visit(node.childNodes[i]);
        done = true;
        return;
      }
      for (var c = node.firstChild; c; c = c.nextSibling) { visit(c); if (done) return; }
    }
    visit(block);
    return total;
  }

  function blockLength(block) {
    if (block.hasAttribute('data-block-atom')) return 1;
    return countIn(block, block, block.childNodes.length);
  }

  /**
   * Notes are drawn at the end but count where they are written, so a selection may not run from the
   * text into the notes, or from one note into another. The region is the note, the notes section or
   * the text around them.
   */
  // A note's own item; a list written inside a note is part of that note.
  var NOTE_ITEM = '.dc-footnotes > ol > li';

  function regionOf(node) {
    var e = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!e || !e.closest) return article;
    return e.closest(NOTE_ITEM) || e.closest('.dc-footnotes') || article;
  }

  /** Whether text offsets [from, to) take in any part of a note drawn in the Notes section. */
  function crossesNote(from, to) {
    var notes = article.querySelectorAll(NOTE_ITEM);
    for (var i = 0; i < notes.length; i++) {
      var blocks = notes[i].querySelectorAll('[data-o]');
      for (var j = 0; j < blocks.length; j++) {
        var b = blocks[j];
        if (blockOf(b) !== b) continue;
        var o = Number(b.getAttribute('data-o'));
        if (o < to && o + blockLength(b) > from) return true;
      }
    }
    return false;
  }

  /** Whether a piece cut from the page holds any text or anything drawn. */
  function hasContent(frag) {
    if (/\S/.test(frag.textContent || '')) return true;
    return !!(frag.querySelector && frag.querySelector('img,svg,hr,table,math,canvas,video,iframe,object'));
  }

  function pointOffset(container, offset, isEnd) {
    var block = blockOf(container);
    if (block) {
      var o = Number(block.getAttribute('data-o'));
      if (block.hasAttribute('data-block-atom')) {
        // A point at the very start of an image, chart or rule takes in none of it when it ends a
        // selection (a triple-click on the paragraph before ends there); a point after all of it
        // takes in none of it when it starts one.
        var edge = document.createRange();
        if (isEnd) {
          edge.setStart(block, 0);
          edge.setEnd(container, offset);
        } else {
          edge.setStart(container, offset);
          edge.setEnd(block, block.childNodes.length);
        }
        var taken = hasContent(edge.cloneContents());
        if (isEnd) return taken ? o + 1 : o;
        return taken ? o : o + 1;
      }
      return o + countIn(block, container, offset);
    }
    // Between blocks or on page furniture: use the nearest block on the inside of the selection.
    var region = regionOf(container);
    var blocks = article.querySelectorAll('[data-o]');
    var probe = document.createRange();
    probe.setStart(container, offset);
    var best = null;
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (blockOf(b) !== b || regionOf(b) !== region) continue;
      var before = probe.comparePoint(b, 0) >= 0;
      if (!isEnd && before) { best = b; break; }
      if (isEnd && !before) best = b;
    }
    if (!best) return null;
    var bo = Number(best.getAttribute('data-o'));
    return isEnd ? bo + blockLength(best) : bo;
  }

  /** The top-level text blocks of a region, in order. */
  function blocksIn(region) {
    var all = region.querySelectorAll('[data-o]');
    var out = [];
    for (var i = 0; i < all.length; i++) {
      if (blockOf(all[i]) === all[i] && regionOf(all[i]) === region) out.push(all[i]);
    }
    return out;
  }

  /** Whether a selection ending at (node, offset) takes in none of the text of the region. */
  function nothingBefore(region, node, offset) {
    var all = region.querySelectorAll('[data-o]');
    var probe = document.createRange();
    for (var i = 0; i < all.length; i++) {
      if (blockOf(all[i]) !== all[i]) continue;
      probe.setStart(all[i], 0);
      probe.setEnd(node, offset);
      if (/\S/.test(probe.toString())) return false;
    }
    return true;
  }

  /** The end of the last block of a region drawn before the next region, or null when there is none. */
  function regionEnd(region, next) {
    var blocks = blocksIn(region);
    for (var i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING) {
        return Number(blocks[i].getAttribute('data-o')) + blockLength(blocks[i]);
      }
    }
    return null;
  }

  function selectionRange() {
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    var r = sel.getRangeAt(0);
    if (!article.contains(r.commonAncestorContainer) && r.commonAncestorContainer !== article) return null;
    var from = pointOffset(r.startContainer, r.startOffset, false);
    var to;
    var startRegion = regionOf(r.startContainer);
    var endRegion = regionOf(r.endContainer);
    if (startRegion !== endRegion) {
      // A triple-click on the last paragraph before the notes ends the selection at the very start
      // of the notes. Nothing of the notes is taken in, so the selection ends with its own region.
      if (endRegion === article || !nothingBefore(endRegion, r.endContainer, r.endOffset)) return { split: true };
      to = regionEnd(startRegion, endRegion);
    } else {
      to = pointOffset(r.endContainer, r.endOffset, true);
    }
    if (from === null || to === null || to <= from) return null;
    // A note's text sits between the paragraphs around where it is written, though it is drawn at
    // the end: a selection in the text must not take in a note the reader never selected.
    if (regionOf(r.startContainer) === article && crossesNote(from, to)) return { split: true };
    // Trim spaces and line ends picked up at the edges of a selection.
    while (from < to && /\s/.test(data.text[from])) from++;
    while (to > from && /\s/.test(data.text[to - 1])) to--;
    if (to <= from) return null;
    return { from: from, to: to, rect: r.getBoundingClientRect() };
  }

  function makeAnchor(from, to) {
    var t = data.text;
    return {
      quote: t.slice(from, to),
      prefix: t.slice(Math.max(0, from - CONTEXT), from),
      suffix: t.slice(to, to + CONTEXT)
    };
  }

  /** Wraps the text between two offsets in highlight marks for a thread. */
  function highlight(from, to, id) {
    var blocks = article.querySelectorAll('[data-o]');
    var pieces = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (blockOf(b) !== b) continue;
      var o = Number(b.getAttribute('data-o'));
      if (b.hasAttribute('data-block-atom')) {
        if (o >= from && o < to) {
          var had = b.getAttribute('data-thread');
          b.classList.add('dc-comment-block');
          b.setAttribute('data-thread', had ? had + ' ' + id : id);
        }
        continue;
      }
      var pos = o;
      (function collect(node) {
        for (var c = node.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 3) { pieces.push({ node: c, start: pos }); pos += c.data.length; }
          else if (c.nodeType === 1) {
            if (c.hasAttribute('data-ui')) continue;
            if (c.hasAttribute('data-atom')) { pos += 1; continue; }
            collect(c);
          }
        }
      })(b);
    }
    pieces.forEach(function (p) {
      var s = p.start;
      var e = s + p.node.data.length;
      var a = Math.max(from, s);
      var z = Math.min(to, e);
      if (a >= z) return;
      var node = p.node;
      if (z < e) node.splitText(z - s);
      if (a > s) node = node.splitText(a - s);
      var m = document.createElement('mark');
      m.className = 'dc-comment';
      m.setAttribute('data-thread', id);
      node.parentNode.insertBefore(m, node);
      m.appendChild(node);
    });
  }

  // Threads ---------------------------------------------------------------------------------

  /** A value the object holds itself, never one inherited, so an id like "constructor" reads nothing. */
  function own(o, k) {
    return o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
  }

  function threads() {
    var byId = Object.create(null);
    var list = data.threads.map(function (t) {
      var v = { id: t.id, anchor: t.anchor, status: t.status, comments: t.comments.slice(), at: own(data.positions, t.id), mine: false };
      byId[t.id] = v;
      return v;
    });
    state.comments.forEach(function (c) {
      if (c.id !== c.threadId || byId[c.id]) return;
      var v = { id: c.id, anchor: c.anchor, status: 'open', comments: [c], at: own(state.positions, c.id), mine: true };
      byId[c.id] = v;
      list.push(v);
    });
    state.comments.forEach(function (c) {
      if (c.id !== c.threadId && byId[c.threadId]) byId[c.threadId].comments.push(c);
    });
    state.statusChanges.forEach(function (s) { if (byId[s.threadId]) byId[s.threadId].status = s.status; });
    list.sort(function (a, b) {
      var x = a.at == null ? Infinity : a.at;
      var y = b.at == null ? Infinity : b.at;
      return x - y;
    });
    return list;
  }

  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'className') e.className = attrs[k];
      else e.setAttribute(k, attrs[k]);
    }
    (children || []).forEach(function (c) { if (c) e.appendChild(c); });
    return e;
  }

  function when(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  // Half-written comments and replies, by thread id ('new' for the composer), kept across redraws.
  var drafts = Object.create(null);

  function keepDraft(area, key) {
    if (drafts[key]) area.value = drafts[key];
    // Ctrl+Enter or Cmd+Enter sends it, as in the canvas.
    area.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.isComposing || !area.form) return;
      ev.preventDefault();
      area.form.requestSubmit();
    });
    area.addEventListener('input', function () {
      if (area.value) drafts[key] = area.value;
      else delete drafts[key];
    });
  }

  /** Goes to words that were typed and not added yet: the file would go without them. */
  function showDraft() {
    var areas = rail.querySelectorAll('textarea');
    for (var i = 0; i < areas.length; i++) {
      if (!areas[i].value.trim()) continue;
      var box = areas[i].closest('details');
      if (box) box.open = true;
      areas[i].focus();
      areas[i].scrollIntoView({ block: 'center' });
      say('This comment is not added yet. Add it or clear it, then download the review.');
      return true;
    }
    return false;
  }

  function threadCard(t, n) {
    var quote = t.anchor && t.anchor.quote ? t.anchor.quote.replace(/\uFFFC/g, ' ') : '';
    // A comment on a whole block, such as an image, names the kind of block and its words.
    var block = t.anchor && t.anchor.part && t.anchor.part.diagram === '' ? t.anchor.part : null;
    if (block) quote = 'The ' + block.name + (block.text ? ': ' + block.text : '');
    var items = t.comments.map(function (c) {
      return el('li', { className: 'dc-comment-item' }, [
        el('p', { className: 'dc-who' }, [
          el('strong', { text: c.author && c.author.kind === 'claude' ? 'AI' : c.author && c.author.name ? c.author.name : 'Someone' }),
          c.createdAt ? el('time', { datetime: c.createdAt, text: ' ' + when(c.createdAt) }) : null
        ]),
        el('div', { className: 'dc-body', text: c.body })
      ]);
    });
    var area = el('textarea', { rows: '1', placeholder: 'Reply', 'aria-label': 'Reply to comment ' + n, maxlength: String(MAX_BODY) });
    keepDraft(area, t.id);
    var resolved = t.status === 'resolved';
    var toggle = el('button', { type: 'button', className: 'dc-toggle', text: resolved ? 'Reopen' : 'Resolve' });
    toggle.addEventListener('click', function () {
      var next = resolved ? 'open' : 'resolved';
      // The latest choice is always kept, even one back to how the thread was exported: an
      // earlier review from this copy may already have changed it in the doc.
      state.statusChanges = state.statusChanges.filter(function (s) { return s.threadId !== t.id; });
      state.statusChanges.push({ threadId: t.id, status: next, at: new Date().toISOString() });
      save();
      render(t.id);
      say(next === 'resolved' ? 'Comment resolved.' : 'Comment reopened.');
    });
    var form = el('form', { className: 'dc-reply' }, [
      area,
      el('div', { className: 'dc-thread-actions' }, [el('button', { type: 'submit', text: 'Reply' }), toggle])
    ]);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var body = area.value.trim();
      if (!body) { area.focus(); return; }
      if (!requireName()) return;
      delete drafts[t.id];
      state.comments.push({ id: newId(), threadId: t.id, author: { kind: 'person', name: state.reviewer }, body: body, createdAt: new Date().toISOString(), toClaude: ASKS_AI.test(body) });
      save();
      render(t.id);
      say('Reply added.');
    });
    // A comment on a named part of a diagram has no quote: it names the part.
    var part = !block && t.anchor && t.anchor.part && typeof t.anchor.part.name === 'string' ? t.anchor.part : null;
    var partName = part ? (typeof part.text === 'string' && part.text.trim() ? part.text.trim() : part.name) : '';
    var card = el('section', { className: 'dc-thread' + (resolved ? ' dc-thread-resolved' : ''), id: 'dc:t-' + t.id, 'data-thread': t.id, tabindex: '-1', 'aria-label': 'Comment ' + n }, [
      part && t.at != null
        ? el('p', { className: 'dc-quote dc-part', text: 'On the diagram: ' + partName })
        : part
          ? el('div', { className: 'dc-quote dc-gone' }, [
              el('p', { text: 'The diagram this was about is no longer in the document.' }),
              el('del', { className: 'dc-old-quote', text: partName })
            ])
        : t.at != null && (data.leftOut || []).indexOf(t.id) >= 0
        ? el('div', { className: 'dc-quote dc-gone' }, [
            el('p', { text: 'This comment is on a suggestion this copy leaves out.' }),
            quote ? el('blockquote', { className: 'dc-old-quote', text: quote }) : null
          ])
        : t.at != null
        ? quote
          ? el('blockquote', { className: 'dc-quote', text: quote })
          : el('p', { className: 'dc-quote dc-point', text: 'A point in the text' })
        : el('div', { className: 'dc-quote dc-gone' }, [
            el('p', { text: 'The text this was about is no longer in the document.' }),
            // The old words are kept for reference, shown as no longer there.
            quote ? el('del', { className: 'dc-old-quote', text: quote }) : null
          ]),
      el('ol', { className: 'dc-comment-list' }, items),
      form
    ]);
    card.addEventListener('mouseenter', function () { activate(t.id, true); });
    card.addEventListener('mouseleave', function () { activate(t.id, false); });
    card.addEventListener('focusin', function () { activate(t.id, true); });
    card.addEventListener('focusout', function () { activate(t.id, false); });
    return card;
  }

  function activate(id, on) {
    var marks = article.querySelectorAll('[data-thread]');
    for (var i = 0; i < marks.length; i++) {
      var ids = marks[i].getAttribute('data-thread').split(' ');
      if (ids.indexOf(id) >= 0) marks[i].classList.toggle('dc-active', on);
    }
  }

  /** Shows each highlight in the text as resolved when every thread on it is resolved. */
  function syncMarks(list) {
    var status = Object.create(null);
    list.forEach(function (t) { status[t.id] = t.status; });
    var marks = article.querySelectorAll('[data-thread]');
    for (var i = 0; i < marks.length; i++) {
      var ids = marks[i].getAttribute('data-thread').split(' ');
      var done = ids.every(function (x) { return status[x] === 'resolved'; });
      marks[i].classList.toggle('dc-resolved', done);
    }
  }

  function render(focusId) {
    var list = threads();
    syncMarks(list);
    showPending();
    rail.textContent = '';
    if (pending) rail.appendChild(composer());
    var open = list.filter(function (t) { return t.status !== 'resolved'; });
    var done = list.filter(function (t) { return t.status === 'resolved'; });
    var n = 0;
    open.forEach(function (t) { rail.appendChild(threadCard(t, ++n)); });
    if (done.length) {
      var box = el('details', { className: 'dc-resolved-list' }, [el('summary', { text: 'Resolved (' + done.length + ')' })]);
      done.forEach(function (t) { box.appendChild(threadCard(t, ++n)); });
      if (focusId && done.some(function (t) { return t.id === focusId; })) box.open = true;
      rail.appendChild(box);
    }
    empty.hidden = list.length > 0 || !!pending;
    if (focusId) {
      var card = document.getElementById('dc:t-' + focusId);
      if (card) card.focus();
    }
  }

  /** Keeps the words a new comment is on in sight while it is written, where the browser can. */
  function showPending() {
    if (!window.CSS || !CSS.highlights || !window.Highlight) return;
    if (pending) CSS.highlights.set('dc-pending', new Highlight(pending.range));
    else CSS.highlights.delete('dc-pending');
  }

  function requireName() {
    if (state.reviewer) return true;
    say('Add your name first, so the author knows who wrote the comment.');
    nameInput.focus();
    return false;
  }

  function composer() {
    var area = el('textarea', { rows: '3', id: 'dc:new-body', 'aria-label': 'Your comment', maxlength: String(MAX_BODY) });
    keepDraft(area, 'new');
    var save_ = el('button', { type: 'submit', text: 'Save comment' });
    var cancel = el('button', { type: 'button', className: 'dc-secondary', text: 'Cancel' });
    var form = el('form', { className: 'dc-thread dc-composer', 'aria-label': 'New comment' }, [
      el('blockquote', { className: 'dc-quote', text: pending.anchor.quote.replace(/\uFFFC/g, ' ') }),
      area,
      el('div', { className: 'dc-thread-actions' }, [save_, cancel])
    ]);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var body = area.value.trim();
      if (!body) { area.focus(); return; }
      if (!requireName()) return;
      var id = newId();
      delete drafts['new'];
      state.comments.push({ id: id, threadId: id, author: { kind: 'person', name: state.reviewer }, body: body, createdAt: new Date().toISOString(), anchor: pending.anchor, status: 'open', toClaude: ASKS_AI.test(body) });
      state.positions[id] = pending.from;
      highlight(pending.from, pending.to, id);
      pending = null;
      save();
      render(id);
      say('Comment added.');
    });
    cancel.addEventListener('click', function () { delete drafts['new']; pending = null; render(); say('Comment discarded.'); });
    form.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && !ev.isComposing) { delete drafts['new']; pending = null; render(); } });
    return form;
  }

  function startComment() {
    var r = selectionRange();
    if (!r) { say('Select some text in the document first.'); return; }
    if (r.split) { say('Comment on the text, or on one note, at a time.'); return; }
    if (r.to - r.from > MAX_QUOTE) { say('That selection is too long to comment on. Select a shorter passage.'); return; }
    pending = { range: window.getSelection().getRangeAt(0).cloneRange(), from: r.from, to: r.to, anchor: makeAnchor(r.from, r.to) };
    hideFloating();
    render();
    // Focus goes to the new comment once, when it opens; later redraws leave focus where it is.
    setTimeout(function () {
      var area = document.getElementById('dc:new-body');
      if (area) area.focus();
    }, 0);
  }

  // Selection affordances ---------------------------------------------------------------------

  function hideFloating() { if (floating) floating.hidden = true; }

  function onSelection() {
    var r = selectionRange();
    addButton.disabled = !r;
    // A selection that runs into the notes keeps the button, which then says why it cannot be used.
    if (!r || r.split) { hideFloating(); return; }
    if (!floating) {
      floating = el('button', { type: 'button', className: 'dc-float', 'data-ui': '', text: 'Comment' });
      floating.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
      floating.addEventListener('click', startComment);
      document.body.appendChild(floating);
    }
    floating.hidden = false;
    floating.style.top = (window.scrollY + r.rect.bottom + 6) + 'px';
    floating.style.left = (window.scrollX + Math.max(8, r.rect.left)) + 'px';
  }

  document.addEventListener('selectionchange', onSelection);
  addButton.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
  addButton.addEventListener('click', startComment);
  /** Whether the key goes to a field the reader is typing in, where Ctrl+Alt may type a letter. */
  function typing(target) {
    var t = target && target.nodeType === 1 ? target : null;
    return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  }

  document.addEventListener('keydown', function (ev) {
    // AltGr arrives as Ctrl+Alt on some systems and types a character (AltGr+M is µ on many layouts).
    if (ev.isComposing || typing(ev.target) || (ev.getModifierState && ev.getModifierState('AltGraph'))) return;
    if (ev.ctrlKey && ev.altKey && (ev.key === 'm' || ev.key === 'M' || ev.code === 'KeyM')) {
      ev.preventDefault();
      startComment();
    }
  });
  article.addEventListener('click', function (ev) {
    var m = ev.target.closest && ev.target.closest('[data-thread]');
    if (!m || (window.getSelection() && !window.getSelection().isCollapsed)) return;
    var id = m.getAttribute('data-thread').split(' ')[0];
    var card = document.getElementById('dc:t-' + id);
    if (card) {
      var box = card.closest('details');
      if (box) box.open = true;
      card.focus();
    }
  });

  var printBox = document.getElementById('dc:print-comments');
  printBox.addEventListener('change', function () { document.body.classList.toggle('dc-print-comments', printBox.checked); });

  nameInput.value = state.reviewer;
  nameInput.addEventListener('input', function () { state.reviewer = nameInput.value.trim(); save(); });

  // Download ----------------------------------------------------------------------------------

  document.getElementById('dc:download').addEventListener('click', function () {
    if (showDraft()) return;
    if (!state.comments.length && !state.statusChanges.length) { say('There is nothing to download yet. Add a comment first.'); return; }
    if (!requireName()) return;
    var file = {
      format: 'doc-canvas-review',
      version: 1,
      doc: data.doc,
      exportId: data.exportId,
      exportedAt: data.exportedAt,
      view: data.view || 'show',
      reviewer: state.reviewer,
      comments: state.comments.map(function (c) {
        var out = {};
        for (var k in c) out[k] = c[k];
        out.author = { kind: 'person', name: state.reviewer };
        return out;
      }),
      statusChanges: state.statusChanges
    };
    var blob = new Blob([JSON.stringify(file, null, 2) + '\n'], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = data.doc.split('/').pop().replace(/\.md$/i, '') + '.review.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    state.saved = true;
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
    say('Review downloaded. Send the file to the author to fold into the doc.');
  });

  window.addEventListener('beforeunload', function (ev) {
    var unsent = (!state.saved && (state.comments.length || state.statusChanges.length)) || Object.keys(drafts).length;
    if (unsent) { ev.preventDefault(); ev.returnValue = ''; }
  });

  // Printing opens every collapsed section, so the PDF has the whole doc. A chart's code is not part of it.
  window.addEventListener('beforeprint', function () {
    var all = article.querySelectorAll('details:not(.dc-source)');
    for (var i = 0; i < all.length; i++) all[i].open = true;
  });

  state.comments.forEach(function (c) {
    var at = own(state.positions, c.id);
    if (c.id === c.threadId && typeof at === 'number') {
      var len = c.anchor && c.anchor.quote ? c.anchor.quote.length : 0;
      highlight(at, at + len, c.id);
    }
  });
  document.getElementById('dc:actions').hidden = false;
  document.body.classList.add('dc-js');
  render();
})();
`;
