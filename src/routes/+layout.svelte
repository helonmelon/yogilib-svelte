<script lang="ts">
  import '../app.css';
  import { onMount } from 'svelte';
  import { page, navigating } from '$app/stores';
  import {
    goto,
    invalidateAll,
    beforeNavigate,
    onNavigate,
  } from '$app/navigation';
  import { locale, t, dirty } from '$lib/i18n';
  import { send, assetURL } from '$lib/client/api';
  import { clearPrivate, pendingFor, sync } from '$lib/client/offline';
  let { data, children } = $props();
  let notice = $state('');
  let online = $state(true);
  let pending = $state(0);
  const user = $derived(data.session?.user);
  const demo = $derived(data.session?.demo);
  // Show the loading bar only when a navigation takes long enough to notice.
  let loading = $state(false);
  $effect(() => {
    if (!$navigating) {
      loading = false;
      return;
    }
    const timer = setTimeout(() => (loading = true), 120);
    return () => clearTimeout(timer);
  });
  async function syncNow() {
    if (!user || !online) return;
    try {
      const conflicts = await sync(user.id);
      notice = conflicts.length ? 'Reading position conflict' : '';
      pending = (await pendingFor(user.id)).length;
    } catch (e) {
      notice = (e as Error).message;
    }
  }
  type Theme = 'auto' | 'light' | 'dark';
  let theme = $state<Theme>('auto');
  const themeLabel = $derived(
    theme === 'auto'
      ? 'Theme: automatic'
      : theme === 'dark'
        ? 'Theme: dark'
        : 'Theme: light',
  );
  function applyTheme(next: Theme) {
    theme = next;
    const root = document.documentElement;
    if (next === 'auto') root.removeAttribute('data-theme');
    else root.dataset.theme = next;
    try {
      if (next === 'auto') localStorage.removeItem('yogilib-theme');
      else localStorage.setItem('yogilib-theme', next);
    } catch {}
    const dark =
      next === 'dark' ||
      (next === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', dark ? '#15110d' : '#713720');
  }
  function cycleTheme() {
    applyTheme(
      theme === 'auto' ? 'light' : theme === 'light' ? 'dark' : 'auto',
    );
  }
  function language(value: string) {
    if ($dirty && !confirm('Unsaved changes will be lost. Change language?'))
      return;
    locale.set(value === 'ne' ? 'ne' : 'en');
    document.documentElement.lang = value;
    document.cookie = `yogilib-language=${value};path=/;max-age=31536000;SameSite=Lax`;
    localStorage.setItem('yogilib-language', value);
  }
  async function logout() {
    try {
      if (
        user &&
        (await pendingFor(user.id)).length &&
        !confirm('Discard unsynced private changes and sign out?')
      )
        return;
      await send('logout', {});
      if (user) await clearPrivate(user.id);
      localStorage.removeItem('yogilib-identity');
      await invalidateAll();
      await goto('/login');
    } catch (e) {
      notice = (e as Error).message;
    }
  }
  beforeNavigate(({ cancel }) => {
    if ($dirty && !confirm('You have unsaved changes. Leave this page?'))
      cancel();
  });
  // Cross-fade between pages where the browser supports view transitions.
  onNavigate((navigation) => {
    if (
      !document.startViewTransition ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    return new Promise((resolve) => {
      document.startViewTransition(async () => {
        resolve();
        await navigation.complete;
      });
    });
  });
  onMount(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem('yogilib-theme');
    } catch {}
    applyTheme(saved === 'light' || saved === 'dark' ? saved : 'auto');
    locale.set(
      localStorage.getItem('yogilib-language') === 'ne' ||
        document.cookie.includes('yogilib-language=ne')
        ? 'ne'
        : 'en',
    );
    online = navigator.onLine;
    const update = () => {
      online = navigator.onLine;
      if (online) syncNow();
    };
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const unload = (e: BeforeUnloadEvent) => {
      if ($dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', unload);
    if (
      'serviceWorker' in navigator &&
      import.meta.env.PROD &&
      import.meta.env.VITE_MOBILE !== '1'
    )
      navigator.serviceWorker.register('/service-worker.js').catch(() => {});
    syncNow();
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      window.removeEventListener('beforeunload', unload);
    };
  });
</script>

<svelte:head
  ><title>Yogilib</title><meta
    name="description"
    content="An archive of Yogi Narharinath's works and Nepal's historical material."
  /></svelte:head
>
<a class="skip" href="#main">Skip to content</a>
{#if demo}<div class="demo-strip">
    <strong>{$t('Development archive')}</strong><span
      >{$t('Sample data only. Your shared archive is not connected.')}</span
    >
  </div>{/if}
<header class="masthead">
  <a class="brand" href="/"
    ><img
      src="/static/imgs/yogipp.jpeg"
      alt="Yogi Narharinath"
      width="42"
      height="42"
    /><span>Yogilib<small>योगी नरहरिनाथ</small></span></a
  >
  <nav class="navigation" aria-label="Main">
    <a
      class:active={$page.url.pathname === '/'}
      aria-current={$page.url.pathname === '/' ? 'page' : undefined}
      href="/">{$t('Archive')}</a
    ><a
      class:active={$page.url.pathname === '/changes'}
      aria-current={$page.url.pathname === '/changes' ? 'page' : undefined}
      href="/changes">{$t('Recent changes')}</a
    ><a
      class:active={$page.url.pathname === '/ask'}
      aria-current={$page.url.pathname === '/ask' ? 'page' : undefined}
      href="/ask">{$t('Ask the archive')}</a
    >{#if user?.role === 'admin' || user?.role === 'uploader'}<a
        class:active={$page.url.pathname === '/upload'}
        aria-current={$page.url.pathname === '/upload' ? 'page' : undefined}
        href="/upload">{$t('Upload')}</a
      >{/if}{#if user?.role === 'admin'}<a
        class:active={$page.url.pathname === '/dashboard'}
        aria-current={$page.url.pathname === '/dashboard' ? 'page' : undefined}
        href="/dashboard">{$t('Dashboard')}</a
      >{/if}<a
      class:active={$page.url.pathname === '/support'}
      aria-current={$page.url.pathname === '/support' ? 'page' : undefined}
      href="/support">{$t('Support')}</a
    >
  </nav>
  <div class="mast-actions">
    <span class="nav-status"
      >{#if !online}<span class="status-pill offline">{$t('Offline')}</span
        >{:else if user}<button class="quiet" onclick={syncNow}
          >{$t('Sync now')}{pending ? ` (${pending})` : ''}</button
        >{/if}</span
    >
    <label class="sr-only" for="language">Interface language</label><select
      id="language"
      class="language-select"
      value={$locale}
      onchange={(e) => language(e.currentTarget.value)}
      ><option value="en">English</option><option value="ne">नेपाली</option
      ></select
    ><button
      class="quiet theme-toggle"
      onclick={cycleTheme}
      aria-label={$t(themeLabel)}
      title={$t(themeLabel)}
      ><svg viewBox="0 0 24 24" aria-hidden="true"
        >{#if theme === 'dark'}<path
            d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"
          />{:else if theme === 'light'}<circle cx="12" cy="12" r="4" /><path
            d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"
          />{:else}<circle cx="12" cy="12" r="8.5" /><path
            d="M12 3.5v17a8.5 8.5 0 0 0 0-17z"
            fill="currentColor"
          />{/if}</svg
      ></button
    >{#if user}<button class="quiet" onclick={logout}>{$t('Logout')}</button
      >{:else}<a class="button" href="/login">{$t('Login')}</a>{/if}
  </div>
</header>
{#if notice}<div class="notice" role="status">
    {$t(notice)}
    <button class="quiet" onclick={() => (notice = '')}>{$t('Close')}</button>
  </div>{/if}
{#if loading}<div
    class="nav-progress"
    role="progressbar"
    aria-label={$t('Loading…')}
  ></div>{/if}
<main id="main" aria-busy={loading}>{@render children()}</main>
<footer class="site-footer">
  <div class="footer-brand">
    <img src="/static/imgs/yogipp.jpeg" alt="" width="36" height="36" />
    <div>
      <strong>Yogilib</strong>
      <span>योगी नरहरिनाथको स्मृतिमा (१९७१–२०५९)</span>
    </div>
  </div>
  <nav aria-label="Footer">
    <a href="/">{$t('Archive')}</a>
    {#if user}<a href={assetURL('/api/me/export')} download
        >{$t('Download my data')}</a
      >{/if}
    <a href="mailto:yogilib108@gmail.com">{$t('Contact')}</a>
    <button
      class="quiet to-top"
      onclick={() => scrollTo({ top: 0, behavior: 'smooth' })}
      >{$t('Back to top')}<svg viewBox="0 0 24 24" aria-hidden="true"
        ><path d="M12 19V5m-6 6 6-6 6 6" /></svg
      ></button
    >
  </nav>
</footer>
