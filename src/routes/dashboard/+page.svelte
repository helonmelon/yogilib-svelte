<script lang="ts">
  import ArchiveList from '$lib/components/ArchiveList.svelte';
  import { goto } from '$app/navigation';
  import { api } from '$lib/client/api';
  import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
  import { t } from '$lib/i18n';
  import { categories } from '$lib/types';
  let { data } = $props();
  let busy = $state(false);
  let error = $state('');
  let confirmAll = $state(false);
  async function deleteAll() {
    confirmAll = true;
  }
  async function confirmDeleteAll() {
    confirmAll = false;
    busy = true;
    error = '';
    try {
      await api('documents/all', { method: 'DELETE' });
      await goto('/dashboard');
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

{#if error}<p class="error dashboard-error" role="alert">{error}</p>{/if}
<ArchiveList {data} admin>
  {#snippet actions()}
    <a class="button primary upload-cta" href="/upload"
      ><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg
      >{$t('Upload document')}</a
    >
  {/snippet}
</ArchiveList>
{#if data.total > 0 || data.query || data.category !== categories[0]}<section
    class="danger-zone"
    aria-labelledby="danger-zone-title"
  >
    <div>
      <h2 id="danger-zone-title">{$t('Danger zone')}</h2>
      <p>{$t('Every document, note, revision, and reading position will be permanently deleted.')}</p>
    </div>
    <button class="danger" disabled={busy} onclick={deleteAll}>
      {busy ? $t('Deleting…') : $t('Delete all documents')}
    </button>
  </section>{/if}
<ConfirmDialog
  open={confirmAll}
  title="Delete all documents?"
  message="Every document, note, revision, and reading position will be permanently deleted."
  busy={busy}
  onconfirm={confirmDeleteAll}
  oncancel={() => (confirmAll = false)}
/>
