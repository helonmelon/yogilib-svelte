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
  import { send } from '$lib/client/api';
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
    theme === 'auto' ? 'Theme: automatic' : theme === 'dark' ? 'Theme: dark' : 'Theme: light',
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
      next === 'dark' || (next === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#15110d' : '#713720');
  }
  function cycleTheme() {
    applyTheme(theme === 'auto' ? 'light' : theme === 'light' ? 'dark' : 'auto');
  }
  function language(value: string) {
    if ($dirty && !confirm('Unsaved changes will be lost. Change language?'))
      return;
    locale.set(value === 'ne' ? 'ne' : 'en');
    document.documentElement.lang = value;
    document.cookie = `yogilib-language=${value};path=/;max-age=31536000;SameSite=Lax`;
    localStorage.setItem('yogilib-language', value);
  }
  // Account menu: one place for the signed-in person's pages, sync and sign-out.
  let menuOpen = $state(false);
  // The sign-in pages are the destination of the Login button, so it would only repeat itself there.
  const onAuthPage = $derived(/^\/(contributor-)?login\/?$/.test($page.url.pathname));
  let menuButton = $state<HTMLButtonElement>();
  let menuPanel = $state<HTMLDivElement>();
  const roleLabel = $derived(
    user?.role === 'admin' ? 'Administrator' : user?.role === 'uploader' ? 'Uploader' : 'Reader',
  );
  const initial = $derived((user?.email || '?').trim().charAt(0).toUpperCase());
  const links = $derived([
    { href: '/', label: 'Archive', show: true },
    { href: '/upload', label: 'Upload', show: user?.role === 'admin' || user?.role === 'uploader' },
    { href: '/dashboard', label: 'Dashboard', show: user?.role === 'admin' },
  ].filter((link) => link.show));
  function toggleMenu() {
    menuOpen = !menuOpen;
    if (menuOpen)
      // First visible item: the page links are hidden on wider screens.
      requestAnimationFrame(() =>
        [...(menuPanel?.querySelectorAll<HTMLElement>('a, button') ?? [])]
          .find((item) => item.getClientRects().length)
          ?.focus({ preventScroll: true }),
      );
  }
  function closeMenu(returnFocus = false) {
    if (!menuOpen) return;
    menuOpen = false;
    if (returnFocus) menuButton?.focus();
  }
  function outside(event: MouseEvent) {
    const target = event.target as Node;
    if (menuOpen && !menuPanel?.contains(target) && !menuButton?.contains(target)) closeMenu();
  }
  $effect(() => {
    $page.url.pathname;
    menuOpen = false;
  });
  async function logout() {
    menuOpen = false;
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
      const transition = document.startViewTransition(async () => {
        resolve();
        await navigation.complete;
      });
      // A quick second navigation skips the first fade; that is expected.
      transition.ready.catch(() => {});
      transition.finished.catch(() => {});
    });
  });
  onMount(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem('yogilib-theme');
    } catch {}
    applyTheme(saved === 'light' || saved === 'dark' ? saved : 'auto');
    const savedLanguage =
      localStorage.getItem('yogilib-language') === 'ne' ||
      document.cookie.includes('yogilib-language=ne')
        ? 'ne'
        : 'en';
    locale.set(savedLanguage);
    // Keep <html lang> in step so screen readers and Nepali styles apply.
    document.documentElement.lang = savedLanguage;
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

<svelte:window
  onclick={outside}
  onkeydown={(e) => e.key === 'Escape' && closeMenu(true)}
