<script lang="ts">
  import { page } from '$app/stores';
  import { t } from '$lib/i18n';
  const status = $derived($page.status);
  const heading = $derived(
    status === 404
      ? 'Page not found'
      : status === 403
        ? 'You don’t have access to this page'
        : status === 401
          ? 'Please sign in to continue'
          : 'Something went wrong',
  );
  const detail = $derived(
    status === 404
      ? 'The page may have moved, or the link may be mistyped.'
      : status === 403
        ? 'Your account doesn’t have permission for this page.'
        : status === 401
          ? 'This page is only available to signed-in contributors.'
          : $page.error?.message || 'Please try again in a moment.',
  );
</script>

<svelte:head><title>{status} · Yogilib</title></svelte:head>
<section class="error-page">
  <p class="error-code" aria-hidden="true">{status}</p>
  <h1>{$t(heading)}</h1>
  <p class="error-detail">{$t(detail)}</p>
  <div class="error-actions">
    {#if status === 401}<a class="button primary" href="/login"
        >{$t('Sign in')}</a
      >{/if}
    <a class="button {status === 401 ? '' : 'primary'}" href="/"
      >{$t('Back to archive')}</a
    >
    <button class="quiet" onclick={() => history.back()}>{$t('Go back')}</button
    >
  </div>
  {#if status === 404}<form
      class="search error-search"
      method="GET"
      action="/"
      role="search"
    >
      <label class="sr-only" for="error-query">{$t('Search')}</label><svg
        class="search-icon"
        viewBox="0 0 24 24"
        width="18"
        height="18"
        aria-hidden="true"
        ><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg
      ><input
        id="error-query"
        name="q"
        type="search"
        placeholder={$t('Search the archive')}
      /><button class="primary search-submit"
        ><svg
          class="search-submit-icon"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg
        ><span class="search-submit-label">{$t('Search')}</span></button
      >
    </form>{/if}
</section>
