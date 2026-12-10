<script lang="ts">
  import { page } from '$app/state';
  import { t } from '#lib/i18n.ts';
  import { apiBase } from '#lib/client/api.ts';
  import type { ArchiveDocument } from '#lib/types.ts';
  let { doc }: { doc: ArchiveDocument } = $props();
  let copied = $state('');
  // A citation always points at this exact text: /document/<id>@<version>
  // keeps resolving to these words after later edits.
  const origin = $derived(apiBase || page.url.origin);
  const link = $derived(`${origin}/document/${doc.id}@${doc.version}`);
  // Devanagari titles and names are cited as written; the romanized title
  // follows in brackets, as library catalogues do.
  const title = $derived(
    doc.title_np && doc.title_np !== doc.title
      ? `${doc.title_np} [${doc.title}]`
      : doc.title,
  );
  const author = $derived(doc.orig_author || doc.orig_author_np || '');
  const year = $derived(doc.orig_year || 'n.d.');
  const today = new Date();
  const iso = today.toISOString().slice(0, 10);
  const long = today.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const bib = (s: string) => s.replace(/[{}\\]/g, '');
  const formats = $derived([
    {
      name: 'APA',
      text: `${author ? author + '. ' : ''}(${year}). ${title} [Version ${doc.version}]. Yogilib. ${link}`,
    },
    {
      name: 'Chicago',
      text: `${author ? author + '. ' : ''}${title}. ${year}. Yogilib, version ${doc.version}. Accessed ${long}. ${link}.`,
    },
    {
      name: 'BibTeX',
      text: [
        `@misc{yogilib${doc.id}_${doc.version.slice(0, 8)},`,
        `  title = {${bib(title)}},`,
        ...(author ? [`  author = {${bib(author)}},`] : []),
        `  year = {${bib(year)}},`,
        `  howpublished = {\\url{${link}}},`,
        `  note = {Yogilib archive, version ${doc.version}, accessed ${iso}}`,
        '}',
      ].join('\n'),
    },
  ]);
  async function copy(name: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = name;
    } catch {
      copied = '';
    }
  }
</script>

<details class="cite-box">
  <summary>{$t('Cite this work')}</summary>
  <label class="cite-link"
    ><span>{$t('Permanent link to this version')}</span>
    <span class="cite-row"
      ><input readonly value={link} onfocus={(e) => e.currentTarget.select()} />
      <button type="button" onclick={() => copy('link', link)}
        >{copied === 'link' ? $t('Copied') : $t('Copy')}</button
      ></span
    ></label
  >
  {#each formats as f}<div class="cite-format">
      <div class="cite-head">
        <strong>{f.name}</strong><button
          type="button"
          onclick={() => copy(f.name, f.text)}
          >{copied === f.name ? $t('Copied') : $t('Copy')}</button
        >
      </div>
      <pre>{f.text}</pre>
    </div>{/each}
  <p class="cite-note">
    {$t(
      'This link keeps showing exactly this text, even after the work is revised.',
    )}
  </p>
</details>

<style>
  .cite-box {
    margin: 0.4rem 0 1rem;
    font-size: 0.85rem;
  }
  .cite-box summary {
    cursor: pointer;
    color: var(--accent-text);
    font-weight: 600;
    width: fit-content;
  }
  .cite-link {
    display: grid;
    gap: 0.3rem;
    margin-top: 0.8rem;
    color: var(--muted);
  }
  .cite-row {
    display: flex;
    gap: 0.4rem;
  }
  .cite-row input {
    flex: 1;
    min-width: 0;
    font-family: ui-monospace, monospace;
    font-size: 0.8rem;
  }
  .cite-format {
    margin-top: 0.8rem;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--surface-warm);
    padding: 0.5rem 0.7rem;
  }
  .cite-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }
  .cite-format pre {
    margin: 0.4rem 0 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: 0.8rem;
    color: var(--ink-2);
  }
  .cite-box button {
    min-height: 2rem;
    padding: 0.25rem 0.8rem;
    font-size: 0.78rem;
  }
  .cite-note {
    color: var(--muted);
    font-size: 0.78rem;
    margin: 0.6rem 0 0;
  }
</style>
