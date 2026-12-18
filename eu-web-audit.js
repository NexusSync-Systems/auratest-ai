import { chromium } from 'playwright';
import { launchOptions } from './browser-options.js';
import { navigujAOver } from './http-status.js';
import { resolvePublicHttpTarget } from './ssrf-guard.js';
import { fetchPripnute } from './safe-fetch.js';
import { editorialEmoji, EU_WEB_AUDITS } from './eu-web-rules.js';

const MAX_RELATED_PAGES = 3;
const MAX_REQUESTS = 80;
const MAX_REDIRECTS = 5;

export function emojiReplacement(text) {
  return text.replace(new RegExp(editorialEmoji.source, 'gu'), '').replace(/ {2,}/g, ' ').trim();
}

function pageUrl(value, base) {
  const url = new URL(value, base);
  url.hash = '';
  return url;
}

function reportUrl(value) {
  const url = pageUrl(value);
  return url.origin + url.pathname;
}

export function relatedPageUrls(links, startUrl, pattern, visited, limit) {
  if (!pattern || limit <= 0) return [];
  const { origin } = new URL(startUrl);
  const candidates = new Set();

  for (const { href, label } of links) {
    let candidate;
    try {
      candidate = pageUrl(href, startUrl);
    } catch {
      continue;
    }
    if (candidate.origin !== origin || candidate.username || candidate.password) continue;
    if (pattern.test(label) || pattern.test(candidate.pathname)) {
      if (!visited.has(candidate.href)) candidates.add(candidate.href);
    }
    if (candidates.size >= limit) break;
  }
  return [...candidates];
}

async function fetchDocument(startUrl, scopeOrigin) {
  let url = pageUrl(startUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (scopeOrigin && url.origin !== scopeOrigin) throw new Error('Odkaz přesměrovává na jiný web.');
    const target = await resolvePublicHttpTarget(url.href);
    const response = await fetchPripnute(target, { timeoutMs: 5000 });
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) {
      return { url: target.url, response };
    }
    url = pageUrl(location, target.url);
  }
  throw new Error('Stránka překročila povolený počet přesměrování.');
}

