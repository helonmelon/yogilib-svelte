<script lang="ts">
  import { t } from '#lib/i18n.ts';
  import type { OcrMode } from '#lib/ocr/pipeline.ts';

  let {
    original = null,
    oninsert,
  }: { original?: File | null; oninsert: (text: string) => void } = $props();

  const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  let picked = $state<File | null>(null),
    mode = $state<OcrMode>('print'),
    status = $state(''),
    error = $state(''),
    busy = $state(false),
    text = $state(''),
    done = $state(false);
  const originalImage = $derived(
    original && IMAGE_TYPES.includes(original.type) ? original : null,
  );
  const source = $derived(picked ?? originalImage);

  async function read() {
    if (!source || busy) return;
    busy = true;
    error = '';
    done = false;
    status = $t('Preparing OCR model…');
    try {
      const { ocrImage } = await import('#lib/ocr/web.ts');
      const result = await ocrImage(source, mode, (n, total) => {
        status = `${$t('Reading lines…')} ${n} / ${total}`;
      });
      text = result.text;
      done = true;
      const n = result.lines.filter((l) => l.text).length;
      status = n
        ? `${n} ${$t(n === 1 ? 'line read' : 'lines read')} · ${((result.ms.detect + result.ms.read) / 1000).toFixed(1)} s`
        : $t('No text found.');
    } catch (e) {
      status = '';
      error = (e as Error).message || 'OCR failed';
    } finally {
      busy = false;
    }
  }
</script>

<div class="card ocr-panel">
  <h2>{$t('Read text from an image')}</h2>
  <p class="muted">
    {$t(
      'Nepali and English, printed or handwritten. Runs on this device: the image is not sent anywhere for this step.',
    )}
  </p>
  <div class="ocr-controls">
    <label
      >{$t('Image')}<input
        type="file"
        accept=".png,.jpg,.jpeg,.webp"
        onchange={(e) => {
          picked = e.currentTarget.files?.[0] || null;
          done = false;
        }}
      /></label
    >
    <label
      >{$t('Kind of text')}<select bind:value={mode}
        ><option value="print">{$t('Printed')}</option><option
          value="handwriting">{$t('Handwritten')}</option
        ></select
      ></label
    >
    <button type="button" onclick={read} disabled={!source || busy}
      >{$t(busy ? 'Reading…' : 'Read text')}</button
    >
  </div>
  {#if !picked && originalImage}<p class="muted">
      {$t('Using the original file.')}
    </p>{:else if !source}<p class="muted">
      {$t('Choose a PNG, JPEG or WebP image, or use one as the original file.')}
    </p>{/if}
  <p class="muted" aria-live="polite">{status}</p>
  {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
  {#if done && text}<label
      >{$t('Recognized text')}<textarea
        bind:value={text}
        rows="8"
        lang="ne"
        spellcheck="false"></textarea></label
    >
    <button type="button" onclick={() => oninsert(text)}
      >{$t('Insert into editor')}</button
    >{/if}
  <p class="muted">
    {$t(
      'sanoOCR v0.2 by Ampixa Labs is a research preview: check every line against the original. The first read downloads about 8 MB.',
    )}
  </p>
</div>
