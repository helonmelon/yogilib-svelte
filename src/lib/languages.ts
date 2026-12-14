// Stored language codes ("ne-en", "sa+ne", "mixed") read as plain names.
const languageNames: Record<string, string> = {
  en: 'English',
  ne: 'Nepali',
  sa: 'Sanskrit',
  hi: 'Hindi',
  mixed: 'Mixed',
  other: 'Other',
};

/** Format a language code with a translate function, e.g. "Nepali + English". */
export function languageLabel(code: string | null | undefined, t: (key: string) => string) {
  return (code || '')
    .split(/[-+,\s]+/)
    .filter(Boolean)
    .map((part) => {
      const name = languageNames[part.toLowerCase()];
      return name ? t(name) : part;
    })
    .join(' + ');
}
