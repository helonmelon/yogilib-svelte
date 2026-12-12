<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { afterNavigate, goto, invalidateAll } from '$app/navigation';
  import { t, locale } from '$lib/i18n';
  import { api, send, assetURL } from '$lib/client/api';
  import {
    canDelete,
    type ArchiveDocument,
    type Note,
    type Revision,
    type Progress,
  } from '$lib/types';
  import {
    addNote,
    deleteNote,
    localNotes,
    cacheNotes,
    sync,
    cachedProgress,
    saveProgress,
    acceptProgress,
  } from '$lib/client/offline';
  import ConfirmDialog from './ConfirmDialog.svelte';
  let { data } = $props();
  const doc = $derived(data.doc as ArchiveDocument);
  const user = $derived(data.session.user);
  let body = $state<HTMLElement>();
  let toc = $state<{ id: string; text: string; level: string }[]>([]),
    message = $state(''),
    busy = $state(false),
    size = $state(21),
    spacing = $state(1.9),
    width = $state('800px'),
    split = $state(false),
    query = $state(''),
    found = $state(0),
    active = $state(0),
    quote = $state(''),
    note = $state(''),
    notes = $state<Note[]>([]),
    history = $state<Revision[]>([]),
    historyOpen = $state(false),
    historyLoading = $state(false),
    historyLoaded = $state(false),
    restoreTarget = $state<Revision | null>(null),
    restoring = $state(false),
    previewId = $state(''),
    progress = $state<Progress>({ position: 0, version: 0 }),
    conflict = $state<Progress | null>(null);
  let confirmDelete = $state(false), deleting = $state(false);
  // Closed in server HTML so phones don't start with a long contents list;
  // opened on wider screens after mount, where it sits in a sidebar.
  let tocOpen = $state(false),
    currentId = $state('');
  // Tablets and phones get the reading tools as a sheet behind a floating
  // button (matches the 1050px breakpoint in app.css).
  let toolsOpen = $state(false),
    sheet = $state<HTMLElement>(),
    fab = $state<HTMLButtonElement>();
  const sheetMode = () => matchMedia('(max-width: 1050px)').matches;
  function openTools() {
    toolsOpen = true;
    tick().then(() => sheet?.querySelector<HTMLElement>('.sheet-close')?.focus());
  }
  function closeTools() {
    if (!toolsOpen) return;
    toolsOpen = false;
    fab?.focus({ preventScroll: true });
  }
  function clearFind() {
    query = '';
    find();
  }
  const readingMinutes = $derived(
    Math.max(1, Math.round((doc.body_text || '').split(/\s+/).filter(Boolean).length / 200)),
  );
  const widths = [
    { value: '640px', label: 'Narrow' },
    { value: '800px', label: 'Comfortable' },
    { value: '100%', label: 'Wide' },
  ];
  let matches: Range[] = [];
  // Stored codes ("ne-en", "mixed") read as plain language names.
  const languageNames: Record<string, string> = {
    en: 'English',
    ne: 'Nepali',
    sa: 'Sanskrit',
    hi: 'Hindi',
    mixed: 'Mixed',
    other: 'Other',
  };
  const languageLabel = (code: string) =>
    (code || '')
      .split(/[-+,\s]+/)
      .filter(Boolean)
      .map((part) => (languageNames[part.toLowerCase()] ? $t(languageNames[part.toLowerCase()]) : part))
      .join(' + ');
  const scriptLabel = (script: string) =>
    script.toLowerCase() === 'mixed' ? $t('Mixed script') : script;
  function status(e: unknown) {
    message = e instanceof Error ? e.message : String(e);
  }
  function prepare(node: HTMLElement, _html: string) {
    let remove = () => {};
    function setup() {
      toc = [];
      const counts = new Map<string, number>();
      node.querySelectorAll('h1,h2,h3,h4,p,li').forEach((el) => {
        const text = el.textContent?.trim() || '';
        if (!text) return;
        let hash = 2166136261;
        for (const ch of text)
          hash = Math.imul(hash ^ (ch.codePointAt(0) || 0), 16777619);
        const base = 'passage-' + (hash >>> 0).toString(36),
          n = (counts.get(base) || 0) + 1;
        counts.set(base, n);
        if (!el.id) el.id = base + (n > 1 ? '-' + n : '');
        if (/^H/.test(el.tagName))
          toc.push({ id: el.id, text, level: el.tagName });
        const a = document.createElement('a');
        a.className = 'passage-link';
        a.href = '#' + el.id;
        a.textContent = '¶';
        a.setAttribute('aria-label', 'Copy link to this passage');
        a.onclick = async (e) => {
          e.preventDefault();
          const url = new URL(location.href);
          url.hash = el.id;
          window.history.replaceState(null, '', url);
          try {
            await navigator.clipboard.writeText(url.href);
            message = 'Passage link copied.';
          } catch {
            message = 'Copy the passage link from your address bar.';
          }
        };
        el.append(a);
      });
      toc = [...toc];
      if (location.hash) {
        try {
          document
            .getElementById(decodeURIComponent(location.hash.slice(1)))
            ?.scrollIntoView();
        } catch {}
      }
    }
    setup();
    return {
      update() {
        node.querySelectorAll('.passage-link').forEach((x) => x.remove());
        setup();
      },
      destroy() {
        remove();
      },
    };
  }
  function ranges(text: string) {
    if (!body || !text) return [];
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.parentElement?.closest('.passage-link')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    let full = '',
      n;
    const nodes: { node: Text; start: number }[] = [];
    while ((n = walk.nextNode())) {
      nodes.push({ node: n as Text, start: full.length });
      full += n.textContent;
    }
    const result: Range[] = [];
    let index = 0;
    const haystack = full.toLocaleLowerCase(),
      needle = text.toLocaleLowerCase();
    while (
      (index = haystack.indexOf(needle, index)) !== -1 &&
      result.length < 1000
    ) {
      const start = nodes.find((x) => x.start + x.node.length > index),
        end = nodes.find((x) => x.start + x.node.length >= index + text.length);
      if (start && end) {
        const r = new Range();
        r.setStart(start.node, index - start.start);
        r.setEnd(end.node, index + text.length - end.start);
        result.push(r);
      }
      index += Math.max(1, text.length);
    }
    return result;
  }
  function focus(delta = 0) {
    if (!matches.length) return;
    active = (active + delta + matches.length) % matches.length;
    matches[active].startContainer.parentElement?.scrollIntoView({
      block: 'center',
      behavior: 'smooth',
    });
    const css = CSS as any;
    if ((window as any).Highlight && css.highlights)
      css.highlights.set(
        'yogilib-active',
        new (window as any).Highlight(matches[active]),
      );
    else {
      const s = getSelection();
      s?.removeAllRanges();
      s?.addRange(matches[active]);
    }
  }
  function find() {
    matches = ranges(query);
    found = matches.length;
    active = 0;
    const css = CSS as any;
    if ((window as any).Highlight && css.highlights) {
      css.highlights.delete('yogilib-active');
      css.highlights.set(
        'yogilib-search',
        new (window as any).Highlight(...matches),
      );
    }
    focus();
  }
  function paintNotes() {
    const css = CSS as any;
    if ((window as any).Highlight && css.highlights)
      css.highlights.set(
        'yogilib-notes',
        new (window as any).Highlight(...notes.flatMap((n) => ranges(n.quote))),
      );
  }
  async function refreshNotes() {
    if (!user) return;
    try {
      const list = await api<Note[]>(`documents/${doc.id}/notes`);
      await cacheNotes(user.id, doc.id, list);
    } catch {}
    notes = await localNotes(user.id, doc.id);
    await tick();
    paintNotes();
  }
  async function saveNote() {
    if (!user || !quote.trim()) return;
    busy = true;
    try {
      await addNote(user.id, doc.id, quote, note);
      note = '';
      quote = '';
      getSelection()?.removeAllRanges();
      message = 'Saved on this device. Syncing when connected.';
      await refreshNotes();
      try {
        await sync(user.id);
        await refreshNotes();
        message = 'Saved privately to your account.';
      } catch {}
    } catch (e) {
      status(e);
    } finally {
      busy = false;
    }
  }
  async function removeNote(n: Note) {
    if (!user) return;
    try {
      await deleteNote(user.id, doc.id, n);
      notes = await localNotes(user.id, doc.id);
      await sync(user.id);
      await refreshNotes();
    } catch (e) {
      status(e);
    }
  }
  async function remove() {
    confirmDelete = true;
  }
  async function confirmRemove() {
    confirmDelete = false;
    deleting = true;
    try {
      await api(`documents/${doc.id}`, { method: 'DELETE' });
      await goto('/');
    } catch (e) {
      status(e);
    } finally {
      deleting = false;
    }
  }
  async function fetchHistory() {
    historyLoading = !historyLoaded;
    try {
      history = await api(`documents/${doc.id}/revisions`);
      historyLoaded = true;
    } catch (e) {
      status(e);
    } finally {
      historyLoading = false;
    }
  }
  function loadHistory() {
    historyOpen = !historyOpen;
    if (historyOpen) fetchHistory();
  }
  // Which parts of a saved version differ from what readers see now, so an
  // admin can tell what restoring it would change before opening it.
  const compared: [string, (keyof ArchiveDocument)[]][] = [
    ['Title:', ['title']],
    ['Nepali title', ['title_np']],
    ['Category:', ['category']],
    ['Description', ['description']],
    ['Text', ['body_text']],
    ['Author', ['orig_author', 'orig_author_np']],
    ['Original date', ['orig_year', 'orig_month', 'orig_day']],
    ['Language', ['lang', 'script']],
  ];
  // Spacing-only differences (e.g. re-saved HTML) don't count as a change.
  const squash = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const wordsIn = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
  function differences(old: ArchiveDocument) {
    const fields = compared
      .filter(([, keys]) => keys.some((k) => squash(old[k]) !== squash(doc[k])))
      .map(([label]) => label);
    return { fields, words: wordsIn(old.body_text || '') - wordsIn(doc.body_text || '') };
  }
  const tag = () => ($locale === 'ne' ? 'ne-NP' : 'en-GB');
  function savedOn(value: string) {
    const d = new Date(value);
    return isNaN(+d)
      ? value
      : d.toLocaleString(tag(), { dateStyle: 'medium', timeStyle: 'short' });
  }
  function ago(value: string) {
    const seconds = (new Date(value).getTime() - Date.now()) / 1000;
    if (!isFinite(seconds)) return '';
    const steps: [Intl.RelativeTimeFormatUnit, number][] = [
      ['year', 31536000],
      ['month', 2592000],
      ['week', 604800],
      ['day', 86400],
      ['hour', 3600],
      ['minute', 60],
    ];
    const rtf = new Intl.RelativeTimeFormat(tag(), { numeric: 'auto' });
    for (const [unit, size] of steps)
      if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
    return rtf.format(0, 'minute');
  }
  async function confirmRestore() {
    if (!restoreTarget) return;
    restoring = true;
    try {
      await send(`documents/${doc.id}/revisions/${restoreTarget.id}`, {
        version: doc.version,
      });
      await invalidateAll();
      await fetchHistory();
      message = 'Version restored. The previous text is saved in history.';
      restoreTarget = null;
    } catch (e) {
      status(e);
      restoreTarget = null;
    } finally {
      restoring = false;
    }
  }
  function remember() {
    try {
      localStorage.setItem(
        'yogilib-reader-v2',
        JSON.stringify({ size, spacing, width }),
      );
    } catch {}
  }
  async function position() {
    if (!user) return;
    const top = (body?.getBoundingClientRect().top || 0) + window.scrollY;
    const total = Math.max(1, (body?.scrollHeight || 0) - window.innerHeight);
    progress = {
      ...progress,
      position: Math.max(0, Math.min(1, (window.scrollY - top) / total)),
    };
    await saveProgress(user.id, doc.id, progress);
    message = 'Reading position saved on this device.';
    try {
      const conflicts = await sync(user.id);
      if (conflicts.includes(doc.id))
        conflict = await api(`documents/${doc.id}/progress`);
      else progress = await cachedProgress(user.id, doc.id);
    } catch {}
  }
  function resume() {
    if (body)
      window.scrollTo({
        top:
          body.getBoundingClientRect().top +
          window.scrollY +
          progress.position *
            Math.max(1, body.scrollHeight - window.innerHeight),
        behavior: 'smooth',
      });
  }
  async function resolvePosition(keep: boolean) {
    if (!user || !conflict) return;
    try {
      if (keep) {
        progress = { position: progress.position, version: conflict.version };
        await saveProgress(user.id, doc.id, progress);
        await sync(user.id);
      } else {
        progress = conflict;
        await acceptProgress(user.id, doc.id, progress);
        resume();
      }
      conflict = null;
    } catch (e) {
      status(e);
    }
  }
  // Arriving from search results: jump to the first match once the router
  // has finished its own scroll handling.
  afterNavigate(({ to }) => {
    const fromSearch = to?.url.searchParams.get('find')?.trim();
    if (!fromSearch) return;
    query = fromSearch.slice(0, 200);
    tick().then(find);
  });
  onMount(() => {
    let alive = true;
    try {
      const prefs = JSON.parse(
        localStorage.getItem('yogilib-reader-v2') || '{}',
      );
      size = Number(prefs.size) || 21;
      spacing = Number(prefs.spacing) || 1.9;
      width = prefs.width || '800px';
    } catch {}
    tocOpen = matchMedia('(min-width: 701px)').matches;
    const spy = new IntersectionObserver(
      (entries) => {
        for (const e of entries)
          if (e.isIntersecting) currentId = (e.target as HTMLElement).id;
      },
      { rootMargin: '-15% 0px -75% 0px' },
    );
    tick().then(() =>
      body
        ?.querySelectorAll('h1[id],h2[id],h3[id],h4[id]')
        .forEach((h) => spy.observe(h)),
    );
    refreshNotes();
    if (user)
      cachedProgress(user.id, doc.id)
        .then((p) => {
          if (alive) progress = p;
          return api<Progress>(`documents/${doc.id}/progress`);
        })
        .then((p) => {
          if (alive && progress.version === 0 && progress.position === 0)
            progress = p;
        })
        .catch(() => {});
    const selection = () => {
      const s = getSelection();
      if (
        s?.rangeCount &&
        body?.contains(s.anchorNode) &&
        body.contains(s.focusNode)
      ) {
        const f = s.getRangeAt(0).cloneContents();
        f.querySelectorAll('.passage-link').forEach((e) => e.remove());
        const text = f.textContent?.trim();
        if (text) quote = text.slice(0, 10000);
      }
    };
    document.addEventListener('selectionchange', selection);
    return () => {
      alive = false;
      spy.disconnect();
      document.removeEventListener('selectionchange', selection);
      const css = CSS as any;
      for (const key of ['yogilib-search', 'yogilib-active', 'yogilib-notes'])
        css.highlights?.delete(key);
    };
  });
