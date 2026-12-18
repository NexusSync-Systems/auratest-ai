# Specifikace: kontroly e-mailové domény (modul `email-domain`)

Stav: návrh, 10/2026. Inspirace: bezplatný sken ICT-GROUP (13 kontrol, z toho
6 na e-mail a DNS). Převzato jen to, co zapadá do principů AuraGuardu:
pasivní měření, tři stavy, žádné tvrzení bez opory.

## 1. Proč

- Zabezpečení e-mailové domény je zvenčí **plně měřitelné** (veřejné DNS
  záznamy). Na rozdíl od většiny NIS2 opatření tu může vyjít jasné
  „splněno" / „nesplněno", ne jen „neprůkazné".
- Podvržené e-maily jménem firmy jsou nejčastější vstupní bod útoků na malé
  a střední firmy, zákazníci zkratky SPF/DMARC znají.
- Levné: jen DNS dotazy a jeden HTTPS požadavek, žádný prohlížeč.

## 2. Rozsah

### Co se kontroluje

| ID | Kontrola | Zdroj | Norma |
|---|---|---|---|
| E-SPF | záznam SPF existuje, je právě jeden, nekončí `+all`/`?all`, nepřekračuje 10 DNS lookupů | TXT na doméně | RFC 7208 |
| E-DMARC | `_dmarc` existuje, platná syntaxe, politika `p=` (none / quarantine / reject), `pct`, přítomnost `rua` | TXT `_dmarc.<doména>` | RFC 7489 |
| E-DKIM | veřejný klíč na známých selektorech, délka RSA klíče | TXT `<selektor>._domainkey` | RFC 6376 |
| E-MTASTS | `_mta-sts` TXT + politika na `https://mta-sts.<doména>/.well-known/mta-sts.txt`, režim enforce/testing/none, MX v politice odpovídá skutečným MX | DNS + HTTPS | RFC 8461 |
| E-TLSRPT | `_smtp._tls` s `rua` | TXT | RFC 8460 |
| E-DNSSEC | doména je podepsaná a validace prochází (AD bit) | DoH resolver | RFC 4033–4035 |
| E-CAA | záznam CAA omezuje vydavatele certifikátů | CAA | RFC 8659 |
| E-NULLMX | doména, která neposílá ani nepřijímá poštu: Null MX (`MX 0 .`) a SPF `v=spf1 -all` | MX + TXT | RFC 7505 |

Přesné limity a syntaxi při implementaci ověřit přímo v RFC, ne z paměti.

### Co se NEkontroluje (a proč)

- **Úniky hesel** – placený zdroj a osobní údaje. Případně později, jen
  počty, jen po ověření vlastnictví domény.
- **Microsoft 365 (tenant, legacy auth)** – vázané na jednoho dodavatele,
  patří spíš do nabídky MSP.
- **Shodan / VirusTotal** – licence API často zakazuje komerční přeprodej
  výsledků. Před případným zapojením prověřit podmínky.
- **Doručitelnost, obsah e-mailů, blacklisty** – jiný problém než
  zabezpečení domény.

## 3. Verdikty – tři stavy

Stejná konvence jako `summarizeTls` v `tls-audit.js`:
`ok: true` ověřeno bez nálezu · `ok: false` prokazatelně špatně ·
`ok: null` neprůkazné (měření neproběhlo celé).

| Kontrola | `true` | `false` | `null` (neprůkazné) |
|---|---|---|---|
| E-SPF | jeden platný záznam, `-all` nebo `~all`, ≤ 10 lookupů | chybí, víc záznamů, `+all`/`?all`, > 10 lookupů, chyba syntaxe | DNS timeout / SERVFAIL |
| E-DMARC | `p=quarantine` nebo `p=reject`, `pct` 100 | chybí, chyba syntaxe | DNS chyba |
| | | `p=none` → **nález se závažností „nízká"**: monitoruje, ale nechrání | |
| E-DKIM | klíč nalezen, RSA ≥ 1024 (doporučení 2048) | nalezen klíč < 1024 nebo revokovaný (`p=`) | **žádný klíč na známých selektorech** – selektory nejde zvenčí vyjmenovat, absence neznamená „DKIM chybí" |
| E-MTASTS | enforce, politika odpovídá MX | politika existuje, ale je nedostupná, neplatná nebo nesedí s MX | DNS/HTTPS chyba sítě |
| | | chybí úplně → nález „doporučení", ne závada | |
| E-TLSRPT | existuje s `rua` | chyba syntaxe | DNS chyba |
| | | chybí → doporučení | |
| E-DNSSEC | AD bit nastaven | podpis rozbitý (SERVFAIL s validací, bez ní odpověď) | resolver nedostupný |
| | | doména nepodepsaná → doporučení | |
| E-CAA | existuje | – | DNS chyba |
| | | chybí → doporučení | |

**Celkový verdikt modulu:** `false`, pokud má nález SPF nebo DMARC (to jsou
dvě kontroly, bez kterých jde doménu snadno podvrhnout). Ostatní kontroly
vstupují jako nálezy s nižší závažností nebo jako doporučení. `null`, pokud
SPF nebo DMARC nešlo změřit.

