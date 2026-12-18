# Proč jsou v kořenovém `package.json` overrides

Verze problémových tranzitivních balíčků se drží přes `overrides`, protože je
jejich rodiče samy nezvednou. Stejný vzor jako ve `frontend/OVERRIDES.md`.

## `glob`: `^15.0.8` a `test-exclude` → `minimatch`: `^11.0.18`

Pět moderate advisory, všechna v závislostech **jestu**:

| advisory | balíček | co to je |
|---|---|---|
| [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) | `glob` ≤14.0.5 | zrušení přes `AbortSignal` jde obejít, procházení souborů pokračuje po timeoutu |
| [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) | `glob` ≤14.0.5 | vzory v `ignore` nemají limit `braceExpandMax`, který platí pro `pattern` |
| [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) | `glob` ≤14.0.5 | absolutní `ignore` se tiše ignoruje, když `root`/`cwd` obsahuje složené závorky |
| [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) | `minimatch` 7.0.0–11.0.7 | DoS přes amplifikaci „globparts" |
| [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) | `minimatch` 7.0.0–11.0.7 | `minimatch.escape()` vrací víc nebo míň, než je doslovný vstup |

**Proč to nejde vyřešit povýšením jestu.** Jest je už na nejnovější verzi
(30.5.2) a jeho balíčky — `@jest/reporters`, `jest-config`, `jest-runtime`,
`test-exclude` — deklarují shodně `glob ^13.0.6`. Opravená řada je až 15.x.
`npm audit fix` nabízí jako „opravu" jest 30.4.1, což je **downgrade**, tedy
žádné řešení. Osmnáct moderate nálezů v auditu je přesně tenhle jeden strom.

**Tenhle override jde ZA deklarovaný rozsah.** Jest chce `^13.0.6`, dostává
15.0.8. Je to porušení kontraktu, které dnes funguje, ale při příštím povýšení
jestu se to může rozejít — proto to stojí tady a ne jen v lockfile. Když po
povýšení jestu začnou padat testy na chybách z `glob`, zkus nejdřív tenhle
override odebrat.

**Proč je to bezpečné, podle měření, ne odhadu:**

- `glob@15.0.8` deklaruje `minimatch ^11.0.16` a `path-scurry ^4.1.2`, takže
  opravený minimatch si přitáhne sám. `engines` má `20 || >=22`, projekt
  vyžaduje 22+.
- Celá sada prošla: **75/75 sad, 1500 testů** (2 přeskočené).
- Běh **s pokrytím** taky — a to je ten podstatný: `test-exclude` používá
  `babel-plugin-istanbul`, tedy se uplatní jen při `--coverage`. Bez tohohle
  ověření by změna vypadala v pořádku a rozbila by měření pokrytí.
  Výsledek: statements 63,73 %, branches 62,23 %, functions 71,27 %.
- `npm audit` po změně: **0 critical, 0 high, 0 moderate, 0 low.**

**Proč je override na `minimatch` cílený na `test-exclude`.** `test-exclude`
deklaruje minimatch přímo, takže pod ním zůstávala zranitelná 10.2.6 i poté,
co `glob` dostal 15. Plošný `"minimatch": "^11.0.18"` by ale přebil i
`minimatch` 3.1.5, který chtějí `eslint`, `@eslint/eslintrc`,
`@eslint/config-array`, `eslint-plugin-jsx-a11y` a `eslint-plugin-react`.
Trojka v zasaženém rozsahu **není** (ten začíná u 7.0.0), takže by to bylo
riziko bez užitku. Proto zápis `"test-exclude": { "minimatch": "^11.0.18" }`.

## Ostatní položky

Zbylé overrides (`tar`, `fast-xml-parser`, `protobufjs`, `qs`,
`websocket-driver`, `brace-expansion`, `ip-address`, `uuid`, `js-yaml`,
`shell-quote`, `form-data`, `playwright-core`) tu zdokumentované **nejsou** —
tenhle soubor vznikl až s položkou `glob`. Jejich důvod je dohledatelný
v historii commitů, ne tady; dopisovat ho zpětně po paměti by znamenalo
tvrdit víc, než je doloženo.

Výjimka, u které důvod *není* bezpečnostní: `playwright-core` je připnutý
přesně kvůli shodě verzí se `playwright`, `@playwright/test` a tagem image
v `Dockerfile`. Hlídá to `tests/playwright-verze.test.js`.
