import { readFileSync } from 'fs';
import { join } from 'path';

// `import.meta` pod babel-jest není k dispozici, proto cesta od kořene
// projektu. `process.cwd()` je při běhu jestu vždy kořen repozitáře.
const KOREN = process.cwd();

/**
 * Verze Playwrightu musí sedět na čtyřech místech najednou.
 *
 * Běh v kontejneru končí na „Executable doesn't exist", když se tag image
 * rozejde s nainstalovaným balíčkem: image nese prohlížeče jedné verze,
 * `playwright-core` čeká jiné. #89 to srovnalo a připnulo verze bez caretu,
 * jenže shodu nehlídalo nic — jen komentáře v `ci.yml` a `dependabot.yml`.
 *
 * Projevilo se to u #114, které zvedlo jen tag v Dockerfile na 1.66.0, zatímco
 * `@playwright/test` zůstal na 1.64.1 v zablokované skupině #105. Prošlo by
 * zeleně a rozjezd by se tiše vrátil, protože CI image vůbec nestaví.
 *
 * Tenhle test ten rozjezd zachytí dřív než produkce.
 */

const balicek = JSON.parse(readFileSync(join(KOREN, 'package.json'), 'utf8'));
const dockerfile = readFileSync(join(KOREN, 'Dockerfile'), 'utf8');

const TAG = /mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-\w+/g;

describe('verze Playwrightu drží pohromadě', () => {
  const zBalicku = {
    playwright: balicek.dependencies?.playwright,
    '@playwright/test': balicek.devDependencies?.['@playwright/test'],
    'overrides.playwright-core': balicek.overrides?.['playwright-core'],
  };

  it.each(Object.entries(zBalicku))('%s je připnutá přesně, bez caretu', (_, verze) => {
    expect(verze).toBeDefined();
    expect(verze).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('všechny tři záznamy v package.json mají touž verzi', () => {
    expect(new Set(Object.values(zBalicku)).size).toBe(1);
  });

  it('Dockerfile odkazuje na image aspoň jednou', () => {
    expect([...dockerfile.matchAll(TAG)].length).toBeGreaterThan(0);
  });

  it('každý tag v Dockerfile sedí s verzí z package.json', () => {
    const ocekavana = zBalicku.playwright;
    const tagy = [...dockerfile.matchAll(TAG)].map((m) => m[1]);
    for (const tag of tagy) {
      expect(tag).toBe(ocekavana);
    }
  });

  it('všechny tagy v Dockerfile jsou stejné mezi sebou', () => {
    const tagy = [...dockerfile.matchAll(TAG)].map((m) => m[1]);
    expect(new Set(tagy).size).toBe(1);
  });
});
