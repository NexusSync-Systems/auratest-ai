import { emojiReplacement, relatedPageUrls } from '../eu-web-audit.js';
import { rulesForAudit, verdictsForAudit } from '../audit-scope.js';

test('discovery selects matching same-origin documents once and respects the limit', () => {
  const start = 'https://shop.example/register';
  const links = [
    { href: '#privacy', label: 'Privacy' },
    { href: 'https://other.example/privacy', label: 'Privacy' },
    { href: 'https://user@shop.example/privacy', label: 'Privacy' },
    { href: '/faq', label: 'FAQ' },
    { href: '/privacy#retention', label: 'Legal notice' },
    { href: '/privacy#controller', label: 'Privacy' },
    { href: '/gdpr', label: 'Data protection' },
    { href: '/separate-policy', label: 'Privacy' },
  ];
  expect(relatedPageUrls(links, start, /privacy|data protection/i, new Set([start]), 2)).toEqual([
    'https://shop.example/privacy',
    'https://shop.example/gdpr',
  ]);
});

test('the registry and saved verdict retain the source URL without inferring compliance', () => {
  const slug = 'eu-privacy-notice';
  const id = 'eu.privacy.controller';
  const findings = [{ text: 'Správce osobních údajů', url: 'https://shop.example/privacy' }];
  const verdicts = verdictsForAudit(slug, { checks: [{ id, state: 'observed', findings }] });
  expect(rulesForAudit(slug)).toContain(`${id}.v1`);
  expect(verdicts.find(({ key }) => key === id)).toMatchObject({
    ok: null,
    findings,
    rationale: expect.stringContaining('https://shop.example/privacy'),
  });
  expect(verdicts.find(({ key }) => key === 'eu.privacy.legal-basis').state).toBe('not-measured');
});

test('Czech withdrawal records preparation and manual verification separately', () => {
  const slug = 'cz-withdrawal';
  const id = 'cz.withdrawal.receipt';
  const verdicts = verdictsForAudit(slug, {
    preparation: true,
    checks: [{ id, state: 'manual-review' }],
  });
  expect(rulesForAudit(slug)).not.toContain(`${id}.v1`);
  expect(verdicts.find(({ key }) => key === id)).toMatchObject({
    ok: null,
    state: 'manual-review',
    rationale: expect.stringMatching(/Kontrola připravenosti.*Vyžaduje ruční ověření/),
  });
});

test('editorial suggestions preserve text, numbers and plain symbols', () => {
  expect(emojiReplacement('🚀 Nákup 👩🏽‍💻 24/7 ©')).toBe('Nákup 24/7 ©');
  expect(emojiReplacement('🇨🇿 1️⃣')).toBe('');
});
