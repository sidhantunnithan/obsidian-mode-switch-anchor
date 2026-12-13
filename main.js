/*
 * Mode Switch Anchor (local plugin)
 *
 * Problem: Obsidian stores a fractional *line number* when you switch between
 * Live Preview and Reading view. Each mode converts it back to pixels with its own
 * estimate (Reading view spreads a block's height evenly over its source lines),
 * so text inside a block moves by 0-30px. Also, the first scroll event after a
 * switch back to Edit mode is ignored (isScrolling flag), so the stored line can be
 * stale and Reading view opens at the old position.
 *
 * Fix: hook MarkdownView.setMode. Before the switch, read the live DOM and pick an
 * anchor block (a line that starts a block in both modes) near the top of the
 * viewport, plus its pixel offset from the viewport top. After the switch, find the
 * same block in the other mode and scroll so it sits at the same pixel offset.
 */
const { Plugin, MarkdownView } = require('obsidian');

const RETRY_MS = [0, 16, 50, 120, 250, 500];
const GUARD_MS = 1500; // how long after a switch to correct scrolls the user did not cause

// ---------- Reading view helpers ----------

// Yields {section, start} with the 0-based source line each section starts at.
function* readingSections(renderer) {
  let line = 0;
  for (const s of renderer.sections) {
    yield { s, start: line };
    line += s.lines;
  }
}

function isContentSection(s) {
  if (!s.lines || s.lines <= 0) return false;            // header / inline title / properties UI
  if (s.el.classList.contains('mod-frontmatter')) return false;
  return true;
}

// The element whose top edge matches the first line of the block in Edit mode.
function readingBlockEl(s) {
  const el = s.el;
  return el.querySelector(':scope > .callout') || el.firstElementChild || el;
}

function isList(s) {
  const c = s.el.classList;
  return c.contains('el-ul') || c.contains('el-ol');
}

// Set of source lines that are block starts in Reading view (used to filter Edit candidates).
function readingStartLines(renderer) {
  const set = new Set();
  const lists = [];
  for (const { s, start } of readingSections(renderer)) {
    if (!isContentSection(s)) continue;
    set.add(start);
    if (isList(s)) lists.push([start, start + s.lines]);
  }
  return { set, lists };
}

function visibleRect(el) {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  return r.height > 0 || r.width > 0 ? r : null;
}

// Anchor from the Reading view: block or list item closest to the viewport top.
function readingAnchor(view) {
  const renderer = view.previewMode.renderer;
  const pv = renderer.previewEl;
  if (pv.scrollTop <= 1) return { top: true };
  const vpTop = pv.getBoundingClientRect().top;
  let best = null;
  const consider = (line, el) => {
    const r = visibleRect(el);
    if (!r) return;
    const off = r.top - vpTop;
    if (off < -pv.clientHeight || off > pv.clientHeight) return;
    if (!best || Math.abs(off) < Math.abs(best.off)) best = { line, off };
  };
  for (const { s, start } of readingSections(renderer)) {
    if (!isContentSection(s) || !s.shown) continue;
    consider(start, readingBlockEl(s));
    if (isList(s)) {
      for (const li of s.el.querySelectorAll('li[data-line]')) {
        const dl = parseInt(li.getAttribute('data-line'));
        if (dl > 0) consider(start + dl, li);
      }
    }
  }
  return best;
}

// Find the element for a source line in Reading view (renders its section if needed).
function readingElForLine(renderer, line) {
  for (const { s, start } of readingSections(renderer)) {
    if (line < start || line >= start + s.lines) continue;
    if (!isContentSection(s)) return null;
    if (!s.shown || !s.el.isConnected) renderer.applyScroll(line);
    if (line === start) return readingBlockEl(s);
    if (isList(s)) return s.el.querySelector(`li[data-line="${line - start}"]`);
    return null;
  }
  return null;
}

// ---------- Edit view (CodeMirror) helpers ----------

function getCM(view) {
  return view.editMode?.cm || view.editor?.cm || null;
}

