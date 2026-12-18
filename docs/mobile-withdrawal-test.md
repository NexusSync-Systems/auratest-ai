# Mobilní scénář odstoupení od smlouvy

Scénář je místní Playwright test pro testovací prostředí obchodníka. Pro každý
ostrý test scénáře použijte novou testovací objednávku a ovládanou testovací
schránku s webovým seznamem doručených zpráv. Test emuluje Pixel 7 v češtině.

Do souboru `config.json` mimo repozitář zadejte nastavení svého prostředí.

```json
{
  "shopUrl": "https://shop.test.example/zakaznik/objednavky",
  "orderReference": "TEST-WITHDRAW-0001",
  "orderField": "Číslo objednávky",
  "fields": {
    "E-mail": "test@example.org"
  },
  "successText": "Odstoupení bylo přijato",
  "inboxUrl": "https://inbox.test.example/messages",
  "inboxReadySelector": "#messages",
  "messageSelector": "#messages article",
  "messageText": "Potvrzení o odstoupení"
}
```

`messageSelector` má vybrat jednotlivé zprávy nebo jejich samostatné řádky.
Test vyžaduje, aby stejný řádek obsahoval jak `messageText`, tak referenci
objednávky. Při odlišných popiscích tlačítek použijte volitelná pole
`entryText` a `confirmText`. Pole `storageState` může obsahovat cestu k
lokálnímu souboru s již přihlášeným testovacím účtem pro obchod nebo schránku.
Uchovejte tento soubor mimo repozitář stejně jako nastavení testovacího účtu.

První příkaz otevře formulář a skončí před potvrzovacím tlačítkem. Druhý
stiskne potvrzení, ověří odpověď webu a čeká na zprávu v testovací schránce.

```sh
npx playwright install chromium
node scripts/test-mobile-withdrawal.mjs config.json test-results/withdrawal-preview
node scripts/test-mobile-withdrawal.mjs config.json test-results/withdrawal-run --submit-test-order
```

Každý běh zapisuje `report.json` s kroky a jejich trváním. Při chybě se pokusí
uložit také `failed.png` z místa, kde se scénář zastavil. Snímek může obsahovat
údaje z testovací objednávky nebo interní schránky.
