// AI reading aids: per-document summaries/explanations and archive questions
// answered with citations to archive documents. Output is generated reading
// help, never written back into the archive. The feature stays off until the
// server has ANTHROPIC_API_KEY; the key never reaches the browser or app.
import Anthropic from '@anthropic-ai/sdk';
import type { DB } from './db';
import { Failure, getDocument, documentRow, plainHTML } from './archive';
import type { User } from '../types';

export const AI_MODEL = 'claude-opus-5-5';
export type AIMode = 'summary' | 'explain';
export type AILanguage = 'en' | 'ne';
export type AISource = { id: string; title: string; quote: string };
export type AIAnswer = { text: string; sources: AISource[]; model: string };

// Minimal surface used here, so tests can inject a stand-in client.
type MessagesClient = {
  beta: {
    messages: {
      create: (
        body: Anthropic.Beta.MessageCreateParamsNonStreaming,
      ) => Promise<Anthropic.Beta.BetaMessage>;
    };
  };
};
let injected: MessagesClient | null = null;
let client: MessagesClient | null = null;
export function setAIClient(c: MessagesClient | null) {
  injected = c;
  cache.clear();
  usage.clear();
}
export function aiAvailable() {
  return Boolean(injected || process.env.ANTHROPIC_API_KEY);
}
function messages(): MessagesClient {
  if (injected) return injected;
  if (!process.env.ANTHROPIC_API_KEY)
    throw new Failure(503, 'AI reading aids are not configured');
  return (client ??= new Anthropic());
}

// Per-account hourly limit keeps cost predictable. In-process like the login
// limiter; multi-instance deployments need a shared store.
const HOURLY_LIMIT = Number(process.env.YOGILIB_AI_HOURLY_LIMIT || 30);
const usage = new Map<string, { count: number; until: number }>();
function spend(user: User) {
  const now = Date.now();
  const u = usage.get(user.id);
  if (u && u.until > now && u.count >= HOURLY_LIMIT)
    throw new Failure(429, 'AI limit reached. Try again later.');
  if (usage.size > 10000)
    for (const [k, v] of usage) if (v.until < now) usage.delete(k);
  usage.set(user.id, {
    count: u && u.until > now ? u.count + 1 : 1,
    until: u && u.until > now ? u.until : now + 3600_000,
  });
}

// Generated aids are keyed by document version so an edit invalidates them.
const cache = new Map<string, AIAnswer>();
function remember(key: string, value: AIAnswer) {
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
  return value;
}

const SYSTEM = `You are the reading companion of Yogilib, a digital archive of the works of Yogi Narharinath and of Nepal's historical documents, many in Nepali, Sanskrit or older scripts.
Ground every statement in the archive documents you are given. When they do not answer something, say so plainly instead of drawing on outside knowledge as if it were in the archive.
Quote original wording exactly, in its original script; never "correct" archaic spelling. Keep dates in the calendar the source uses (often Bikram Sambat) and say which calendar it is when that matters.
Write clear, compact prose with no headings or Markdown formatting.`;

const languageLine = (lang: AILanguage) =>
  lang === 'ne'
    ? 'Answer in Nepali (Devanagari).'
    : 'Answer in English. Keep names and quotations in their original script.';

const modePrompt: Record<AIMode, string> = {
  summary:
    'Summarise this archive document for a general reader in at most two short paragraphs: what it is, who wrote or issued it and when, and its main content.',
  explain:
    'Explain this archive document for a reader new to it: its historical and cultural context, difficult or archaic terms it uses, and why it matters. At most four short paragraphs.',
};

// Archive text is long-form; the model's 1M context holds a whole document, so
// it is sent complete. A ceiling only guards against pathological inputs.
const MAX_DOCUMENT_CHARS = 600_000;
function documentText(d: Record<string, any>) {
  const text =
    String(d.body_text || '') || plainHTML(String(d.body_html || ''));
  if (text.length > MAX_DOCUMENT_CHARS)
    throw new Failure(413, 'This document is too long for AI reading aids');
  const meta = [
    d.title && `Title: ${d.title}`,
    d.title_np && `Nepali title: ${d.title_np}`,
    d.orig_author && `Author: ${d.orig_author}`,
    d.orig_author_np && `Author (Nepali): ${d.orig_author_np}`,
    (d.orig_year || d.orig_month || d.orig_day) &&
      `Original date: ${[d.orig_year, d.orig_month, d.orig_day].filter(Boolean).join('-')}`,
    d.category && `Category: ${d.category}`,
    d.description && `Description: ${d.description}`,
  ]
    .filter(Boolean)
    .join('\n');
  return `${meta}\n\n${text || '(No transcribed text; only an original scan is stored.)'}`;
}

