<script lang="ts">
  import { goto, invalidateAll } from '$app/navigation';
  import { t } from '$lib/i18n';
  import { send } from '$lib/client/api';
  import AuthAside from '$lib/components/AuthAside.svelte';
  let { data } = $props();
  let email = $state(''),
    password = $state(''),
    error = $state(''),
    busy = $state(''),
    reveal = $state(false);
  const roles = [
    { role: 'viewer', label: 'Explore as reader', hint: 'Read and keep notes' },
    {
      role: 'uploader',
      label: 'Explore as uploader',
      hint: 'Add and edit documents',
    },
    {
      role: 'admin',
      label: 'Explore as admin',
      hint: 'Manage the whole archive',
    },
  ];
  async function submit(role?: string) {
    busy = role || 'form';
    error = '';
    try {
      await send(
        role ? 'demo' : 'login',
        role ? { role } : { email, password },
      );
      password = '';
      await invalidateAll();
      await goto('/');
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = '';
    }
  }
</script>

<svelte:head><title>{$t('Contributor login')} · Yogilib</title></svelte:head>
<section class="auth-shell">
  <AuthAside />
  <div class="card auth-card">
    <a class="auth-back" href="/login"
      ><svg viewBox="0 0 24 24" aria-hidden="true"
        ><path d="M19 12H5m5-5-5 5 5 5" /></svg
      >{$t('Other sign-in options')}</a
    >
    <h1>{$t('Contributor login')}</h1>
    <p class="auth-lede">
      {$t('For archive contributors and administrators.')}
    </p>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label
        >{$t('Email')}<input
          type="email"
          autocomplete="username"
          bind:value={email}
          required
        /></label
      >
      <label
        >{$t('Password')}<span class="password-field"
          ><input
            type={reveal ? 'text' : 'password'}
            autocomplete="current-password"
            bind:value={password}
            required
          /><button
            type="button"
            class="reveal"
            aria-pressed={reveal}
            aria-label={$t(reveal ? 'Hide password' : 'Show password')}
            onclick={() => (reveal = !reveal)}
            ><svg viewBox="0 0 24 24" aria-hidden="true"
              ><path
                d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"
              /><circle cx="12" cy="12" r="3" />{#if reveal}<path
                  d="M4 4l16 16"
                />{/if}</svg
            ></button
          ></span
        ></label
      >
      {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
      <button class="primary" disabled={!!busy}
        >{#if busy === 'form'}<span class="spinner" aria-hidden="true"
          ></span>{/if}{$t('Sign in')}</button
      >
    </form>
    {#if data.session.demo}<div class="demo-options">
        <div class="demo-head">
          <span class="demo-badge">{$t('Development archive')}</span>
          <small
            >{$t('Try the app with sample data — no password needed.')}</small
          >
        </div>
        <div class="demo-roles">
          {#each roles as r}<button
              class="demo-role"
              disabled={!!busy}
              onclick={() => submit(r.role)}
              ><strong
                >{#if busy === r.role}<span
                    class="spinner dark"
                    aria-hidden="true"
                  ></span>{/if}{$t(r.label)}</strong
              ><small>{$t(r.hint)}</small></button
            >{/each}
        </div>
      </div>{/if}
  </div>
</section>
