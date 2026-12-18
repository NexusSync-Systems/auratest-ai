import { spawn } from 'node:child_process';
import { observeGeoVisit } from './geo-block-http.js';
import { EU_WEB_AUDITS } from './eu-web-rules.js';

const peerUnavailable = { chain: [], error: 'Vzdálený měřicí bod je nedostupný.' };

export function geoBlockConfigured(env = process.env) {
  return env.GEO_BLOCK_PEER === 'DE' && env.GEO_BLOCK_LOCAL === 'SE';
}

function observePeer(url) {
  return new Promise((resolve) => {
    const child = spawn('ssh', ['-F', '/run/geo-probe/ssh_config', 'geo-block-probe'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 16000,
    });
    let output = '';
    child.stdin.on('error', () => resolve(peerUnavailable));
    child.on('error', () => resolve(peerUnavailable));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.length > 24000) {
        child.kill();
        resolve(peerUnavailable);
      }
    });
    child.on('close', (code) => {
      try {
        if (code !== 0) return resolve(peerUnavailable);
        const result = JSON.parse(output);
        resolve(Array.isArray(result.chain) ? result : peerUnavailable);
      } catch {
        resolve(peerUnavailable);
      }
    });
    child.stdin.end(JSON.stringify({ url }));
  });
}

export function geoFindings(visits) {
  const complete = visits.every(({ chain, error }) => !error && chain.length);
  const routes = visits.map(({ chain }) => chain.map(({ url }) => url).join(' → '));
  const outcomes = visits.map(({ chain }) => chain.at(-1));
  const countries = visits.map(({ country }) => country);
  const evidence = visits.map(({ country, chain, error }) => {
    const hops = chain.map(({ url, status, language }) =>
      `HTTP ${status} ${url}${language ? ` [Content-Language: ${language}]` : ''}`);
    return `${country} · ${[...hops, error].filter(Boolean).join(' → ')}`;
  });

  function describe(id, detail, different, comparable = complete) {
    const state = !comparable ? 'not-measured' : different ? 'observed' : 'not-observed';
    return { id, state, evidence: [detail, ...evidence] };
  }

  return [
    describe('eu.geo.access', `Porovnání koncových stavů HTTP z bodů ${countries.join(' a ')}.`,
      outcomes[0]?.status !== outcomes[1]?.status),
    describe('eu.geo.redirect', 'Porovnání cesty a cíle přesměrování.', routes[0] !== routes[1]),
    describe('eu.geo.language', 'Porovnání deklarovaného jazyka odpovědi.',
      outcomes[0]?.language !== outcomes[1]?.language,
      complete && Boolean(outcomes[0]?.language && outcomes[1]?.language)),
  ];
}

export async function auditGeoBlocking(url) {
  const { title, rules } = EU_WEB_AUDITS['eu-geo-blocking'];
  const [local, peer] = geoBlockConfigured()
    ? await Promise.all([observeGeoVisit(url), observePeer(url)])
    : [peerUnavailable, peerUnavailable];
  const visits = [{ country: 'SE', ...local }, { country: 'DE', ...peer }];
  const results = geoFindings(visits);
  const target = new URL(url);
  return {
    title,
    observedUrl: target.origin + target.pathname,
    measuredAt: new Date().toISOString(),
    navigationError: !geoBlockConfigured() ? 'Sken vyžaduje dva nakonfigurované měřicí body v různých zemích.' : null,
    measurementNotes: 'Dvě veřejné HTTP návštěvy se stejnou jazykovou preferencí. Výsledek vyžaduje ověření důvodu zjištěného rozdílu, případného souhlasu a možnosti návratu na původní verzi.',
    checks: rules.map(({ id, title: label, legalBasis, source, limits }) => ({
      label, legalBasis, source, limits,
      ...results.find((result) => result.id === id),
    })),
  };
}
