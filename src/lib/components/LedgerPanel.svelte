<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '$lib/i18n';
  import { api } from '$lib/client/api';
  type Check = { ok: boolean; count: number; head: string; brokenAt: string | null; reason: string | null };
  type Event = { seq: string; kind: string; document_id: string; title: string; hash: string; created_at: string };
  let check = $state<Check | null>(null);
  let events = $state<Event[]>([]);
  let error = $state('');
  const labels: Record<string, string> = {
    'document.created': 'Added',
    'document.edited': 'Edited',
    'document.restored': 'Restored',
    'document.deleted': 'Deleted',
  };
  onMount(async () => {
    try {
      [check, events] = await Promise.all([
        api<Check>('ledger/verify'),
        api<Event[]>('ledger?limit=15'),
      ]);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  });
</script>

<section class="ledger card" aria-labelledby="ledger-title">
  <div class="ledger-head">
    <div>
      <span class="eyebrow">YOGILIB / LEDGER</span>
      <h2 id="ledger-title">{$t('Archive ledger')}</h2>
    </div>
    {#if check}<span class="tag" class:ledger-bad={!check.ok}
        >{check.ok ? $t('Intact') : $t('Broken')} · {check.count}</span
      >{/if}
  </div>
  <p class="ledger-note">
    {$t('Every addition, edit, restore and deletion is kept in an append-only, hash-linked record.')}
  </p>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if check && !check.ok}<p class="error" role="alert">
      {$t('Ledger check failed at event')} {check.brokenAt}: {check.reason}
    </p>{/if}
  {#if check}<p class="ledger-head-hash">
      <small>{$t('Head')}</small> <code>{check.head.slice(0, 16)}…</code>
    </p>{/if}
  {#if events.length}
    <ol class="ledger-events">
      {#each events as e}<li>
          <span class="ledger-seq">#{e.seq}</span>
          <span class="ledger-kind">{$t(labels[e.kind] || e.kind)}</span>
          {#if e.kind !== 'document.deleted'}<a href={`/document/${e.document_id}`}
              >{e.title || e.document_id}</a
            >{:else}<span>{e.title || e.document_id}</span>{/if}
          <time datetime={e.created_at}>{e.created_at.slice(0, 16).replace('T', ' ')}</time>
        </li>{/each}
    </ol>
  {:else if check}<p class="empty">{$t('No changes recorded yet.')}</p>{/if}
</section>
