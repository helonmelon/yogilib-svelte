<script lang="ts">
  import { onMount } from 'svelte';
  import { t, locale } from '#lib/i18n.ts';
  import { api, send } from '#lib/client/api.ts';
  import AIAnswer from './AIAnswer.svelte';
  let { docId, signedIn }: { docId: string; signedIn: boolean } = $props();
  let available = $state(false),
    busy = $state(''),
    error = $state(''),
    answer = $state<{ text: string; sources: any[] } | null>(null);
  onMount(async () => {
    try {
      available = (await api('ai')).available;
    } catch {}
  });
  async function run(mode: 'summary' | 'explain') {
    busy = mode;
    error = '';
    try {
      answer = await send(`documents/${docId}/ai`, { mode, lang: $locale });
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = '';
    }
  }
</script>

{#if available}<section class="companion">
    <h2>{$t('Reading companion')}</h2>
    {#if signedIn}<div class="tool-buttons">
        <button disabled={!!busy} onclick={() => run('summary')}
          >{busy === 'summary' ? $t('Working…') : $t('Summarise')}</button
        ><button disabled={!!busy} onclick={() => run('explain')}
          >{busy === 'explain' ? $t('Working…') : $t('Explain context')}</button
        >
      </div>
      {#if error}<p role="alert">{$t(error)}</p>{/if}
      {#if answer}<AIAnswer
          text={answer.text}
          sources={answer.sources}
          currentId={docId}
        />{/if}{:else}<p>
        <a href="/login">{$t('Sign in')}</a>
        {$t('to use AI summaries and explanations.')}
      </p>{/if}
  </section>{/if}
