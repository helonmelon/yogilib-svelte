<script lang="ts">
  import { onMount } from 'svelte';
  import { t, locale } from '#lib/i18n.ts';
  import { api, send } from '#lib/client/api.ts';
  import AIAnswer from '#lib/components/AIAnswer.svelte';
  let { data } = $props();
  const user = $derived(data.session?.user);
  let available = $state<boolean | null>(null),
    question = $state(''),
    busy = $state(false),
    error = $state(''),
    answer = $state<{
      text: string;
      sources: any[];
      searched: number;
    } | null>(null);
  onMount(async () => {
    try {
      available = (await api('ai')).available;
    } catch {
      available = false;
    }
  });
  async function ask(e: SubmitEvent) {
    e.preventDefault();
    if (!question.trim()) return;
    busy = true;
    error = '';
    answer = null;
    try {
      answer = await send('ai/ask', { question, lang: $locale });
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>{$t('Ask the archive')} · Yogilib</title></svelte:head>
<section class="ask-page">
  <h1>{$t('Ask the archive')}</h1>
  <p class="description">
    {$t(
      'Ask a question in English or Nepali. Answers are drawn only from archive documents and cite the passages they use.',
    )}
  </p>
  {#if available === false}<p class="notice">
      {$t('AI reading aids are not configured on this server.')}
    </p>{:else if !user}<p>
      <a class="button" href="/login">{$t('Sign in')}</a>
      {$t('to ask the archive.')}
    </p>{:else}<form onsubmit={ask}>
      <label class="sr-only" for="question">{$t('Your question')}</label>
      <textarea
        id="question"
        bind:value={question}
        maxlength="1000"
        rows="3"
        placeholder={$t('e.g. What did Yogi Narharinath write about Gorkha?')}
      ></textarea>
      <button class="primary" disabled={busy || !question.trim()}
        >{busy ? $t('Working…') : $t('Ask')}</button
      >
    </form>
    {#if error}<p role="alert">{$t(error)}</p>{/if}
    {#if answer}{#if answer.searched === 0}<p>
          {$t(
            'No archive documents matched this question. Try other words or a Nepali spelling.',
          )}
        </p>{:else}<AIAnswer
          text={answer.text}
          sources={answer.sources}
        />{/if}{/if}{/if}
</section>
