<script lang="ts">
  import ArchiveList from '$lib/components/ArchiveList.svelte';
  import Welcome from '$lib/components/Welcome.svelte';
  import { page } from '$app/stores';
  let { data } = $props();
</script>

<Welcome signedIn={!!$page.data.session?.user} />
<ArchiveList {data} />