Doména bez MX: SPF a DMARC se hodnotí jako u domény, která poštu neposílá
(očekává se `v=spf1 -all` a `p=reject`), MTA-STS a TLS-RPT se přeskočí
se zdůvodněním.

## 4. Měření

- **DNS přes DoH** (DNS over HTTPS, JSON API), ne přes systémový resolver:
  - vrací AD bit pro DNSSEC, což `node:dns` neumí;
  - odpověď jde uložit **beze změny** do řetězu důkazů (resolver, dotaz,
    odpověď, čas) → výsledek je reprodukovatelný;
  - resolver nastavitelný (`EMAIL_DOH_URL`), výchozí veřejný. V důkazu vždy
    uvést, který resolver odpověděl.
- Požadavky přes `safe-fetch` (SSRF ochrana), včetně stažení politiky
  MTA-STS z `mta-sts.<doména>`.
- **DKIM selektory:** pevný seznam častých (`default`, `selector1`,
  `selector2`, `google`, `k1`, `k2`, `s1`, `s2`, `mail`, `dkim`, `mxvault`
  …) plus selektory zadané zákazníkem. Seznam v datech, ne v kódu.
- SPF lookupy: rekurzivně rozbalit `include`, `redirect`, `a`, `mx`,
  `exists`, `ptr`; limit hloubky, detekce smyček.
- Timeouty a počet dotazů omezit (DoS a etiketa vůči resolveru).

## 5. Výstup

Tvar jako `summarizeTls`:

```js
{
  ok: true | false | null,
  checks: { spf, dmarc, dkim, mtaSts, tlsRpt, dnssec, caa, nullMx },
  // každá: { ok, zavaznost, zjisteni, doporuceni, dukaz: { resolver, dotaz, odpoved, cas } }
  issues: [...],      // nálezy
  notes: [...],       // doporučení a neprůkazné body se zdůvodněním
  rating: 'NALEZENO 2 problémy v zabezpečení e-mailové domény.'
}
```

Každá kontrola nese **konkrétní opravu**, ideálně hotový záznam ke
zkopírování (např. navržený DMARC `v=DMARC1; p=quarantine; rua=mailto:…`).

## 6. Vazba na NIS2

Nehlásit „shodu s NIS2". Mapovat jako **technický indikátor** k opatřením
podle vyhlášek 409/2025 a 410/2025 (kryptografie, bezpečnost komunikace).
Konkrétní paragrafy doplnit až z úkolu **N2** a nechat zkontrolovat
právníkem (**N3**), stejně jako ostatní mapování.

## 7. Testy

- Čistá klasifikační vrstva oddělená od síťové (jako v `tls-audit.js`),
  jednotkové testy nad uloženými DNS odpověďmi.
- Fixtury: chybějící SPF, dva SPF záznamy, `+all`, 11 lookupů, smyčka
  `include`, DMARC `p=none`/`reject`, DKIM 512/1024/2048 bit, žádný selektor,
  MTA-STS testing/enforce/nesoulad MX/nedostupný HTTPS, doména bez MX,
  SERVFAIL, timeout.
- Test, že timeout NIKDY nevede na `ok: false` (absence měření ≠ nález).
- Testy nesmí psát do skutečného ledgeru.

## 8. Odhad

| Úkol | Odhad |
|---|---|
| E1 DoH klient + uložení důkazu | 1 den |
| E2 SPF (včetně rozbalení lookupů) | 1,5 dne |
| E3 DMARC + Null MX | 0,5 dne |
| E4 DKIM selektory | 0,5 dne |
| E5 MTA-STS + TLS-RPT | 1 den |
| E6 DNSSEC + CAA | 0,5 dne |
| E7 Souhrn, report, texty oprav cs/en | 1 den |
| E8 Testy a fixtury | 1,5 dne |
| **Celkem** | **~7,5 dne** |

---

# Související body (převzato z analýzy ICT-GROUP, k rozpracování)

| ID | Co | Proč | Odhad |
|---|---|---|---|
| F1 | **Ověření vlastnictví domény** před skenem: kód na adresu na dané doméně, nebo DNS TXT `auraguard-verify=…` | právní pojistka – neskenovat cizí weby; podmínka pro bezplatný sken | 2 dny |
| F2 | **Limit skenů na doménu** (např. 3 za 24 h) a na IP | ochrana proti zneužití skeneru | 0,5 dne (bez Redis), viz riziko single-instance v PLAN.md |
| F3 | **Subdomény z Certificate Transparency** (crt.sh), napojit na `cdn-detect` / `cloud-ranges` | zapomenuté testovací weby, shadow IT | 2 dny |
| F4 | **„5 věcí k opravě hned"** nad výsledky všech modulů, řazeno podle závažnosti, s hotovou opravou | srozumitelné pro firmy, nemění tři stavy | 2 dny |
| F5 | **Bezplatný rychlý sken** (e-mail + hlavičky + TLS) jako vstup do placené verze; plná doložitelnost a řetěz důkazů placené | model, kterým konkurence získává zákazníky | produktové rozhodnutí + ~3 dny po F1, F2, F4 |
| – | **Skóre 0–100**: jen z doložených kontrol a vždy s pokrytím („72/100 z 60 % ověřitelných kontrol"). Bez toho nezavádět. | jinak skóre schová neprůkazné položky | rozhodnutí |
