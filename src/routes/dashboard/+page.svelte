<script lang="ts">
  import ArchiveList from '#lib/components/ArchiveList.svelte';
  import { goto } from '$app/navigation';
  import { api } from '#lib/client/api.ts';
  import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
  import JournalPanel from '#lib/components/JournalPanel.svelte';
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
    <button class="danger" disabled={busy} onclick={deleteAll}>
      {busy ? 'Deleting…' : 'Delete all documents'}
    </button>
  {/snippet}
</ArchiveList>
<div class="dashboard-tools"><JournalPanel /></div>
<ConfirmDialog
  open={confirmAll}
  title="Delete all documents?"
  message="Every document, note, revision, and reading position will be permanently deleted."
  {busy}
  onconfirm={confirmDeleteAll}
  oncancel={() => (confirmAll = false)}
/>
