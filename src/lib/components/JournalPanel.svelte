<script lang="ts">
  import { t } from '#lib/i18n.ts';
  import { api, assetURL } from '#lib/client/api.ts';
  // Admin preservation tools: verify the journal against the live archive,
  // bring pre-journal documents into it, and download a full backup.
  type Verify = {
    enabled: boolean;
    ok: boolean;
    count: number;
    head: string;
    brokenAt?: string;
    replay?: {
      matched: number;
      mismatched: string[];
      unlogged: string[];
      missing: string[];
    };
  };
  let result = $state<Verify | null>(null);
  let busy = $state(false);
  let message = $state('');
  let adopted = $state<number | null>(null);
  async function run(action: () => Promise<unknown>) {
    busy = true;
    message = '';
    adopted = null;
    try {
      await action();
      result = await api<Verify>('journal/verify');
    } catch (e) {
      message = (e as Error).message;
    } finally {
      busy = false;
    }
  }
  const verify = () => run(async () => {});
  const adopt = () =>
    run(async () => {
      const r = await api<{ adopted: number }>('journal/adopt', {
        method: 'POST',
        body: '{}',
      });
      adopted = r.adopted;
    });
</script>

<section class="journal-panel" aria-labelledby="journal-panel-title">
  <h2 id="journal-panel-title">{$t('Preservation')}</h2>
  <div class="journal-panel-actions">
    <button class="quiet" disabled={busy} onclick={verify}
      >{$t('Verify journal')}</button
    >
    <a class="button" href={assetURL('/api/journal/export')} download
      >{$t('Download backup')}</a
    >
  </div>
  {#if message}<p class="error" role="alert">{$t(message)}</p>{/if}
  {#if adopted !== null}<p role="status">
      {$t('Added to the journal')}: {adopted}
    </p>{/if}
  {#if result && !result.enabled}<p class="empty">
      {$t('The journal is not enabled on this archive yet.')}
    </p>
  {:else if result}
    <p class={result.ok ? 'journal-ok' : 'error'} role="status">
      {#if result.brokenAt}{$t('Journal broken at entry')} {result.brokenAt}
      {:else if result.ok}{$t('Journal intact')} · {result.count} · {result.head.slice(
          0,
          12,
        )}
      {:else}{$t('The archive differs from its journal')}{/if}
    </p>
    {#if result.replay}
      <ul class="journal-replay">
        <li>{$t('Matching the journal')}: {result.replay.matched}</li>
        {#if result.replay.mismatched.length}<li class="error">
            {$t('Changed outside the journal')}: {result.replay.mismatched.join(
              ', ',
            )}
          </li>{/if}
        {#if result.replay.missing.length}<li class="error">
            {$t('Missing without a deletion entry')}: {result.replay.missing.join(
              ', ',
            )}
          </li>{/if}
        {#if result.replay.unlogged.length}<li>
            {$t('Not yet in the journal')}: {result.replay.unlogged.length}
            <button class="quiet" disabled={busy} onclick={adopt}
              >{$t('Add to journal')}</button
            >
          </li>{/if}
      </ul>
    {/if}
  {/if}
</section>
