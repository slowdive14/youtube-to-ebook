/**
 * Gemini calls for the site's API routes, moving down a list of free models
 * when one can't answer — the site's counterpart of gemini_models.py.
 *
 * A learner is waiting on these, so the list starts at Flash-Lite, not at the
 * pipeline's Flash: on a free key Flash has taken minutes over two lines where
 * Lite takes a second. Free quota is per model, so a spent (429), overloaded
 * (5xx), missing (404) or stuck model hands the request to the next one.
 *
 * So does a 400, which is usually one model refusing a setting the others take.
 *
 * A problem with the key itself — depleted prepaid credits (402), an invalid or
 * barred key (401/403, or a 400 that says so) — would fail on every model, so it
 * is reported at once. That is what took translation and speaking feedback down
 * in December 2026: Vercel held the key of a prepaid project whose credits had
 * run out.
 */
const MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-2.5-flash-lite',
];

const KEY_REFUSED = new Set([401, 402, 403]);
const MODEL_TIMEOUT_MS = 20_000;

/** The least thinking a model accepts. 2.5 takes a zero budget and refuses
 *  levels; 3.5 Flash-Lite is the other way round. */
const leastThinking = (model: string) =>
  model.startsWith('gemini-2.') ? { thinkingBudget: 0 } : { thinkingLevel: 'MINIMAL' };

type GeminiRequest = { contents: unknown; generationConfig?: Record<string, unknown> };
export type GeminiAnswer = { ok: true; text: string } | { ok: false; message: string };

const BUSY = 'AI가 지금 혼잡해요. 잠시 뒤 다시 시도해 주세요.';
const KEY_PROBLEM = 'AI 키에 문제가 있어 답을 받지 못했어요. 사이트 설정(Vercel의 GEMINI_API_KEY)을 확인해 주세요.';

export async function askGemini(apiKey: string, request: GeminiRequest): Promise<GeminiAnswer> {
  for (const model of MODELS) {
    let res: Response;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        // The key goes in a header: a URL ends up in logs and error messages.
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          ...request,
          generationConfig: { ...request.generationConfig, thinkingConfig: leastThinking(model) },
        }),
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      });
    } catch (err) {
      console.error(`Gemini ${model} gave no answer:`, String(err).slice(0, 200));
      continue;
    }

    if (res.ok) {
      const data = await res.json();
      const parts: any[] = data?.candidates?.[0]?.content?.parts ?? [];
      // Thinking models may put a thought first; the answer is the last real part.
      const text = parts.filter((p) => !p.thought).pop()?.text ?? '';
      if (text.trim()) return { ok: true, text };
      console.error(`Gemini ${model} answered with nothing`);
      continue;
    }

    const detail = (await res.text()).slice(0, 400);
    console.error(`Gemini ${model} ${res.status}:`, detail);
    if (KEY_REFUSED.has(res.status) || /api key/i.test(detail)) {
      return { ok: false, message: KEY_PROBLEM };
    }
  }
  return { ok: false, message: BUSY };
}
