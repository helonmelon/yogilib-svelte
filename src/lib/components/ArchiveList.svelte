<script lang="ts">
  import { t } from '$lib/i18n';
  import { invalidateAll } from '$app/navigation';
  import { api } from '$lib/client/api';
  import { categories } from '$lib/types';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import EmptyState from './EmptyState.svelte';
  import type { Snippet } from 'svelte';
  import { markParts } from '$lib/search-text';
  import { languageLabel } from '$lib/languages';
  let {
    data,
    admin = false,
    actions,
  }: { data: any; admin?: boolean; actions?: Snippet } = $props();
  const allCategory = categories[0];
  const filtered = $derived(data.category && data.category !== allCategory);
  // The public landing view gets an introduction; search results and the
  // dashboard stay compact so results sit at the top.
  // A chosen category puts its works first instead of the introduction.
  const hero = $derived(!admin && !data.query && !data.offset && !filtered);
  // Public search results get their own heading and highlighted matches.
  const searching = $derived(!admin && !!data.query);
  const docHref = (id: string) =>
    `/document/${id}` + (searching ? `?find=${encodeURIComponent(data.query.trim())}` : '');
  // Each category gets its own cover tint (see .document-symbol[data-kind]).
  const kinds: Record<string, string> = {
    किताब: 'book',
    कागजात: 'document',
    रेकर्ड: 'record',
    पत्रिका: 'journal',
    अंश: 'excerpt',
  };
  const coverKind = (category: string) => kinds[category] ?? 'other';
  // Category chips scroll sideways on phones: keep the chosen one in view
  // and fade whichever edge has more chips beyond it.
  let chips = $state<HTMLElement>();
  let moreBefore = $state(false);
  let moreAfter = $state(false);
  function edges() {
    if (!chips) return;
    moreBefore = chips.scrollLeft > 4;
    moreAfter = chips.scrollLeft + chips.clientWidth < chips.scrollWidth - 4;
  }
  $effect(() => {
    data.category;
    if (!chips) return;
    const chosen = chips.querySelector<HTMLElement>('.chosen');
    if (chosen && chips.scrollWidth > chips.clientWidth) {
      const left = chosen.offsetLeft - (chips.clientWidth - chosen.offsetWidth) / 2;
      const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      chips.scrollTo({ left: Math.max(0, left), behavior: smooth ? 'smooth' : 'auto' });
    }
    edges();
  });
  let deleting = $state<string | null>(null);
  let pendingDelete = $state<string | null>(null);
  async function deleteDocument(id: string) {
    pendingDelete = id;
  }
  async function confirmDelete() {
    if (!pendingDelete) return;
    const id = pendingDelete;
    pendingDelete = null;
    deleting = id;
    try {
      await api(`documents/${id}`, { method: 'DELETE' });
      await invalidateAll();
    } finally {
      deleting = null;
    }
  }
</script>

<svelte:window onresize={edges} />

