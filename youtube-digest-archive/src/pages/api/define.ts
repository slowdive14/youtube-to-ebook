export const prerender = false;

import type { APIRoute } from 'astro';
import { askGemini } from '../../lib/gemini';
import { refuse } from '../../lib/guard';

export const POST: APIRoute = async ({ request }) => {
  const refused = refuse(request);
  if (refused) return refused;

  const apiKey = process.env.GEMINI_API_KEY || import.meta.env.GEMINI_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'API key not configured' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: { text: string; context?: string };
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid request' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { text } = body;
  const context = typeof body.context === 'string' ? body.context.slice(0, 900) : '';
  if (typeof text !== 'string' || !text.trim() || text.length > 500) {
    return new Response(JSON.stringify({ error: 'Text required (max 500 chars)' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const isWord = text.trim().split(/\s+/).length <= 3;
  // The Korean article can be selected too; then the learner wants the English.
  const isKorean = /[가-힣]/.test(text);

  const prompt = isKorean
    ? `You are a Korean-English translation assistant for Korean learners of English.

The user selected: "${text}"
${context ? `Context: "${context}"` : ''}

Respond in this exact format (no markdown, plain text):
[영어] (Natural English for the selected text as it is used in this context)
[표현] (1 sentence in Korean on the key English expression or nuance)

Keep it concise.`
    : isWord
    ? `You are an English-Korean dictionary assistant for Korean learners.

The user selected: "${text}"
${context ? `Context: "${context}"` : ''}

You MUST respond with ALL 3 lines below. No markdown, plain text only:
[발음] IPA notation + Korean pronunciation (e.g. /kənfrʌ́nt/ 컨프런트)
[뜻] Korean meaning, 1-2 meanings max
[문맥] 1 sentence in Korean: what it means in this specific context

Output ALL 3 lines. Do not stop after the first line.`
    : `You are an English-Korean translation assistant for Korean learners.

The user selected this passage: "${text}"
${context ? `Surrounding context: "${context}"` : ''}

Respond in this exact format (no markdown, plain text):
[해석] (Natural Korean translation of the selected text)
[핵심] (1 sentence explaining the key point or nuance in Korean)

Keep it concise. No English explanations.`;

  const answer = await askGemini(apiKey, {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.3, maxOutputTokens: isWord ? 512 : 1024 },
  });

  return new Response(JSON.stringify(answer.ok ? { result: answer.text } : { error: answer.message }), {
    status: answer.ok ? 200 : 502,
    headers: { 'Content-Type': 'application/json' },
  });
};
