<script lang="ts">
  import type { Snippet } from 'svelte';
  let {
    icon = 'search',
    title,
    children,
    actions,
  }: {
    icon?: 'search' | 'shelf' | 'download' | 'compass';
    title: string;
    children?: Snippet;
    actions?: Snippet;
  } = $props();
</script>

<div class="empty-state">
  <div class="empty-icon" aria-hidden="true">
    <svg viewBox="0 0 48 48">
      {#if icon === 'search'}<circle cx="21" cy="21" r="11" /><path
          d="m29 29 9 9"
        /><path d="M17 21h8" />{:else if icon === 'shelf'}<path
          d="M8 38h32"
        /><rect x="11" y="14" width="6" height="24" rx="1" /><rect
          x="19"
          y="10"
          width="6"
          height="28"
          rx="1"
        /><path
          d="m28 15 5-1.5 5 23.5-5 1.5z"
        />{:else if icon === 'download'}<path
          d="M24 10v20m0 0-7-7m7 7 7-7"
        /><path d="M10 30v6a2 2 0 0 0 2 2h24a2 2 0 0 0 2-2v-6" />{:else}<circle
          cx="24"
          cy="24"
          r="15"
        /><path d="m29.5 18.5-3.7 7.3-7.3 3.7 3.7-7.3z" />{/if}
    </svg>
  </div>
  <h2>{title}</h2>
  {#if children}<p>{@render children()}</p>{/if}
  {#if actions}<div class="empty-actions">{@render actions()}</div>{/if}
</div>
