<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { goto, refreshAll } from '$app/navigation';
  import { t, dirty } from '#lib/i18n.ts';
  import { api, send } from '#lib/client/api.ts';
  import { categories, type ArchiveDocument } from '#lib/types.ts';
  import { MAX_UPLOAD_MB } from '#lib/limits.ts';
  import { preetiToUnicode } from '#lib/converters/preeti-unicode.js';
  import { itransToUnicode } from '#lib/converters/itrans-unicode.js';
  import OcrPanel from './OcrPanel.svelte';
  import 'quill/dist/quill.snow.css';
  let { doc = null }: { doc?: ArchiveDocument | null } = $props();
  let form = $state<Record<string, string>>(
    untrack(() => ({
      title: doc?.title || '',
      title_np: doc?.title_np || '',
      category: doc?.category || 'किताब',
      description: doc?.description || '',
      body_html: doc?.body_html || '',
      lang: doc?.lang || 'ne',
      script: doc?.script || 'देवनागरी',
      orig_author: doc?.orig_author || '',
      orig_author_np: doc?.orig_author_np || '',
      orig_year: doc?.orig_year || '',
      orig_month: doc?.orig_month || '',
      orig_day: doc?.orig_day || '',
      version: doc?.version || '',
    })),
  );
  let host: HTMLDivElement;
  let editor: any;
  let source = $state(false),
    converterChoice = $state(''),
    conversion = $state(''),
    converted = $derived(
      converterChoice === 'preeti'
        ? preetiToUnicode(conversion)
        : itransToUnicode(conversion),
    ),
    wordCount = $derived(
      form.body_html.replace(/<[^>]*>/g, ' ').trim()
        ? form.body_html
            .replace(/<[^>]*>/g, ' ')
            .trim()
            .split(/\s+/).length
        : 0,
    ),
    busy = $state(false),
    error = $state(''),
    file = $state<File | null>(null),
    ready = $state(false),
    npMode = $state('unicode');
  const labels: Record<string, string> = {
    title: 'Title',
    title_np: 'Nepali title',
    description: 'Description',
    orig_author: 'Original author',
    orig_author_np: 'Nepali author',
    orig_year: 'Original year',
    orig_month: 'Original month',
    orig_day: 'Original day',
  };
  onMount(() => {
    let active = true;
    import('quill')
      .then(({ default: Quill }) => {
        if (!active) return;
        editor = new Quill(host, {
          theme: 'snow',
          modules: {
            toolbar: [
              [{ header: [1, 2, 3, 4, false] }],
              [{ font: [] }, { size: ['small', false, 'large', 'huge'] }],
              ['bold', 'italic', 'underline', 'strike'],
              [{ color: [] }, { background: [] }],
              [{ script: 'sub' }, { script: 'super' }],
              [{ list: 'ordered' }, { list: 'bullet' }, { list: 'check' }],
              [{ indent: '-1' }, { indent: '+1' }, { align: [] }],
              ['blockquote', 'code-block', 'link', 'image'],
              ['clean'],
            ],
          },
        });
        // Load content without moving focus into the editor on page open.
        editor.setContents(
          editor.clipboard.convert({ html: form.body_html, text: '' }),
        );
        editor.on('text-change', () => {
          form.body_html = editor.root.innerHTML;
          dirty.set(true);
        });
        const labels: Record<string, string> = {
          bold: 'Bold',
          italic: 'Italic',
          underline: 'Underline',
          strike: 'Strike',
          color: 'Color',
          background: 'Background',
          align: 'Align',
          blockquote: 'Blockquote',
          'code-block': 'Code block',
          link: 'Link',
          clean: 'Clear formatting',
          header: 'Heading',
          font: 'Font',
          size: 'Size',
          script: 'Script',
          list: 'List',
          indent: 'Indent',
        };
        host.parentElement
          ?.querySelectorAll('.ql-toolbar button,.ql-toolbar .ql-picker')
          .forEach((c) => {
            for (const key in labels)
              if (c.classList.contains('ql-' + key)) {
                c.setAttribute('aria-label', labels[key]);
                c.setAttribute('title', labels[key]);
              }
          });
        ready = true;
        dirty.set(false);
      })
      .catch((e) => {
        error = e.message;
        source = true;
      });
    return () => {
      active = false;
      dirty.set(false);
    };
  });
  function toggle() {
    if (source && editor) editor.clipboard.dangerouslyPasteHTML(form.body_html);
    source = !source;
  }
  function insertText(text: string) {
    if (!text) return;
    if (editor && !source)
      editor.insertText(
        editor.getSelection()?.index ?? editor.getLength() - 1,
        text,
      );
    else
      form.body_html += text
        .split('\n')
        .map(
          (line) =>
            '<p>' +
            line
              .replaceAll('&', '&amp;')
              .replaceAll('<', '&lt;')
              .replaceAll('>', '&gt;') +
            '</p>',
        )
        .join('');
    dirty.set(true);
  }
  const insert = () => insertText(converted);
  let dragging = $state(false),
    fileInput = $state<HTMLInputElement>();
  const accepted = ['pdf', 'png', 'jpg', 'jpeg', 'webp'];
  function pick(f: File | null | undefined) {
    if (!f) return;
    const ext = f.name.split('.').pop()?.toLowerCase() || '';
    if (!accepted.includes(ext)) {
      error = 'Choose a PDF, PNG, JPEG or WebP file.';
      return;
    }
    if (f.size > MAX_UPLOAD_MB * 1024 * 1024) {
      error = `The file is larger than ${MAX_UPLOAD_MB} MB.`;
      return;
    }
    error = '';
    file = f;
    dirty.set(true);
  }
  function clearFile() {
    file = null;
    if (fileInput) fileInput.value = '';
  }
  const fileSize = (n: number) =>
    n < 1024 * 1024
      ? `${Math.max(1, Math.round(n / 1024))} KB`
      : `${(n / 1024 / 1024).toFixed(1)} MB`;
  async function submit() {
    busy = true;
    error = '';
    try {
      let result;
      if (doc) result = await send(`documents/${doc.id}`, form, 'PUT');
      else {
        const data = new FormData();
        for (const [k, v] of Object.entries(form)) data.set(k, v);
        if (file) data.set('file', file);
        result = await api('documents', { method: 'POST', body: data });
      }
      dirty.set(false);
      await refreshAll();
      await goto('/document/' + result.id);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<section class="editor-page">
  <header class="editor-heading">
    <span class="eyebrow">YOGILIB / CONTRIBUTE</span>
    <h1>{$t(doc ? 'Edit document' : 'Upload document')}</h1>
    {#if doc}<p class="editor-subtitle">{doc.title_np || doc.title}</p>{/if}
  </header>
  <form
    onsubmit={(e) => {
      e.preventDefault();
      submit();
    }}
    oninput={() => dirty.set(true)}
  >
    <div class="card form-section">
      <div class="section-head">
        <h2><span class="step" aria-hidden="true">1</span>{$t('Details')}</h2>
        <div class="np-mode">
          <span id="np-mode-label">{$t('Nepali typing')}</span>
          <div class="segmented" role="group" aria-labelledby="np-mode-label">
            {#each [['unicode', 'Unicode'], ['preeti', 'Preeti']] as [v, l]}<button
                type="button"
                aria-pressed={npMode === v}
                onclick={() => (npMode = v)}>{l}</button
              >{/each}
          </div>
        </div>
      </div>
      <div class="field-grid">
        {#each ['title', 'title_np'] as key}<label
            >{$t(labels[key])}{#if key === 'title'}<span
                class="required"
                aria-hidden="true">*</span
              >{/if}<input
              bind:value={form[key]}
              required={key === 'title'}
              lang={key === 'title_np' ? 'ne' : undefined}
              oninput={(e) => {
                if (key === 'title_np' && npMode === 'preeti')
                  form[key] = preetiToUnicode(e.currentTarget.value);
              }}
            /></label
          >{/each}
      </div>
      <div class="field-grid three">
        <label
          >{$t('Category')}<select bind:value={form.category}
            >{#each categories.slice(1) as c}<option value={c}>{$t(c)}</option
              >{/each}</select
          ></label
        ><label
          >{$t('Language')}<select bind:value={form.lang}
            >{#each [['en', 'English'], ['ne', 'नेपाली'], ['sa', 'संस्कृत'], ['ne-sa', 'नेपाली + संस्कृत'], ['mixed', 'Mixed'], ['other', 'Other']] as [v, l]}<option
                value={v}>{l}</option
              >{/each}{#if !['en', 'ne', 'sa', 'ne-sa', 'mixed', 'other'].includes(form.lang)}<option
                value={form.lang}>{form.lang}</option
              >{/if}</select
          ></label
        ><label
          >{$t('Script')}<input
            bind:value={form.script}
            list="scripts"
          /><datalist id="scripts"
            ><option>देवनागरी</option><option>Latin/Roman</option><option
              >Latin IAST</option
            ><option>Mixed</option></datalist
          ></label
        >
      </div>
      <label class="last"
        >{$t('Description')}<textarea bind:value={form.description} rows="3"
        ></textarea></label
      >
    </div>
    <div class="card form-section">
      <div class="section-head">
        <h2>
          <span class="step" aria-hidden="true">2</span>{$t('Original source')}
        </h2>
      </div>
      <div class="field-grid">
        {#each ['orig_author', 'orig_author_np'] as key}<label
            >{$t(labels[key])}<input
              bind:value={form[key]}
              lang={key === 'orig_author_np' ? 'ne' : undefined}
              oninput={(e) => {
                if (key === 'orig_author_np' && npMode === 'preeti')
                  form[key] = preetiToUnicode(e.currentTarget.value);
              }}
            /></label
          >{/each}
      </div>
      <div class="field-grid three dates">
        {#each ['orig_year', 'orig_month', 'orig_day'] as key}<label
            >{$t(labels[key])}<input bind:value={form[key]} /></label
          >{/each}
      </div>
      <p class="muted hint">{$t('Upload date is recorded automatically.')}</p>
    </div>
    <div class="card form-section">
      <div class="section-head">
        <h2><span class="step" aria-hidden="true">3</span>{$t('Text')}</h2>
        <div class="editor-tabs">
          <div class="segmented" role="group" aria-label={$t('Editor mode')}>
            <button
              type="button"
              aria-pressed={!source}
              onclick={() => {
                if (source) toggle();
              }}>{$t('Visual editor')}</button
            ><button
              type="button"
              aria-pressed={source}
              onclick={() => {
                if (!source) toggle();
              }}>{$t('HTML source')}</button
            >
          </div>
          <select
            class="editor-converter-toggle"
            aria-label="Script converter"
            bind:value={converterChoice}
            ><option value="">Script converter</option><option value="preeti"
              >Preeti → Unicode</option
            ><option value="itrans">ITRANS → देवनागरी</option></select
          >
        </div>
      </div>
      <div
        class="editor-shell"
        class:hidden={source}
        lang={form.lang}
        spellcheck={form.lang === 'en'}
      >
        <div bind:this={host}></div>
        {#if !ready}<div class="editor-skeleton" aria-hidden="true">
            <span></span><span></span><span></span>
          </div>{/if}
      </div>
      {#if source}<label class="last"
          ><span class="sr-only">HTML source</span><textarea
            class="source-editor"
            bind:value={form.body_html}
            rows="18"
            spellcheck="false"></textarea></label
        >{/if}{#if !ready && !source}<p class="sr-only" role="status">
          {$t('Loading…')}
        </p>{/if}
      <div class="editor-count">
        {wordCount}
        {$t(wordCount === 1 ? 'word' : 'words')}
      </div>
    </div>
    {#if converterChoice}<div class="card form-section converter">
        <div class="section-head">
          <h2>{$t('Script converter')}</h2>
        </div>
        <div class="field-grid">
          <label
            >{$t('Input')}<textarea bind:value={conversion} rows="5"
            ></textarea></label
          ><label
            >{$t('Unicode')}<textarea
              value={converted}
              readonly
              rows="5"
              lang="ne"></textarea></label
          >
        </div>
        <button type="button" onclick={insert}
          >{$t('Insert into editor')}</button
        >
      </div>{/if}
    {#if !doc}<div class="card form-section">
        <div class="section-head">
          <h2>
            <span class="step" aria-hidden="true">4</span>{$t('Original file')}
          </h2>
          <span class="optional">{$t('Optional')}</span>
        </div>
        <div
          class="dropzone"
          class:dragging
          class:has-file={file}
          role="group"
          aria-label={$t('Original file')}
          ondragover={(e) => {
            e.preventDefault();
            dragging = true;
          }}
          ondragleave={() => (dragging = false)}
          ondrop={(e) => {
            e.preventDefault();
            dragging = false;
            pick(e.dataTransfer?.files?.[0]);
          }}
        >
          {#if file}<div class="file-chip">
              <svg viewBox="0 0 24 24" aria-hidden="true"
                ><path
                  d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"
                /><path d="M14 3v5h5" /></svg
              ><span class="file-meta"
                ><strong>{file.name}</strong><small
                  >{file.name.split('.').pop()?.toUpperCase()} · {fileSize(
                    file.size,
                  )}</small
                ></span
              ><button type="button" class="quiet" onclick={clearFile}
                >{$t('Remove')}</button
              >
            </div>{:else}<label class="drop-label"
              ><svg viewBox="0 0 24 24" aria-hidden="true"
                ><path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5" /><path
                  d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"
                /></svg
              ><span class="drop-title"
                >{$t('Drop the scan or PDF here')}
                <span class="drop-browse">{$t('or browse')}</span></span
              ><span class="muted"
                >PDF, PNG, JPEG, WebP · {MAX_UPLOAD_MB} MB</span
              ><input
                class="drop-input"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp"
                bind:this={fileInput}
                onchange={(e) => pick(e.currentTarget.files?.[0])}
              /></label
            >{/if}
        </div>
      </div>
      <OcrPanel original={file} oninsert={insertText} />{/if}
    <div class="form-actions">
      {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
      <a class="button" href={doc ? '/document/' + doc.id : '/'}
        >{$t('Cancel')}</a
      ><button class="primary" disabled={busy}
        >{#if busy}<span class="spinner" aria-hidden="true"></span>{$t(
            'Saving…',
          )}{:else}{$t(doc ? 'Save changes' : 'Upload document')}{/if}</button
      >
    </div>
  </form>
</section>