function sourceBlock(
  d: Record<string, any>,
): Anthropic.Beta.BetaRequestDocumentBlock {
  return {
    type: 'document',
    source: { type: 'text', media_type: 'text/plain', data: documentText(d) },
    title: String(d.title || d.title_np || `Document ${d.id}`).slice(0, 500),
    citations: { enabled: true },
  };
}

async function generate(
  docs: Record<string, any>[],
  instruction: string,
): Promise<AIAnswer> {
  let response: Anthropic.Beta.BetaMessage;
  try {
    response = await messages().beta.messages.create({
      model: AI_MODEL,
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [
        {
          role: 'user',
          content: [
            ...docs.map(sourceBlock),
            { type: 'text', text: instruction },
          ],
        },
      ],
    });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError)
      throw new Failure(429, 'The AI service is busy. Try again shortly.');
    if (e instanceof Anthropic.AuthenticationError)
      console.error('AI request failed: credentials rejected');
    else if (e instanceof Anthropic.APIError)
      console.error('AI request failed:', e.status);
    else console.error('AI request failed:', e instanceof Error ? e.name : '');
    throw new Failure(502, 'The AI service could not answer right now.');
  }
  if (response.stop_reason === 'refusal')
    throw new Failure(422, 'The AI service declined to answer this request.');
  let text = '';
  const seen = new Set<string>();
  const sources: AISource[] = [];
  for (const block of response.content) {
    if (block.type !== 'text') continue;
    text += block.text;
    for (const c of block.citations || []) {
      if (c.type !== 'char_location') continue;
      const d = docs[c.document_index];
      if (!d) continue;
      const key = `${d.id}:${c.cited_text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push({
        id: String(d.id),
        title: String(d.title || d.title_np || ''),
        quote: c.cited_text.trim().slice(0, 600),
      });
    }
  }
  if (response.stop_reason === 'max_tokens') text += ' …';
  return { text: text.trim(), sources, model: response.model };
}

export async function documentAid(
  db: DB,
  id: string,
  mode: unknown,
  lang: unknown,
  user: User,
) {
  if (mode !== 'summary' && mode !== 'explain')
    throw new Failure(400, 'Choose summary or explain');
  const language: AILanguage = lang === 'ne' ? 'ne' : 'en';
  const row = await getDocument(db, id);
  const key = `${id}:${documentRow(row).version}:${mode}:${language}`;
  const hit = cache.get(key);
  if (hit) return { ...hit, cached: true };
  messages();
  spend(user);
  const answer = await generate(
    [{ ...row, id }],
    `${modePrompt[mode]}\n${languageLine(language)}`,
  );
  return { ...remember(key, answer), cached: false };
}

// Candidate retrieval reuses the archive's own text search: whole question
// first, then its longest words, so a conversational question still finds
// matching documents. Semantic/vector retrieval can replace this later.
async function retrieve(db: DB, question: string, limit = 6) {
  const terms = [
    question,
    ...question
      .split(/[\s,.;:!?।॥()"'“”‘’]+/u)
      .filter((w) => [...w].length >= 3)
      .sort((a, b) => [...b].length - [...a].length)
      .slice(0, 6),
  ];
  const found = new Map<string, Record<string, any>>();
  for (const term of terms) {
    if (found.size >= limit) break;
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    const { rows } = await db.query(
      `SELECT * FROM documents WHERE to_tsvector('simple',COALESCE(title,'')||' '||COALESCE(title_np,'')||' '||COALESCE(description,'')||' '||COALESCE(body_text,'')) @@ plainto_tsquery('simple',$1) OR title ILIKE $2 OR title_np ILIKE $2 OR description ILIKE $2 OR body_text ILIKE $2 ORDER BY id DESC LIMIT $3`,
      [term, like, limit],
    );
    for (const r of rows) if (found.size < limit) found.set(String(r.id), r);
  }
  return [...found.values()];
}

export async function askArchive(
  db: DB,
  question: unknown,
  lang: unknown,
  user: User,
) {
  if (typeof question !== 'string' || !question.trim())
    throw new Failure(400, 'Ask a question');
  if (question.length > 1000) throw new Failure(400, 'Ask a shorter question');
  const language: AILanguage = lang === 'ne' ? 'ne' : 'en';
  const docs = await retrieve(db, question.trim());
  if (!docs.length)
    return {
      text: '',
      sources: [],
      model: '',
      searched: 0,
    };
  messages();
  spend(user);
  const answer = await generate(
    docs,
    `A reader asks: ${question.trim()}\n\nAnswer from the archive documents above, citing the passages you rely on. If they do not contain the answer, say so in one sentence and mention which documents come closest.\n${languageLine(language)}`,
  );
  return { ...answer, searched: docs.length };
}
