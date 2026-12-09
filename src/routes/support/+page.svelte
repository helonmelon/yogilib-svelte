<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { t } from '#lib/i18n.ts';
  import { api, send } from '#lib/client/api.ts';
  type Provider = {
    id: string;
    name: string;
    currency: string;
    minimum: number;
    region: 'international' | 'nepal' | 'india';
  };
  let { data } = $props();
  let list = $state<Provider[]>([]);
  let loaded = $state(false);
  let chosen = $state('');
  let amount = $state(500);
  let busy = $state(false);
  let error = $state('');
  let history = $state<any[]>([]);
  let checking = $state(false);
  let checked = $state('');
  const regions: Record<string, string> = {
    nepal: 'Within Nepal',
    india: 'From India (UPI)',
    international: 'International',
  };
  const provider = $derived(list.find((p) => p.id === chosen));
  const result = $derived(page.url.searchParams.get('result'));
  const messages: Record<string, string> = {
    thanks: 'Thank you. Your contribution was received.',
    pending: 'Your payment is still being confirmed. Please check back later.',
    failed: 'The payment was not completed. You have not been charged.',
    cancelled: 'The payment was cancelled.',
  };
  onMount(async () => {
    try {
      list = (await api('support')).providers;
      pick((list.find((p) => p.region === 'nepal') || list[0])?.id || '');
      if (data.session?.user?.role === 'admin')
        history = await api('support/contributions');
    } catch (e) {
      error = (e as Error).message;
    }
    loaded = true;
  });
  function pick(id: string) {
    chosen = id;
    const p = list.find((x) => x.id === id);
    if (p) amount = p.currency === 'usd' || p.currency === 'eur' ? 10 : 500;
  }
  async function reconcile() {
    checking = true;
    error = '';
    try {
      const r = await send('support/reconcile', {});
      checked = `${r.checked} · ${r.paid} ✓ · ${r.failed} ✗ · ${r.pending} …`;
      history = await api('support/contributions');
    } catch (err) {
      error = (err as Error).message;
    }
    checking = false;
  }
  async function contribute(e: SubmitEvent) {
    e.preventDefault();
    if (!provider) return;
    busy = true;
    error = '';
    try {
      const r = await send('support', { provider: provider.id, amount });
      if (r.redirect) return void (location.href = r.redirect);
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = r.form.action;
      for (const [k, v] of Object.entries(
        r.form.fields as Record<string, string>,
      )) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = k;
        input.value = v;
        form.append(input);
      }
      document.body.append(form);
      form.submit();
    } catch (err) {
      error = (err as Error).message;
      busy = false;
    }
  }
</script>

<svelte:head><title>{$t('Support the archive')} · Yogilib</title></svelte:head>
<section class="support">
  <h1>{$t('Support the archive')}</h1>
  <p class="lede">
    {$t(
      'Yogilib keeps Yogi Narharinath’s works and Nepal’s historical record open to everyone. Contributions pay for hosting, scanning and preservation.',
    )}
  </p>
  {#if result && messages[result]}<p
      class={result === 'thanks' ? 'notice' : 'error'}
      role="status"
    >
      {$t(messages[result])}
    </p>{/if}
  {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
  {#if !loaded}<p class="muted">{$t('Loading…')}</p>
  {:else if !list.length}<p class="card">
      {$t('Online contributions are not open yet. Please write to us to help.')}
      <a href="mailto:yogilib108@gmail.com">yogilib108@gmail.com</a>
    </p>
  {:else}
    <form class="card support-form" onsubmit={contribute}>
      <fieldset>
        <legend>{$t('Payment method')}</legend>
        {#each Object.keys(regions) as region}
          {#if list.some((p) => p.region === region)}<p class="muted">
              {$t(regions[region])}
            </p>{/if}
          {#each list.filter((p) => p.region === region) as p}
            <label class="method" class:active={chosen === p.id}
              ><input
                type="radio"
                name="provider"
                value={p.id}
                checked={chosen === p.id}
                onchange={() => pick(p.id)}
              />{p.name}</label
            >
          {/each}
        {/each}
      </fieldset>
      {#if provider}<label
          >{$t('Amount')} ({provider.currency.toUpperCase()})<input
            type="number"
            min={provider.minimum}
            max="1000000"
            step="1"
            required
            bind:value={amount}
          /></label
        >{/if}
      <div class="form-actions">
        <button class="button" disabled={busy || !provider}
          >{busy ? $t('Opening payment…') : $t('Continue to payment')}</button
        >
      </div>
      <p class="muted">
        {$t(
          'You will finish on the payment provider’s page. Yogilib never sees or stores card or wallet details.',
        )}
      </p>
    </form>
  {/if}
  {#if history.length}<h2>{$t('Recent contributions')}</h2>
    {#if history.some((c) => c.status === 'pending')}<p class="form-actions">
        <button
          class="button"
          type="button"
          disabled={checking}
          onclick={reconcile}
          >{checking
            ? $t('Checking…')
            : $t('Check pending payments with providers')}</button
        >{#if checked}<span class="muted">{checked}</span>{/if}
      </p>{/if}
    <table class="contributions">
      <thead
        ><tr
          ><th>{$t('Date')}</th><th>{$t('Method')}</th><th>{$t('Amount')}</th
          ><th>{$t('Status')}</th></tr
        ></thead
      >
      <tbody
        >{#each history as c}<tr
            ><td>{new Date(c.created_at).toLocaleDateString()}</td><td
              >{c.provider}</td
            ><td>{c.amount} {c.currency.toUpperCase()}</td><td
              >{$t(c.status)}</td
            ></tr
          >{/each}</tbody
      >
    </table>{/if}
</section>
