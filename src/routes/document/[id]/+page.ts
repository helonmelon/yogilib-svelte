import { browser } from '$app/env';
import { api, APIError } from '#lib/client/api.ts';
import { getCached } from '#lib/client/offline.ts';
import { error } from '@sveltejs/kit';
export const load = async ({ params, fetch }: any) => {
  // /document/<id>@<version> is a citation pinned to one exact text.
  const [id, version] = String(params.id).split('@');
  try {
    if (version !== undefined) {
      const r = await api(`documents/${id}/at/${version}`, {}, fetch);
      return { doc: r.doc, pinned: r.pinned, fromDownload: false };
    }
    return {
      doc: await api('documents/' + id, {}, fetch),
      pinned: null,
      fromDownload: false,
    };
  } catch (e) {
    if (browser && version === undefined && !(e instanceof APIError)) {
      const doc = await getCached(id);
      if (doc) return { doc, pinned: null, fromDownload: true };
    }
    if (e instanceof APIError) error(e.status, e.message);
    error(
      503,
      'This work is not available offline. Download it while connected.',
    );
  }
};
