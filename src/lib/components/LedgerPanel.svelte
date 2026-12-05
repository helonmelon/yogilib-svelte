<script lang="ts">
  import { t } from '$lib/i18n';
  import { api, apiBase } from '$lib/client/api';
  type Recent = {
    seq: string;
    kind: string;
    document_id: string;
    at: string;
    hash: string;
    title: string;
  };
  type Verification = {
    ok: boolean;
    events: number;
    head: string;
    documents: number;
    unsealed: number;
    problems: string[];
  };
  let { recent = [] as Recent[] } = $props();
  let events = $state<Recent[]>([]);
  let result = $state<Verification | null>(null);
  let busy = $state(false);
  let error = $state('');
  $effect(() => {
    events = recent;
  });
  const kinds: Record<string, string> = {
    'document.create': 'Created',
    'document.update': 'Edited',
    'document.restore': 'Restored',
    'document.delete': 'Deleted',
    'document.import': 'Recorded',
  };
  async function run<T>(fn: () => Promise<T>) {
    busy = true;
    error = '';
    try {
      return await fn();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
  const verify = () =>
    run(async () => {
      result = await api<Verification>('ledger/verify');
    });
  const seal = () =>
    run(async () => {
      await api('ledger/seal', { method: 'POST' });
      events = await api<Recent[]>('ledger');
      result = await api<Verification>('ledger/verify');
    });
</script>

<section class="card ledger" aria-labelledby="ledger-heading">
  <div class="section-heading">
    <div>
      <h2 id="ledger-heading">{$t('Archive ledger')}</h2>
      <p class="count">
        {$t('Every change to the archive is kept in a tamper-evident log.')}
      </p>
    </div>
    <div class="ledger-actions">
      <button class="quiet" disabled={busy} onclick={verify}>
        {busy ? $t('Checking…') : $t('Verify')}
      </button>
      <a class="button quiet" href={apiBase + '/api/ledger/export'} download
        >{$t('Export')}</a
      >
    </div>
  </div>
  {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
  {#if result}
    <p class={result.ok ? 'notice' : 'error'} role="status">
      {result.ok ? $t('Ledger intact') : $t('Ledger problems found')} ·
      {result.events}
      {$t('events')} ·
      <code title={result.head}>{result.head.slice(0, 12)}</code>
      {#if result.unsealed}
        · {result.unsealed}
        {$t('not yet recorded')}
        <button class="quiet" disabled={busy} onclick={seal}>
          {$t('Record existing documents')}
        </button>
      {/if}
    </p>
    {#if result.problems.length}
      <ul class="ledger-problems">
        {#each result.problems as problem}<li>{problem}</li>{/each}
      </ul>
    {/if}
  {/if}
  {#if events.length}
    <ol class="ledger-events">
      {#each events as e (e.seq)}
        <li>
          <span class="tag">{$t(kinds[e.kind] || e.kind)}</span>
          {#if e.kind === 'document.delete'}
            <span>{e.title || '#' + e.document_id}</span>
          {:else}
            <a href={'/document/' + e.document_id}
              >{e.title || '#' + e.document_id}</a
            >
          {/if}
          <time datetime={e.at}>{e.at.slice(0, 16).replace('T', ' ')}</time>
          <code title={e.hash}>{e.hash.slice(0, 8)}</code>
        </li>
      {/each}
    </ol>
  {:else}
    <p class="count">{$t('No changes recorded yet.')}</p>
  {/if}
</section>