function inspectDocument({ matchers, collectLinks }) {
  const evidence = Object.fromEntries(matchers.map(({ id, selector, pattern, flags }) => {
    const matcher = new RegExp(pattern, flags);
    const snippets = new Set();
    for (const element of Array.from(document.querySelectorAll(selector)).slice(0, 2500)) {
      if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const text = (element.innerText?.trim() || element.getAttribute('aria-label') ||
        element.getAttribute('alt') || element.getAttribute('placeholder') ||
        (element.type === 'submit' ? element.value : '') || '').replace(/\s+/g, ' ');
      if (text && text.length <= 260 && matcher.test(text)) snippets.add(text);
      if (snippets.size === 3) break;
    }
    return [id, [...snippets]];
  }));

  const links = collectLinks ? Array.from(document.querySelectorAll('a[href]')).slice(0, 1000)
    .filter((element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
    .map((element) => ({ href: element.href, label: element.innerText || element.getAttribute('aria-label') || '' })) : [];
  return { evidence, links };
}

/** Veřejné HTML bez přihlášení, spouštění skriptů a odesílání formulářů. */
export async function auditEuWebPage(url, slug) {
  const { title, rules, relatedLinks, effectiveFrom } = EU_WEB_AUDITS[slug];
  const browser = await chromium.launch(launchOptions());
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', javaScriptEnabled: false });
    await context.routeWebSocket('**/*', (socket) => socket.close());
    let requestCount = 0;
    const matchers = rules.filter(({ manual, externalMeasurement }) => !manual && !externalMeasurement).map(({ id, selector, pattern }) => ({
      id, selector, pattern: pattern.source, flags: pattern.flags,
    }));

    async function inspect(target, origin) {
      let inspectedUrl = target;
      let page;
      try {
        const document = await fetchDocument(target, origin);
        inspectedUrl = document.url;
        page = await context.newPage();
        await page.route('**/*', async (route, request) => {
          try {
            const method = request.method();
            const main = request.isNavigationRequest();
            if (main && (request.url() !== document.url || request.frame() !== page.mainFrame())) {
              return await route.abort();
            }
            if (!main && (++requestCount > MAX_REQUESTS || !['GET', 'HEAD'].includes(method))) {
              return await route.abort();
            }
            const response = main ? document.response
              : await fetchPripnute(await resolvePublicHttpTarget(request.url()), { method, timeoutMs: 5000 });
            if (response.status >= 300 && response.status < 400) return await route.abort();
            const headers = {};
            for (const name of ['content-type', 'content-security-policy', 'access-control-allow-origin']) {
              const value = response.headers.get(name);
              if (value) headers[name] = value;
            }
            await route.fulfill({ status: response.status, headers, body: await response.text() });
          } catch {
            await route.abort().catch(() => {});
          }
        });
        const { navigationError } = await navigujAOver(page, document.url, {
          waitUntil: 'domcontentloaded', timeout: 10000,
        });
        if (navigationError) return { url: inspectedUrl, error: 'Stránku se nepodařilo načíst.' };
        const data = await page.evaluate(inspectDocument, { matchers, collectLinks: Boolean(relatedLinks) });
        return { url: inspectedUrl, ...data };
      } catch {
        return { url: inspectedUrl, error: 'Stránku se nepodařilo načíst nebo přečíst.' };
      } finally {
        if (page) await page.close();
      }
    }

    const first = await inspect(url);
    const pages = [first];
    const visited = new Set([pageUrl(url).href, first.url]);
    if (relatedLinks && !first.error) {
      const origin = new URL(first.url).origin;
      const queue = relatedPageUrls(first.links, first.url, relatedLinks, visited, MAX_RELATED_PAGES);
      for (let attempt = 0; queue.length && attempt < MAX_RELATED_PAGES; attempt += 1) {
        const target = queue.shift();
        if (visited.has(target)) continue;
        visited.add(target);
        const page = await inspect(target, origin);
        if (!page.error && target !== page.url && visited.has(page.url)) continue;
        visited.add(page.url);
        pages.push(page);
        const remaining = MAX_RELATED_PAGES - attempt - 1 - queue.length;
        if (!page.error && remaining > 0) {
          queue.push(...relatedPageUrls(page.links, page.url, relatedLinks, new Set([...visited, ...queue]), remaining));
        }
      }
    }

    const incomplete = pages.some(({ error }) => Boolean(error));
    const measuredAt = new Date().toISOString();
    const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date(measuredAt));
    const preparation = Boolean(effectiveFrom && localDate < effectiveFrom);
    return {
      title, preparation,
      observedUrl: reportUrl(first.url),
      measuredAt,
      navigationError: first.error || null,
      scansRelatedPages: Boolean(relatedLinks),
      pages: pages.map(({ url: target, error }) => ({ url: reportUrl(target), error: error || null })),
      checks: rules.map(({ id, title: label, legalBasis, source, limits, manual, externalMeasurement }) => {
        const findings = pages.flatMap((page) =>
          (page.evidence?.[id] || []).map((text) => ({ text, url: reportUrl(page.url) })),
        ).slice(0, 6).map((finding) => {
          if (id !== 'web.editorial.emoji') return finding;
          const replacement = emojiReplacement(finding.text);
          return replacement ? { ...finding, replacement } : finding;
        });
        return {
          id, label, legalBasis, source, limits, findings,
          evidence: findings.map(({ text }) => text),
          state: manual ? 'manual-review' : externalMeasurement ? 'not-measured' : findings.length ? 'observed' : incomplete ? 'not-measured' : 'not-observed',
        };
      }),
    };
  } finally {
    await browser.close();
  }
}
