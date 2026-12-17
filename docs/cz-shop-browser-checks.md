# Mobilní kontroly českého e-shopu

Veřejný pilot skenuje veřejnou URL zadanou v aplikaci, včetně produkčních webů.
Hledá nastavení cookies a informace podle Data Act a na zadané stránce spouští
automatickou kontrolu přístupnosti. Pro funkční kontroly cookies a košíku
můžete použít místní scénář na konkrétní URL. Scénář mění nastavení cookies v čistém prohlížeči a
u objednávky prochází zadané stavy klávesou Tab.

Konfigurace v JSON může obsahovat jednu nebo obě části.

```json
{
  "consent": {
    "url": "https://shop.test.example/",
    "accept": "#accept-cookies",
    "settings": "#cookie-settings",
    "withdraw": "#reject-optional",
    "trackers": ["analytics.test.example"],
    "waitMs": 3000
  },
  "checkout": [
    {
      "name": "Košík",
      "url": "https://shop.test.example/kosik",
      "tabTargets": ["#quantity", "#continue"]
    },
    {
      "name": "Objednávka",
      "url": "https://shop.test.example/objednavka",
      "tabTargets": ["#email", "#delivery-address"]
    }
  ]
}
```

`storageState` na nejvyšší úrovni je volitelná cesta k lokálnímu souboru
Playwright s připraveným testovacím košíkem nebo přihlášením. Uchovejte ho mimo
repozitář. Seznam `trackers` vyplňte doménami skutečně volitelných služeb, které
testovaný web používá.

```sh
npx playwright install chromium
node scripts/check-cz-shop.mjs config.json > report.json
```

Výsledek ukazuje požadavky po přijetí, po odvolání a po obnovení stránky.
Pokud se odpovídající požadavek neobjeví ani po přijetí, je výsledek
neprůkazný. Nález po odvolání vyžaduje ověřit účel konkrétního požadavku.
U košíku se vypisují výsledky axe a zadané prvky, k nimž se podařilo nebo
nepodařilo dostat klávesou Tab během 60 stisků. Dokončení objednávky, čtečku
obrazovky a právní působnost zákona ověřte samostatně.
