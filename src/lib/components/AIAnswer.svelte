<script lang="ts">
  import { t } from '#lib/i18n.ts';
  type Source = { id: string; title: string; quote: string };
  let {
    text,
    sources = [],
    currentId = '',
  }: { text: string; sources?: Source[]; currentId?: string } = $props();
</script>

<div class="ai-answer">
  <p class="ai-label">
    {$t(
      'Machine-generated reading aid. It is not part of the archive; check it against the original.',
    )}
  </p>
  {#each text.split(/\n{2,}/) as para}<p>{para}</p>{/each}
  {#if sources.length}<details>
      <summary>{$t('Sources')} ({sources.length})</summary>
      {#each sources as s}<figure>
          <blockquote>{s.quote}</blockquote>
          <figcaption>
            {#if s.id === currentId}{s.title}{:else}<a
                href={`/document/${s.id}`}>{s.title}</a
              >{/if}
          </figcaption>
        </figure>{/each}
    </details>{/if}
</div>
