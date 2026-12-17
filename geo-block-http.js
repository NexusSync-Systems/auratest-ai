import { resolvePublicHttpTarget } from './ssrf-guard.js';
import { fetchPripnute } from './safe-fetch.js';

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function safeLocation(value) {
  const url = new URL(value);
  return url.origin + url.pathname;
}

/** Observe a fresh public HTTP visit without sending credentials or cookies. */
export async function observeGeoVisit(url) {
  const chain = [];
  const deadline = Date.now() + 12000;
  let next = url;
  try {
    for (let hop = 0; hop <= 5; hop += 1) {
      const target = await resolvePublicHttpTarget(next);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const response = await fetchPripnute(target, {
        timeoutMs: remaining,
        headers: {
          'Accept-Language': 'en',
          'User-Agent': 'NexusSync-Web-Assurance/1.0',
        },
      });
      const language = response.headers.get('content-language');
      chain.push({
        url: safeLocation(target.url),
        status: response.status,
        language: language?.slice(0, 100) || null,
      });
      const location = response.headers.get('location');
      if (!redirectStatuses.has(response.status) || !location) return { chain, error: null };
      next = new URL(location, target.url).href;
    }
  } catch {
    return { chain, error: 'Návštěvu se nepodařilo dokončit.' };
  }
  return { chain, error: 'Návštěva překročila časový limit nebo počet přesměrování.' };
}