</script>

<svelte:head
  ><title>{doc.title} · Yogilib</title><meta
    name="description"
    content={doc.description}
  /></svelte:head
>
<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && toolsOpen) closeTools();
  }}
/>
<div class="reader-grid" style={`--measure:${width}`}>
  <a class="back-link" href="/"
    ><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"
      ><path d="M19 12H5m6-6-6 6 6 6" /></svg
    >{$t('Archive')}</a
  >
  <header class="reader-head">
    <div class="reader-meta">
      <span class="tag">{$t(doc.category)}</span>
      <span class="reader-lang"
        ><svg viewBox="0 0 24 24" aria-hidden="true"
          ><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg
        >{languageLabel(doc.lang)}{#if doc.script}<span class="reader-script"
            >· {scriptLabel(doc.script)}</span
          >{/if}</span
      >{#if data.fromDownload}<span class="tag">{$t('Offline')}</span>{/if}
      {#if user?.role === 'admin' || canDelete(user, doc)}<span class="reader-actions"
          >{#if user?.role === 'admin'}<a
              class="button reader-action"
              href={`/document/${doc.id}/edit`}
              aria-label={$t('Edit document')}
              ><svg viewBox="0 0 24 24" aria-hidden="true"
                ><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4ZM13.5 6.5l4 4" /></svg
              ><span>{$t('Edit')}</span></a
            >{/if}{#if canDelete(user, doc)}<button
              class="danger reader-action"
              onclick={remove}
              aria-label={$t('Delete document')}
              ><svg viewBox="0 0 24 24" aria-hidden="true"
                ><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg
              ><span>{$t('Delete')}</span></button
            >{/if}</span
        >{/if}
    </div>
    <h1 class="document-title">{doc.title_np || doc.title}</h1>
    {#if doc.title_np}<p class="document-subtitle">{doc.title}</p>{/if}
    <ul class="byline">
      {#if doc.orig_author_np || doc.orig_author}<li>
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg
          ><span class="sr-only">{$t('Author')}:</span>{doc.orig_author_np || doc.orig_author}
        </li>{/if}{#if doc.orig_year}<li>
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></svg
          ><span class="sr-only">{$t('Original date')}:</span>{[doc.orig_year, doc.orig_month, doc.orig_day]
            .filter(Boolean)
            .join('-')}
        </li>{/if}<li>
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15ZM4 20.5A2.5 2.5 0 0 0 6.5 23H20" /></svg
        >{readingMinutes} {$t('min read')}
      </li>
    </ul>
    {#if doc.description}<p class="description">{doc.description}</p>{/if}
  </header>
  <aside class="contents">
    <details bind:open={tocOpen}>
      <summary>{$t('Table of contents')}</summary>
      <nav aria-label={$t('Table of contents')}>
        {#each toc as h}<a
            class:sub={h.level === 'H3' || h.level === 'H4'}
            class:current={h.id === currentId}
            aria-current={h.id === currentId ? 'location' : undefined}
            href={'#' + h.id}
            onclick={() => {
              if (!matchMedia('(min-width: 701px)').matches) tocOpen = false;
            }}>{h.text}</a
          >{/each}
      </nav>
    </details>
  </aside>
  <section class="reader-main">
    <div class="reading-progress" aria-hidden="true"></div>
    <div class="download-bar">
      {#if doc.file_path}<a
          href={assetURL(doc.file_path)}
          target="_blank"
          rel="noopener">{$t('View original')}</a
        >{/if}{#if user}<button onclick={position}
          >{$t('Save reading position')}</button
        >{#if progress.position > 0}<button onclick={resume}
            >{$t('Resume reading')}</button
          >{/if}{/if}
    </div>
    <div role="status" class="reader-status">{$t(message)}</div>
    {#if conflict}<div class="notice">
        <p>{$t('Reading position conflict')}</p>
        <button onclick={() => resolvePosition(true)}
          >{$t('Keep this device position')}</button
        ><button onclick={() => resolvePosition(false)}
          >{$t('Use synced position')}</button
        >
      </div>{/if}
    <div class:split class="reading-columns">
      <article
        bind:this={body}
        use:prepare={doc.body_html}
        class="document-body"
        style={`font-size:${size}px;line-height:${spacing};max-width:${width}`}
        lang={doc.lang.startsWith('ne')
          ? 'ne'
          : doc.lang.startsWith('sa')
            ? 'sa'
            : 'en'}
      >
        {@html doc.body_html}
</article>
<ConfirmDialog
  open={confirmDelete}
  title="Delete document?"
  message="This document will be permanently deleted. This cannot be undone."
  busy={deleting}
  onconfirm={confirmRemove}
  oncancel={() => (confirmDelete = false)}
/>
<ConfirmDialog
  open={!!restoreTarget}
  tone="restore"
  title="Restore this version?"
  message="The current version will be saved in history first, so you can switch back at any time."
  confirmLabel="Restore"
  busyLabel="Restoring…"
  busy={restoring}
  onconfirm={confirmRestore}
  oncancel={() => (restoreTarget = null)}
/>
      {#if doc.file_path}<div class="original">
          {#if /\.(png|jpe?g|webp)$/i.test(doc.file_path)}<img
              src={assetURL(doc.file_path)}
              alt="Original document scan"
            />{:else}<object
              type="application/pdf"
              data={assetURL(doc.file_path)}
              aria-label="Original document"
              ><a href={assetURL(doc.file_path)}
                >{$t('View original')}</a
              ></object
            >{/if}
        </div>{/if}
    </div>
    <section class="notes" aria-labelledby="notes-title">
      <header class="notes-head">
        <h2 id="notes-title">{$t('Private notes')}</h2>
        {#if user && notes.length}<span class="count">{notes.length}</span>{/if}
        {#if user}<span class="notes-private"
          ><svg viewBox="0 0 24 24" aria-hidden="true"
            ><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg
          >{$t('Only you can see these')}</span
          >{/if}
      </header>
      {#if user}<div class="note-composer" class:ready={!!quote.trim()}>
          <label class="composer-label" for="note-quote">{$t('Selected passage')}</label>
          <div class="composer-quote">
            <textarea
              id="note-quote"
              bind:value={quote}
              maxlength="10000"
              rows="2"
              placeholder={$t('Select a passage in the text to highlight it or add a note.')}
            ></textarea>{#if quote.trim()}<button
                type="button"
                class="quiet composer-clear"
                aria-label={$t('Clear selection')}
                onclick={() => {
                  quote = '';
                  getSelection()?.removeAllRanges();
                }}
                ><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg
                ></button
              >{/if}
          </div>
          {#if quote.trim()}<div class="composer-more">
              <label class="sr-only" for="note-text">{$t('Add an optional note')}</label>
              <textarea
                id="note-text"
                bind:value={note}
                maxlength="5000"
                rows="2"
                placeholder={$t('Add an optional note')}
              ></textarea>
              <div class="composer-actions">
                <button class="primary" disabled={busy} onclick={saveNote}
                  ><svg viewBox="0 0 24 24" aria-hidden="true"
                    ><path d="M6 4h12v17l-6-4-6 4V4Z" /></svg
                  >{$t(note.trim() ? 'Save note' : 'Save highlight')}</button
                >
              </div>
            </div>{/if}
        </div>
        {#if notes.length}<ul class="note-list">
            {#each notes as n (n.id || n.client_key || n.quote)}<li class="note-card">
                <blockquote>{n.quote}</blockquote>
                {#if n.note}<p class="note-text">{n.note}</p>{:else}<span class="note-kind"
                    >{$t('Highlight')}</span
                  >{/if}
                <div class="note-actions">
                  <button
                    class="quiet"
                    onclick={() => {
                      query = n.quote;
                      find();
                    }}
                    ><svg viewBox="0 0 24 24" aria-hidden="true"
                      ><circle cx="11" cy="11" r="6" /><path d="m20 20-4.2-4.2" /></svg
                    >{$t('Find passage')}</button
                  ><button class="quiet danger" onclick={() => removeNote(n)}
                    ><svg viewBox="0 0 24 24" aria-hidden="true"
                      ><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg
                    >{$t('Delete')}</button
                  >
                </div>
              </li>{/each}
          </ul>{:else}<p class="notes-empty">{$t('No notes on this work yet.')}</p>{/if}
      {:else}<div class="notes-signin">
          <span class="notes-signin-icon" aria-hidden="true"
            ><svg viewBox="0 0 24 24"><path d="M6 4h12v17l-6-4-6 4V4Z" /></svg></span
          >
          <div>
            <strong>{$t('Keep private notes and highlights')}</strong>
            <p>{$t('Sign in to keep private notes and pick up where you left off.')}</p>
          </div>
          <a class="button primary" href="/login">{$t('Sign in')}</a>
        </div>{/if}
    </section>
    {#if user?.role === 'admin'}<section class="revisions">
        <button
          class="revisions-toggle"
          onclick={loadHistory}
          aria-expanded={historyOpen}
          aria-controls="revision-panel"
        >
          <span class="revisions-icon" aria-hidden="true"
            ><svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2" /></svg></span
          >
          <span class="revisions-label">
            <strong>{$t('Revision history')}</strong>
            <small>{$t('A copy is saved each time this document is edited.')}</small>
          </span>
          {#if historyLoaded}<span class="count">{history.length}</span>{/if}
          <svg class="revisions-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
        {#if historyOpen}<div id="revision-panel" class="revision-panel">
            {#if historyLoading}<p class="revision-note">{$t('Loading…')}</p>
            {:else if !history.length}<p class="revision-note">
                {$t('No previous versions yet.')}
              </p>
            {:else}<ol class="revision-timeline">
                <li class="revision-item is-current">
                  <span class="revision-dot" aria-hidden="true"></span>
                  <div class="revision-card">
                    <div class="revision-meta">
                      <strong>{$t('Current version')}</strong>
                      <span class="revision-live">{$t('Live')}</span>
                    </div>
                    <p class="revision-sub">
                      {wordsIn(doc.body_text || '').toLocaleString(tag())}
                      {$t('words')}
                    </p>
                  </div>
                </li>
                {#each history as r (r.id)}
                  {@const diff = differences(r.snapshot)}
                  <li class="revision-item">
                    <span class="revision-dot" aria-hidden="true"></span>
                    <div class="revision-card">
                      <div class="revision-meta">
                        <time datetime={r.created_at}>{savedOn(r.created_at)}</time>
                        <span class="revision-ago">{ago(r.created_at)}</span>
                      </div>
                      <p class="revision-title">{r.snapshot.title}</p>
                      {#if diff.fields.length}<div class="revision-diff">
                          <span class="revision-diff-label">{$t('Differs in')}</span>
                          <ul>
                            {#each diff.fields as f}<li>{$t(f).replace(/:$/, '')}</li>{/each}
                          </ul>
                          {#if diff.words}<span
                              class="revision-words"
                              class:less={diff.words < 0}
                              title={$t('Compared with the current version')}
                              >{diff.words > 0 ? '+' : '−'}{Math.abs(diff.words).toLocaleString(tag())}
                              {$t('words')}</span
                            >{/if}
                        </div>
                      {:else}<p class="revision-sub">{$t('Same as the current version')}</p>{/if}
                      <div class="revision-actions">
                        <button
                          class="quiet"
                          aria-expanded={previewId === r.id}
                          aria-controls={`revision-text-${r.id}`}
                          onclick={() => (previewId = previewId === r.id ? '' : r.id)}
                          ><svg viewBox="0 0 24 24" aria-hidden="true"
                            ><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg
                          >{$t(previewId === r.id ? 'Hide text' : 'Preview text')}</button
                        >
                        <button
                          class="quiet revision-restore"
                          disabled={!diff.fields.length}
                          onclick={() => (restoreTarget = r)}
                          ><svg viewBox="0 0 24 24" aria-hidden="true"
                            ><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" /></svg
                          >{$t('Restore this version')}</button
                        >
                      </div>
                      {#if previewId === r.id}<p class="revision-text" id={`revision-text-${r.id}`}
                          >{(r.snapshot.body_text || '').trim()}</p
                        >{/if}
                    </div>
                  </li>
                {/each}
              </ol>{/if}
          </div>{/if}
      </section>{/if}
  </section>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (Escape and the close button cover keyboard users) -->
  {#if toolsOpen}<div
      class="tools-backdrop"
      aria-hidden="true"
      onclick={closeTools}
    ></div>{/if}
  <aside
    id="reader-tools"
    class="reader-tools"
    class:open={toolsOpen}
    aria-label={$t('Reading tools')}
    bind:this={sheet}
  >
    <div class="sheet-head">
      <span class="sheet-grip" aria-hidden="true"></span>
      <strong>{$t('Reading tools')}</strong>
      <button
        type="button"
        class="icon-button sheet-close"
        aria-label={$t('Close')}
        onclick={closeTools}
        ><svg viewBox="0 0 24 24" aria-hidden="true"
          ><path d="M6 6l12 12M18 6 6 18" /></svg
        ></button
      >
    </div>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        find();
        // In sheet mode, step aside so the first match is visible; the
        // floating find bar keeps next/previous within reach.
        if (found && sheetMode()) closeTools();
      }}
    >
      <label for="find-in-document">{$t('Find in document')}</label>
      <div class="find-row">
        <input
          id="find-in-document"
          type="search"
          bind:value={query}
          maxlength="200"
        /><button class="sr-only">{$t('Find')}</button><button
          type="button"
          class="icon-button"
          aria-label="Previous match"
          onclick={() => focus(-1)}>↑</button
        ><button
          type="button"
          class="icon-button"
          aria-label="Next match"
          onclick={() => focus(1)}>↓</button
        >
      </div>
      <output aria-live="polite"
        >{found ? `${active + 1} / ${found}` : ''}</output
      >
    </form>
    <h2>{$t('Reading tools')}</h2>
    <label
      ><span class="tool-label"
        >{$t('Font size')}<output>{size}px</output></span
      ><input
        type="range"
        min="16"
        max="36"
        style={`--fill:${((size - 16) / 20) * 100}%`}
        bind:value={size}
        oninput={remember}
      /></label
    ><label
      ><span class="tool-label"
        >{$t('Line spacing')}<output>{Number(spacing).toFixed(1)}</output></span
      ><input
        type="range"
        min="1.4"
        max="2.6"
        step="0.1"
        style={`--fill:${((spacing - 1.4) / 1.2) * 100}%`}
        bind:value={spacing}
        oninput={remember}
      /></label
    ><div class="tool-group" role="group" aria-labelledby="page-width-label">
      <span class="tool-label" id="page-width-label">{$t('Page width')}</span>
      <div class="segmented">
        {#each widths as w}<button
            type="button"
            aria-pressed={width === w.value}
            onclick={() => {
              width = w.value;
              remember();
            }}>{$t(w.label)}</button
          >{/each}
      </div>
    </div>{#if doc.file_path}<button
        aria-pressed={split}
        onclick={() => (split = !split)}
        >{$t('Original + transcription')}</button
      >{/if}
  </aside>
  <div class="reader-fab" class:hidden={toolsOpen}>
    {#if found}<div class="find-pill" role="group" aria-label={$t('Find in document')}>
        <button
          type="button"
          aria-label="Previous match"
          onclick={() => focus(-1)}
          ><svg viewBox="0 0 24 24" aria-hidden="true"
            ><path d="m6 15 6-6 6 6" /></svg
          ></button
        ><output aria-live="polite">{active + 1} / {found}</output><button
          type="button"
          aria-label="Next match"
          onclick={() => focus(1)}
          ><svg viewBox="0 0 24 24" aria-hidden="true"
            ><path d="m6 9 6 6 6-6" /></svg
          ></button
        ><button
          type="button"
          aria-label={$t('Clear search')}
          onclick={clearFind}
          ><svg viewBox="0 0 24 24" aria-hidden="true"
            ><path d="M6 6l12 12M18 6 6 18" /></svg
          ></button
        >
      </div>{/if}
    <button
      type="button"
      class="tools-fab"
      aria-label={$t('Reading tools')}
      aria-controls="reader-tools"
      aria-expanded={toolsOpen}
      bind:this={fab}
      onclick={openTools}><span aria-hidden="true">Aa</span></button
    >
  </div>
</div>
