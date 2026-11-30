import { error, redirect } from '@sveltejs/kit';
import { api } from '$lib/client/api';
import type { ArchiveEvent } from '$lib/server/journal';
export const load = async ({ fetch, url, parent }: any) => {
  const { session } = await parent();
  if (!session.user) redirect(303, '/login');
  if (session.user.role !== 'admin') error(403, 'Forbidden');
  const before = url.searchParams.get('before');
  return {
    events: await api<ArchiveEvent[]>(
      'journal' + (before ? '?before=' + encodeURIComponent(before) : ''),
      {},
      fetch,
    ),
  };
};
