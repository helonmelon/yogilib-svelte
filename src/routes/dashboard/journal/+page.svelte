<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { api, assetURL } from '$lib/client/api';
  import { t } from '$lib/i18n';
  let { data } = $props();
  let busy = $state('');
  let error = $state('');
  const labels: Record<string, string> = {
    create: 'Added',
    edit: 'Edited',
    restore: 'Restored a revision',
    delete: 'Deleted',
    recover: 'Recovered',
  };
  async function recover(id: string) {
    busy = id;
    error = '';
    try {
      await api(`journal/${id}/recover`, { method: 'POST', body: '{}' });
      await invalidateAll();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = '';
    }
  }
  const last = $derived(data.events.at(-1)?.id);
</script>

<section class="archive">
  <div class="section-heading dashboard-actions">
    <div>
      <h1>{$t('Archive journal')}</h1>
      <p class="muted">
        {$t(
          'Every change to the archive, newest first. Deleted documents can be recovered without their original file.',
        )}
      </p>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
    </div>
    <a class="button" href={assetURL('/api/export')} download
      >{$t('Export archive')}</a
    >
  </div>
  {#if data.events.length}
    <ol class="journal">
      {#each data.events as e (e.id)}
        <li>
          <span class="journal-kind kind-{e.kind}"
            >{$t(labels[e.kind] || e.kind)}</span
          >
          {#if e.kind !== 'delete' || e.recovered}
            <a href="/document/{e.document_id}"
              >{e.title || '#' + e.document_id}</a
            >
          {:else}
            <span>{e.title || '#' + e.document_id}</span>
          {/if}
          <small class="muted"
            >{new Date(e.at).toLocaleString()}{e.actor_email
              ? ' · ' + e.actor_email
              : ''}</small
          >
          {#if e.kind === 'delete' && !e.recovered}
            <button
              class="quiet"
              disabled={!!busy}
              onclick={() => recover(e.id)}
              >{busy === e.id ? $t('Recovering…') : $t('Recover')}</button
            >
          {/if}
        </li>
      {/each}
    </ol>
    {#if data.events.length === 50}
      <a href="?before={last}">{$t('Older changes')}</a>
    {/if}
  {:else}
    <p class="muted">{$t('No changes recorded yet.')}</p>
  {/if}
</section>