function editTextTop(el) {
  const r = el.getBoundingClientRect();
  // The padding-top of a line is the gap above it (e.g. under a heading), not content.
  // For a code fence line the code box starts after the padding too.
  if (el.classList.contains('cm-line')) {
    return r.top + parseFloat(getComputedStyle(el).paddingTop || '0');
  }
  const inner = el.querySelector('.callout');
  return inner ? inner.getBoundingClientRect().top : r.top;
}

// Rendered direct children of contentDOM with the 0-based line they start at.
function editBlocks(cm) {
  const out = [];
  for (const el of cm.contentDOM.children) {
    let pos;
    try { pos = cm.posAtDOM(el, 0); } catch (e) { continue; }
    if (pos == null) continue;
    out.push({ el, line: cm.state.doc.lineAt(pos).number - 1 });
  }
  return out;
}

function editAnchor(view) {
  const cm = getCM(view);
  if (!cm) return null;
  const sc = cm.scrollDOM;
  if (sc.scrollTop <= 1) return { top: true };
  const vpTop = sc.getBoundingClientRect().top;
  let { set, lists } = readingStartLines(view.previewMode.renderer);
  if (set.size === 0) {
    // Reading view has not rendered this note yet (first switch after opening it).
    // Use the block starts from Obsidian's metadata cache instead: the same blocks.
    const cache = view.app.metadataCache.getFileCache(view.file);
    for (const s of cache?.sections ?? []) {
      if (s.type === 'yaml') continue;
      set.add(s.position.start.line);
      if (s.type === 'list') lists.push([s.position.start.line, s.position.end.line + 1]);
    }
  }
  const inList = l => lists.some(([a, b]) => l >= a && l < b);
  let best = null;
  for (const { el, line } of editBlocks(cm)) {
    if (!set.has(line) && !inList(line)) continue;
    if (!visibleRect(el)) continue;
    const off = editTextTop(el) - vpTop;
    if (off < -sc.clientHeight || off > sc.clientHeight) continue;
    if (!best || Math.abs(off) < Math.abs(best.off)) best = { line, off };
  }
  return best;
}

// ---------- Blank lines ----------
// Edit mode shows every blank line (1 L high). Reading mode drops them, and the theme CSS
// guesses the gap from the block types only. Obsidian keeps the blank lines after a block
// inside that block's section, so mark each section with the number of blank lines after it.
// styles.css turns that into a bottom margin of n * L.

function tagBlank(el, n) {
  if (n > 0) {
    el.classList.add('msa-blank-after');
    el.style.setProperty('--msa-blank', String(n));
  } else if (el.classList.contains('msa-blank-after')) {
    el.classList.remove('msa-blank-after');
    el.style.removeProperty('--msa-blank');
  }
}

// Blank lines directly after `lineEnd`. 0 if the blank lines run to the end of the note.
function blankAfter(lines, lineEnd) {
  let n = 0;
  for (let i = lineEnd + 1; i < lines.length; i++) {
    if (lines[i].trim() === '') n++;
    else return n;
  }
  return 0;
}

// Tag all sections of a Reading view from the current text (fixes stale tags after edits).
function tagAllSections(view) {
  const renderer = view.previewMode?.renderer;
  if (!renderer || typeof renderer.text !== 'string') return;
  const lines = renderer.text.split('\n');
  for (const { s, start } of readingSections(renderer)) {
    if (!s.el || s.lines <= 0) continue;
    let end = start + s.lines - 1;                       // last line of the section (with blanks)
    while (end >= start && (lines[end] ?? '').trim() === '') end--;
    tagBlank(s.el, end < start ? 0 : blankAfter(lines, end));
  }
}

// ---------- Restore ----------

function restoreReading(view, anchor) {
  const renderer = view.previewMode.renderer;
  const pv = renderer.previewEl;
  if (anchor.top) { pv.scrollTop = 0; return pv.scrollTop; }
  const el = readingElForLine(renderer, anchor.line);
  const r = visibleRect(el);
  if (!r) return null;
  const off = r.top - pv.getBoundingClientRect().top;
  pv.scrollTop += off - anchor.off;
  return pv.scrollTop;
}

