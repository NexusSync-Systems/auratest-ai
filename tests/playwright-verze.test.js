import { readFileSync } from 'fs';
import { join } from 'path';
import { execFileSync } from 'child_process';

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
const TAG_S_DISTRIBUCI = /mcr\.microsoft\.com\/playwright:v\d+\.\d+\.\d+-(\w+)/g;

/**
 * Distribuce s glibc starší než 2.38, kde se nenačte hotová binárka
 * `sqlite3` 6.0.x (staví se na Ubuntu 24.04, chce GLIBC_2.38).
 *   bionic = 18.04 (2.27) · focal = 20.04 (2.31) · jammy = 22.04 (2.35)
 * Noble je 24.04 s glibc 2.39.
 */
const STARA_GLIBC = ['bionic', 'focal', 'jammy'];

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

describe('image sedí s nativní binárkou sqlite3', () => {
  const distribuce = [...dockerfile.matchAll(TAG_S_DISTRIBUCI)].map((m) => m[1]);
  const sqliteMajor = Number(
    String(balicek.dependencies?.sqlite3 ?? '').replace(/^[^0-9]*/, '').split('.')[0],
  );

  it('z Dockerfile jde distribuci vůbec vyčíst', () => {
    expect(distribuce.length).toBeGreaterThan(0);
    expect(Number.isFinite(sqliteMajor)).toBe(true);
  });

  it('builder i runtime stojí na téže distribuci', () => {
    expect(new Set(distribuce).size).toBe(1);
  });

  it('se sqlite3 6+ nesmí image stát na glibc starší než 2.38', () => {
    // Tohle je skutečná závada, která se stala: #123 zvedlo sqlite3 na 6,
    // #124 nechalo tag na `jammy`, a dohromady vznikl image, kde `npm ci`
    // skončí nulou a teprve běh spadne na `version 'GLIBC_2.38' not found`.
    //
    // CI image nestaví, takže to nezachytila žádná kontrola. Odtud ten test.
    //
    // Druhou vrstvu drží `check-runtime.mjs`: ten binárku při sestavení
    // image doopravdy načte, takže chytí i nesoulad, který tenhle statický
    // test předvídat nemůže (jiný balíček, jiný požadavek na glibc).
    // Viz describe níž.
    if (sqliteMajor < 6) return;
    for (const d of distribuce) {
      expect(STARA_GLIBC).not.toContain(d);
    }
  });
});

describe('sestavení image kontroluje nativní binárku', () => {
  // Statický test výš hlídá jen to, co jde vyčíst z `Dockerfile`: tag
  // distribuce proti major verzi sqlite3. Nesoulad u jiného nativního
  // balíčku, nebo u sqlite3 s jiným požadavkem na glibc, by minul.
  //
  // Proto `check-runtime.mjs` binárku doopravdy načte a vykoná na ní dotaz.
  // `Dockerfile` ten skript pouští při sestavení, takže vadný image vůbec
  // nevznikne — a to i mimo CI, třeba při ručním buildu na serveru.
  const skript = readFileSync(join(KOREN, 'scripts', 'check-runtime.mjs'), 'utf8');

  it('check-runtime nativní binárku sqlite3 načítá', () => {
    // Skript je ESM, takže CJS modul načítá přes `createRequire`.
    expect(skript).toMatch(/createRequire\([^)]*\)\(['"]sqlite3['"]\)/);
  });

  it('na binárce taky vykoná dotaz, nejen ji načte', () => {
    // Načtení je hlavní past, ale samo nedokazuje, že binárka funguje.
    expect(skript).toMatch(/CREATE TABLE/);
  });

  it('databáze kontroly je v paměti, takže nic nezapisuje', () => {
    // Pravidlo projektu: testy ani kontroly nesmí sahat na skutečná data
    // ani na ledger. Jiná cesta k databázi by to porušila.
    const databaze = skript.match(/new sqlite3\.Database\(([^)]*)\)/g) || [];
    expect(databaze.length).toBeGreaterThan(0);
    for (const d of databaze) expect(d).toContain(':memory:');
  });

  it('chybějící balíček je upozornění, ne vada prostředí', () => {
    // Rozlišení je schválně: kdo pustí skript bez `npm ci`, nemá vadné
    // prostředí. Kdyby i tohle končilo nenulově, ztratila by nenulová
    // návratová hodnota svůj význam.
    expect(skript).toMatch(/MODULE_NOT_FOUND/);
    expect(skript).toMatch(/UPOZORNĚNÍ/);
  });

  it('Dockerfile ten skript při sestavení pouští', () => {
    // Bez tohohle řádku je celá pojistka mrtvá, aniž by to bylo poznat.
    expect(dockerfile).toMatch(/RUN\s+node\s+scripts\/check-runtime\.mjs/);
  });

  it('a na tomhle stroji skript doopravdy projde', () => {
    // Jediný test v souboru, který něco spustí. Ostatní čtou text; tenhle
    // ověří, že kontrola na zdravém prostředí nehlásí planý poplach.
    const vystup = execFileSync('node', [join(KOREN, 'scripts', 'check-runtime.mjs')], {
      encoding: 'utf8',
      timeout: 60000,
    });
    expect(vystup).toMatch(/sqlite3: nativní binárka se načetla/);
  });
});
