<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '$lib/i18n';
  let { signedIn = false } = $props<{ signedIn?: boolean }>();
  const key = 'yogilib-welcomed';
  let visible = $state(false);
  onMount(() => {
    try {
      visible = localStorage.getItem(key) !== '1';
    } catch {
      visible = true;
    }
  });
  function dismiss() {
    visible = false;
    try {
      localStorage.setItem(key, '1');
    } catch {}
  }
</script>

{#if visible}
  <section class="welcome" aria-labelledby="welcome-title">
    <div class="welcome-head">
      <div>
        <span class="eyebrow">YOGILIB / स्वागतम्</span>
        <h2 id="welcome-title">{$t('A time capsule you can open freely')}</h2>
      </div>
      <button class="quiet" onclick={dismiss} aria-label={$t('Close')}
        >×</button
      >
    </div>
    <ol class="welcome-steps">
      <li>
        <strong>{$t('Read')}</strong>
        <span>{$t('Every work is public. No account is needed to read.')}</span>
      </li>
      <li>
        <strong>{$t('Search')}</strong>
        <span
          >{$t('Search in English or Devanagari — titles and full passages.')}</span
        >
      </li>
      <li>
        <strong>{$t('Keep')}</strong>
        <span
          >{$t(
            'Sign in to keep private notes and resume where you left off.',
          )}</span
        >
      </li>
    </ol>
    <div class="welcome-actions">
      <a class="button primary" href="#query" onclick={dismiss}
        >{$t('Start reading')}</a
      >{#if !signedIn}<a class="button" href="/login">{$t('Login')}</a>{/if}
    </div>
  </section>
{/if}
