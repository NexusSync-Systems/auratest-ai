import { geoBlockConfigured, geoFindings } from '../geo-block-audit.js';

const visit = (country, status, url = 'https://shop.example/', language = 'en') => ({
  country, chain: [{ status, url, language }], error: null,
});

test('differences in access, redirect destination and language are recorded separately', () => {
  const results = geoFindings([
    visit('SE', 403),
    visit('DE', 200, 'https://shop.example/de/', 'de'),
  ]);
  expect(results.map(({ state }) => state)).toEqual(['observed', 'observed', 'observed']);
  expect(results[0].evidence[1]).toContain('SE · HTTP 403');
  expect(results[0].evidence[2]).toContain('DE · HTTP 200');
});

test('an unavailable point prevents comparison and a missing language only affects that check', () => {
  const se = visit('SE', 200);
  expect(geoFindings([se, { country: 'DE', chain: [], error: 'Offline' }])
    .map(({ state }) => state)).toEqual(['not-measured', 'not-measured', 'not-measured']);
  expect(geoFindings([se, visit('DE', 200, 'https://shop.example/', null)])
    .map(({ state }) => state)).toEqual(['not-observed', 'not-observed', 'not-measured']);
  expect(geoBlockConfigured({ GEO_BLOCK_LOCAL: 'SE' })).toBe(false);
  expect(geoBlockConfigured({ GEO_BLOCK_LOCAL: 'SE', GEO_BLOCK_PEER: 'DE' })).toBe(true);
});