function restoreEdit(view, anchor) {
  const cm = getCM(view);
  if (!cm) return null;
  const sc = cm.scrollDOM;
  if (anchor.top) { sc.scrollTop = 0; return sc.scrollTop; }
  const hit = editBlocks(cm).find(b => b.line === anchor.line && visibleRect(b.el));
  if (!hit) {
    // Not rendered yet: jump close using CodeMirror's height map, the next retry refines it.
    const docLine = cm.state.doc.line(Math.min(anchor.line + 1, cm.state.doc.lines));
    const block = cm.lineBlockAt(docLine.from);
    const contentOffset = cm.contentDOM.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
    sc.scrollTop = block.top + contentOffset - anchor.off;
    return null;
  }
  const off = editTextTop(hit.el) - sc.getBoundingClientRect().top;
  sc.scrollTop += off - anchor.off;
  return sc.scrollTop;
}

module.exports = class ModeSwitchAnchor extends Plugin {
  onload() {
    // Tag sections when Reading view renders them (note opened in Reading view, or edited).
    this.registerMarkdownPostProcessor((el, ctx) => {
      const info = ctx.getSectionInfo?.(el);
      if (!info || typeof info.text !== 'string') return;
      tagBlank(el, blankAfter(info.text.split('\n'), info.lineEnd));
    });

    const proto = MarkdownView.prototype;
    const orig = proto.setMode;
    this.restoreProto = () => { proto.setMode = orig; };

    proto.setMode = async function (mode, ...args) {
      const from = this.getMode?.();
      const to = mode?.type === 'preview' ? 'preview' : mode?.type === 'source' ? 'source' : null;
      if (!from || !to || from === to || !this.previewMode) return orig.call(this, mode, ...args);

      let anchor = null;
      try {
        anchor = from === 'source' ? editAnchor(this) : readingAnchor(this);
        // Cause B: refresh the stored line so Obsidian's own first placement is not stale.
        const live = this.currentMode?.getScroll?.();
        if (typeof live === 'number' && !isNaN(live)) this.scroll = live;
      } catch (e) {
        console.error('[mode-switch-anchor] anchor', e);
      }

      const res = await orig.call(this, mode, ...args);
      if (to === 'preview') {
        try { tagAllSections(this); } catch (e) { console.error('[mode-switch-anchor] blank tags', e); }
      }
      if (!anchor) return res;

      // Re-apply a few times: Obsidian applies its own scroll again after rendering.
      // Stop as soon as the user scrolls or types.
      let cancelled = false;
      const cancel = () => { cancelled = true; };
      const box = this.containerEl;
      const evs = ['wheel', 'keydown', 'mousedown', 'touchstart'];
      evs.forEach(e => box.addEventListener(e, cancel, { capture: true, once: true }));
      const run = () => {
        if (cancelled || this.getMode() !== to) return;
        try { to === 'preview' ? restoreReading(this, anchor) : restoreEdit(this, anchor); }
        catch (e) { console.error('[mode-switch-anchor] restore', e); }
      };
      run();
      for (const ms of RETRY_MS) setTimeout(ms === 16 ? () => requestAnimationFrame(run) : run, ms);
      // Obsidian can scroll again later (first render of a note takes longer).
      // Until the window closes, correct any scroll the user did not cause.
      const scroller = to === 'preview' ? this.previewMode.renderer.previewEl : getCM(this)?.scrollDOM;
      let queued = false;
      const onScroll = () => {
        if (queued || cancelled) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; run(); });
      };
      scroller?.addEventListener('scroll', onScroll, { passive: true });
      setTimeout(() => {
        scroller?.removeEventListener('scroll', onScroll);
        evs.forEach(e => box.removeEventListener(e, cancel, { capture: true }));
        if (cancelled || this.getMode() !== to) return;
        // Cause B: clear the flag that makes Obsidian ignore the next real scroll event.
        if (to === 'source' && this.editMode) this.editMode.isScrolling = false;
        this.syncScroll?.();
      }, GUARD_MS);
      return res;
    };
  }

  onunload() {
    this.restoreProto?.();
  }
};
