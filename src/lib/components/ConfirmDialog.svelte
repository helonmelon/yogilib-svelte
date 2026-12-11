<script lang="ts">
  import { t } from '$lib/i18n';
  let {
    open = false,
    title,
    message,
    busy = false,
    tone = 'danger',
    confirmLabel = 'Delete',
    busyLabel = 'Deleting…',
    onconfirm,
    oncancel,
  } = $props<{
    open: boolean;
    title: string;
    message: string;
    busy?: boolean;
    // 'restore' is for reversible actions: calmer icon and a primary button.
    tone?: 'danger' | 'restore';
    confirmLabel?: string;
    busyLabel?: string;
    onconfirm: () => void;
    oncancel: () => void;
  }>();
  // Start on the safe choice so Enter never deletes by accident.
  const focusOnOpen = (node: HTMLElement) => {
    const previous = document.activeElement as HTMLElement | null;
    node.focus();
    return { destroy: () => previous?.focus?.() };
  };
  const onkeydown = (event: KeyboardEvent) => {
    if (open && event.key === 'Escape' && !busy) oncancel();
  };
</script>

<svelte:window {onkeydown} />
{#if open}
  <div class="modal-backdrop" role="presentation" onclick={() => !busy && oncancel()}>
    <div
      class="modal-card"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-message"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.key !== 'Escape' && e.stopPropagation()}
    >
      <span class="modal-icon" class:restore={tone === 'restore'} aria-hidden="true"
        ><svg viewBox="0 0 24 24"
          >{#if tone === 'restore'}<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2" />{:else}<path
              d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"
            />{/if}</svg
        ></span
      >
      <h2 id="confirm-title">{$t(title)}</h2>
      <p id="confirm-message">{$t(message)}</p>
      <div class="modal-actions">
        <button class="button" use:focusOnOpen onclick={oncancel} disabled={busy}>{$t('Cancel')}</button>
        <button
          class={tone === 'restore' ? 'button primary' : 'danger solid'}
          onclick={onconfirm}
          disabled={busy}>{busy ? $t(busyLabel) : $t(confirmLabel)}</button
        >
      </div>
    </div>
  </div>
{/if}