{#snippet search()}
  <form class="search" method="GET" role="search">
    <label class="sr-only" for="query">{$t('Search')}</label><svg
      class="search-icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      ><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg
    ><input
      id="query"
      name="q"
      type="search"
      value={data.query}
      placeholder="Search titles, passages · शीर्षक, अंश"
    /><input type="hidden" name="cat" value={data.category} /><button class="primary search-submit"
      ><svg
        class="search-submit-icon"
        viewBox="0 0 24 24"
        width="18"
        height="18"
        aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg
      ><span class="search-submit-label">{$t('Search')}</span></button
    >
  </form>
{/snippet}
{#snippet marked(text: string)}{#if searching}{#each markParts(text, data.query) as part}{#if part.hit}<mark
        >{part.text}</mark
      >{:else}{part.text}{/if}{/each}{:else}{text}{/if}{/snippet}
<section class="archive" class:has-hero={hero} class:is-admin={admin}>
  {#if hero}<header class="home-hero">
      <div class="hero-text">
        <p class="hero-kicker" lang="ne">
          योगी नरहरिनाथको स्मृतिमा<span>१९७१–२०५९</span>
        </p>
        <h1>{$t('Yogi Narharinath’s works and Nepal’s historical record, open to read.')}</h1>
        <p class="hero-lede">
          {$t('Search every title and passage in English or Devanagari.')}
          {#if !data.session?.user}{$t('Sign in to keep private notes and pick up where you left off.')}{/if}
        </p>
        {@render search()}
      </div>
      <figure class="hero-portrait">
        <img src="/static/imgs/yogiji.jpeg" alt="Yogi Narharinath" width="471" height="483" />
      </figure>
    </header>
    <div class="section-heading list-heading">
      <h2>{$t('Archive')}</h2>
      <div class="heading-side">
        <span class="count">{data.total} {$t(data.total === 1 ? 'Work' : 'Works')}</span>
      </div>
    </div>{:else}<div class="section-heading">
      {#if searching}<div>
          <span class="eyebrow">{$t('Search results')}</span>
          <h1 class="search-title">“{data.query}”</h1>
        </div>{:else}<div>
          <span class="eyebrow">{admin ? $t('Manage the whole archive') : $t('The collection')}</span>
          <h1>{admin ? $t('Dashboard') : filtered ? $t(data.category) : $t('Archive')}</h1>
        </div>{/if}
      <div class="heading-side">
        <span class="count">{data.total} {$t(data.total === 1 ? 'Work' : 'Works')}</span>
        {#if searching}<a
            class="button quiet clear-search"
            href={`?cat=${encodeURIComponent(data.category || allCategory)}`}
            ><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg
            >{$t('Clear search')}</a
          >{/if}
        {@render actions?.()}
      </div>
    </div>
    {@render search()}{/if}
  <nav
    class="categories"
    class:more-before={moreBefore}
    class:more-after={moreAfter}
    aria-label={$t('Categories')}
    bind:this={chips}
    onscroll={edges}
  >
    {#each categories as cat}<a
        data-sveltekit-noscroll={admin || (filtered && cat !== allCategory) ? '' : 'off'}
        data-sveltekit-keepfocus
        class:chosen={cat === data.category}
        aria-current={cat === data.category ? 'true' : undefined}
        href={`?cat=${encodeURIComponent(cat)}&q=${encodeURIComponent(data.query || '')}`}
        >{$t(cat)}</a
      >{/each}
  </nav>
  <div class="document-list">
    {#each data.documents as doc}<article class="document-row">
        <div class="document-symbol" data-kind={coverKind(doc.category)} aria-hidden="true">
          <span class="cover-mark">{doc.category && doc.category !== allCategory ? doc.category : 'ग्रन्थ'}</span>
          {#if doc.orig_year}<span class="cover-rule"></span>
            <span class="cover-year">{doc.orig_year}</span>{/if}
        </div>
        <div class="document-summary">
          <div class="card-heading">
            {#if !filtered || admin}<span class="eyebrow">{$t(doc.category)}</span>{/if}
            <h2>
              <a href={docHref(doc.id)}>{@render marked(doc.title_np || doc.title)}</a>
            </h2>
            {#if doc.title_np}<p class="english-title">{@render marked(doc.title)}</p>{/if}
          </div>
          {#if doc.description}<p class="description">{@render marked(doc.description)}</p>{/if}
          {#if searching && doc.match}<blockquote class="search-match">
              <span class="match-label">{$t('In the text')}</span>
              {@render marked(doc.match)}
            </blockquote>{/if}
          <ul class="card-facts">
            {#if doc.orig_author_np || doc.orig_author}<li>
                <svg viewBox="0 0 24 24" aria-hidden="true"
                  ><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg
                ><span class="sr-only">{$t('Author')}:</span>
                <span class="card-author">{doc.orig_author_np || doc.orig_author}</span>
              </li>{/if}
            {#if doc.orig_year}<li>
                <svg viewBox="0 0 24 24" aria-hidden="true"
                  ><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></svg
                ><span class="sr-only">{$t('Original date')}:</span>
                {doc.orig_year}
              </li>{/if}
            {#if doc.lang}<li>
                <svg viewBox="0 0 24 24" aria-hidden="true"
                  ><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg
                >{languageLabel(doc.lang, $t)}
              </li>{/if}
          </ul>
        </div>
        {#if admin}<div class="document-actions">
            <a class="button" href={`/document/${doc.id}/edit`}
              ><svg viewBox="0 0 24 24" aria-hidden="true"
                ><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" /><path d="m13.5 6.5 4 4" /></svg
              >{$t('Edit')}</a
            ><button
              class="danger"
              disabled={deleting === doc.id}
              onclick={() => deleteDocument(doc.id)}
              ><svg viewBox="0 0 24 24" aria-hidden="true"
                ><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg
              >{deleting === doc.id ? $t('Deleting…') : $t('Delete')}</button
            >
          </div>{/if}
      </article>{:else}{#if data.query}<EmptyState
          icon="search"
          title={`${$t('No results for')} “${data.query}”`}
          >{$t('Check the spelling, try fewer words, or search in Devanagari.')}{#snippet actions()}<a
              class="button"
              href={`?cat=${encodeURIComponent(data.category || allCategory)}`}>{$t('Clear search')}</a
            >{#if filtered}<a class="button primary" href={`?q=${encodeURIComponent(data.query)}`}
                >{$t('Search all categories')}</a
              >{/if}{/snippet}</EmptyState
        >{:else if filtered}<EmptyState icon="shelf" title={$t('Nothing on this shelf yet')}
          >{$t('No works have been added to this category yet.')}{#snippet actions()}<a
              class="button primary"
              href="?">{$t('Show all works')}</a
            >{/snippet}</EmptyState
        >{:else}<EmptyState icon="shelf" title={$t('No documents found.')}
          >{$t('Works added to the archive will appear here.')}{#snippet actions()}{#if admin}<a
                class="button primary"
                href="/upload">{$t('Upload document')}</a
              >{/if}{/snippet}</EmptyState
        >{/if}{/each}
  </div>
  <div class="pager">
    {#if data.offset > 0}<a
        class="button"
        href={`?q=${encodeURIComponent(data.query || '')}&cat=${encodeURIComponent(data.category)}&offset=${Math.max(0, data.offset - 40)}`}
        >{$t('Previous')}</a
      >{/if}{#if data.offset + 40 < data.total}<a
        class="button"
        href={`?q=${encodeURIComponent(data.query || '')}&cat=${encodeURIComponent(data.category)}&offset=${data.offset + 40}`}
        >{$t('Next')}</a
      >{/if}
  </div>
</section>
<ConfirmDialog
  open={pendingDelete !== null}
  title="Delete document?"
  message="This document will be permanently deleted. This cannot be undone."
  busy={deleting !== null}
  onconfirm={confirmDelete}
  oncancel={() => (pendingDelete = null)}
/>
