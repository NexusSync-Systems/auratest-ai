# Proč některé testy mají `@vitest-environment node`

`vite.config.js` nastavuje `environment: 'jsdom'` plošně. Pro testy, které na
DOM nesahají, je to zbytečná práce: jsdom se staví pro každý soubor zvlášť
a byla to **nejdražší položka** celého běhu.

## Co to dělalo

Měřeno třemi běhy na každou stranu, `npx vitest run` na 23 souborech:

| | před | po |
|---|---|---|
| celkový čas | 2,83 / 2,89 / 2,74 s | **2,35 / 2,12 / 2,05 s** |
| z toho jsdom | 8,98 / 9,68 / 9,41 s | **6,15 / 5,41 / 5,48 s** |
| podíl prostředí | 55–58 % | 45–48 % |

Tedy zhruba **−23 % celkového času** a **−39 % času stráveného v jsdomu**.
Rozsahy se mezi sebou nepřekrývají, takže to není šum.

## Které soubory to mají a proč

Deset testů v `src/lib/`, u kterých na DOM nesahá **ani test, ani modul pod
ním**: `auth-errors`, `compliance`, `exec-summary`, `grid-status`, `history`,
`normalize-url`, `routes`, `run-queue`, `run-status`, `trojstav`.

## Jak poznat, že se soubor hodí

Nestačí prohledat test. Rozhodující je i **modul pod ním**:

- `download.test.js` sám na `document` nesahá, ale `download.js` používá
  `document.createElement` a `document.body.appendChild`. Jsdom tedy potřebuje.
- `newsletter-eml.js` používá `document`, i když se to z testu nepozná.
- `useArtifact.test.js` a `useAudits.test.js` importují
  `@testing-library/react`. Hledání výrazu `render(` je minulo, protože
  používají `renderHook(`.

Postup, který tohle zachytí:

```bash
# 1) test nesahá na DOM
grep -LE "document\.|window\.|render|screen\.|fireEvent|userEvent" src/**/*.test.js
# 2) ani modul pod ním
grep -nE "\bdocument\b|\bwindow\b|\bnavigator\b|localStorage|Blob|FileReader" src/lib/<modul>.js
# 3) ani nic, co importuje
grep -oE "^import .* from '[^']+'" src/lib/<modul>.js
```

## Pozor na `setupFiles`

`setupFiles` se pouští **každému** souboru, i tomu v node prostředí. Než se
`src/test/setup.js` ošetřil podmínkou, padalo deset souborů na
`ReferenceError: Element is not defined` — setup doplňuje `scrollIntoView`
a `matchMedia`, které bez DOM neexistují. Proto je ta část uzavřená v
`if (typeof window === 'undefined') { … } else { … }`.

Když budeš do setupu přidávat další záplatu prohlížeče, patří dovnitř té
`else` větve.

## Hláška vitestu o počtu jsdomů je nepřesná

Vitest po běhu hlásí „jsdom was created 23 times" a tenhle počet se změnou
**nezměnil**, ačkoli čas strávený v jsdomu klesl o 39 %. Že těch deset souborů
doopravdy běží bez DOM, je ověřené sondou:

```js
/** @vitest-environment node */
test('…', () => { expect(typeof window).toBe('undefined'); });  // prochází
```

Neřiď se tedy tím číslem, ale naměřeným časem. Vitest zároveň doporučuje
`pool: 'vmThreads'` nebo `isolate: false`; ani jedno tu zkoušené není —
`isolate: false` sdílí DOM mezi soubory, což je u testů s `cleanup()` riziko,
které tahle cesta nemá.