/>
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
    {#each links as link (link.href)}<a
        class:active={$page.url.pathname === link.href}
        aria-current={$page.url.pathname === link.href ? 'page' : undefined}
        href={link.href}>{$t(link.label)}</a
      >{/each}
  </nav>
  <div class="mast-actions">
    {#if !online}<span class="nav-status"
        ><span class="status-pill offline">{$t('Offline')}</span></span
      >{/if}
    <div class="lang-switch" role="group" aria-label={$t('Interface language')}>
      <button
        type="button"
        lang="en"
        aria-label="English"
        aria-pressed={$locale !== 'ne'}
        onclick={() => $locale !== 'en' && language('en')}
        ><span class="lang-full">English</span><span class="lang-short">EN</span></button
      ><button
        type="button"
        lang="ne"
        aria-label="नेपाली"
        aria-pressed={$locale === 'ne'}
        onclick={() => $locale !== 'ne' && language('ne')}
        ><span class="lang-full">नेपाली</span><span class="lang-short">ने</span></button
      >
    </div><button
      class="quiet theme-toggle"
      onclick={cycleTheme}
      aria-label={$t(themeLabel)}
      title={$t(themeLabel)}
      ><svg viewBox="0 0 24 24" aria-hidden="true"
        >{#if theme === 'dark'}<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />{:else if theme === 'light'}<circle
            cx="12"
            cy="12"
            r="4"
          /><path
            d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"
          />{:else}<circle cx="12" cy="12" r="8.5" /><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17z" fill="currentColor" />{/if}</svg
      ></button
    >{#if user}<div class="account">
        <button
          bind:this={menuButton}
          type="button"
          class="account-button"
          class:open={menuOpen}
          aria-expanded={menuOpen}
          aria-controls="account-menu"
          aria-label={$t('Account menu')}
          onclick={toggleMenu}
          ><span class="avatar" aria-hidden="true">{initial}</span
          >{#if pending || !online}<span class="account-dot" aria-hidden="true"></span>{/if}<svg
            class="account-chevron"
            viewBox="0 0 24 24"
            aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg
          ></button
        >
        {#if menuOpen}<div class="account-menu" id="account-menu" bind:this={menuPanel}>
            <div class="account-who">
              <span class="avatar large" aria-hidden="true">{initial}</span>
              <div>
                <span class="sr-only">{$t('Signed in as')}</span>
                <strong>{user.email}</strong>
                <span class="account-role">{$t(roleLabel)}</span>
              </div>
            </div>
            <nav class="account-pages" aria-label={$t('Pages')}>
              {#each links as link (link.href)}<a
                  href={link.href}
                  class:active={$page.url.pathname === link.href}
                  aria-current={$page.url.pathname === link.href ? 'page' : undefined}
                  ><svg viewBox="0 0 24 24" aria-hidden="true"
                    >{#if link.href === '/'}<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10l2 2h6.5A1.5 1.5 0 0 1 20 7.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z" />{:else if link.href === '/upload'}<path d="M12 16V4m-5 5 5-5 5 5M5 20h14" />{:else}<path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z" />{/if}</svg
                  >{$t(link.label)}</a
                >{/each}
            </nav>
            <div class="account-items">
              <button type="button" class="account-item" onclick={syncNow} disabled={!online}
                ><svg viewBox="0 0 24 24" aria-hidden="true"
                  ><path d="M20 11a8 8 0 0 0-14.6-4.5L4 8m0-4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16m0 4v-4h-4" /></svg
                ><span>{online ? $t('Sync now') : $t('Offline')}</span
                >{#if pending}<span class="account-count">{pending}</span>{/if}</button
              >
              <button type="button" class="account-item sign-out" onclick={logout}
                ><svg viewBox="0 0 24 24" aria-hidden="true"
                  ><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10" /></svg
                ><span>{$t('Sign out')}</span></button
              >
            </div>
          </div>{/if}
      </div>{:else if !onAuthPage}<a class="button login-link" href="/login">{$t('Login')}</a>{/if}
  </div>
</header>
{#if notice}<div class="notice" role="status">
    {$t(notice)}
    <button class="quiet" onclick={() => (notice = '')}>{$t('Close')}</button>
  </div>{/if}
{#if loading}<div class="nav-progress" role="progressbar" aria-label={$t('Loading…')}></div>{/if}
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
    <a href="mailto:yogilib108@gmail.com">{$t('Contact')}</a>
    <button class="quiet to-top" onclick={() => scrollTo({ top: 0, behavior: 'smooth' })}
      >{$t('Back to top')}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" /></svg></button
    >
  </nav>
</footer>
