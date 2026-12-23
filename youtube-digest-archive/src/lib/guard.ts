/**
 * Keeps the AI routes for this site's own pages.
 *
 * They answer without a login and spend the owner's Gemini quota, so anyone who
 * knew the address could use them up. Requests must come from this site (a
 * browser states the page's origin on every POST) and one visitor gets a
 * limited number a minute.
 *
 * This turns away other sites and casual scripts, not a determined attacker: a
 * script can forge the header, and the count is per server instance. The key
 * behind it is a free-tier one, so the worst case is a day's quota, not a bill.
 */
const WINDOW_MS = 60_000;
const PER_WINDOW = 20;
const seen = new Map<string, number[]>();

const refusal = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json' } });

export function refuse(request: Request, now = Date.now()): Response | null {
  // On Vercel request.url is localhost; the public host is in this header.
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  let origin = '';
  try {
    origin = new URL(request.headers.get('origin') ?? '').host;
  } catch {
    /* no origin: not one of our pages */
  }
  if (!origin || origin !== host) return refusal(403, '이 사이트에서만 쓸 수 있어요.');

  const visitor = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local';
  const recent = (seen.get(visitor) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= PER_WINDOW) return refusal(429, '요청이 너무 잦아요. 잠시 뒤 다시 시도해 주세요.');
  recent.push(now);
  if (seen.size > 5000) seen.clear();
  seen.set(visitor, recent);
  return null;
}
