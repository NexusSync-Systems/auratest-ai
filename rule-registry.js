import { EU_WEB_AUDITS } from './eu-web-rules.js';
/**
 * Registr kontrol s verzemi.
 *
 * PROČ
 * Report starý rok tvrdí „hlavička CSP chybí". Za rok se ale mohlo změnit,
 * co za dostatečnou CSP považujeme — a bez záznamu, které pravidlo tehdy
 * běželo, nejde ten nález obhájit ani zpochybnit. Při kontrole je to rozdíl
 * mezi doložitelným zjištěním a tvrzením.
 *
 * Každá kontrola má:
 *   id       stabilní identifikátor bez verze (`nis2.headers.csp`)
 *   version  celé číslo; roste, kdykoli se změní CHOVÁNÍ kontroly
 *   title    co kontroluje, česky
 *   method   jak to zjišťuje — aby šlo posoudit váhu nálezu
 *   limits   co z výsledku NEPLYNE; u compliance nástroje to není poznámka
 *            pod čarou, ale součást zjištění
 *   automated  probíhá k tomuhle pravidlu SKUTEČNÉ automatické měření?
 *            `false` znamená, že pravidlo je v registru kvůli úplnosti
 *            výčtu povinností, ale nástroj ho neměří. Takové pravidlo NESMÍ
 *            být v `AUDIT_RULE_SCOPE` — jinak by se jeho znění vytisklo
 *            do spisu pod nadpisem „Znění použitých pravidel" a kontrolor
 *            by z toho vyvodil kontrolu, která neproběhla.
 *
 * KDY ZVYŠOVAT VERZI
 * Když se změní, co kontrola považuje za splněné nebo za neprůkazné. Ne
 * když se přeformuluje hláška nebo zrychlí implementace. Verze je slib:
 * „stejné id a verze = stejný způsob posouzení".
 *
 * Historie změn patří do `changelog`, ne do commit message — report se čte
 * bez přístupu ke gitu.
 */

import { createHash } from 'crypto';

/** @typedef {{id: string, version: number, title: string, method: string, limits: string, automated?: boolean, changelog?: Record<number, string>}} Rule */

/** @type {Rule[]} */
const RULE_LIST = [
  ...Object.values(EU_WEB_AUDITS).flatMap(({ rules }) =>
    rules.map(({ id, version, title, legalBasis, source, method, limits, manual }) => ({
      id, version, title, method: source ? `${legalBasis} (${source}). ${method}` : method, limits, ...(manual ? { automated: false } : {}),
    }))
  ),
  // ── NIS2: bezpečnostní hlavičky ────────────────────────────────────────
  {
    id: 'nis2.headers.hsts',
    version: 3,
    title: 'Strict-Transport-Security — obsah hlavičky',
    method:
      'Hlavička odpovědi finální URL se rozebere podle ABNF z RFC 6797. ' +
      'Je-li hlaviček víc, prohlížeč použije první z nich (§ 8.1) a stejně ' +
      'tak sonda. `max-age` musí být tvořena pouze číslicemi a smí být ' +
      'uvedena jen jednou; hodnota jako `31536000s`, chybějící středník ' +
      'mezi direktivami nebo opakovaná direktiva činí celou hlavičku ' +
      'neplatnou (§ 6.1) a hlásí se jako závažná vada — prohlížeč takovou ' +
      'hlavičku zahodí, takže web na tom je stejně, jako by ji neposílal. ' +
      'Dál se posuzuje `max-age=0` jako vypnutí ochrany a uvádí se ' +
      'přítomnost `includeSubDomains` a `preload`.',
    limits:
      'Posuzuje se text hlavičky, ne to, jestli si ji prohlížeč skutečně ' +
      'zapamatoval. Na nešifrovaném spojení se hlavička neposuzuje vůbec — ' +
      'tam ji prohlížeč ignoruje, takže její absence není volba ' +
      'provozovatele. Chybějící `includeSubDomains` verdikt neshazuje: ' +
      'u webu bez subdomén nic neřeší a zapnout to bez rozmyslu může ' +
      'subdomény odříznout. Verdikt neshazuje ani krátká platnost: délku ' +
      '`max-age` nestanoví žádný předpis a postupné nasazování HSTS od ' +
      'krátkých hodnot je doporučený postup. Uvádí se jako upozornění. ' +
      'Zařazení do seznamu hstspreload.org se neověřuje.',
    changelog: {
      2:
        'Verze 1 posuzovala jen přítomnost hlavičky. `max-age=1` tak dostalo ' +
        'stejný verdikt jako roční platnost s preloadem, přestože chrání ' +
        'jednu sekundu.',
      3:
        'Verze 2 četla `max-age` tak, že mlčky utnula nečíselný zbytek. ' +
        'Hlavička `max-age=31536000s` nebo hlavička bez středníku mezi ' +
        'direktivami tak vyšla jako roční ochrana, přestože ji prohlížeč ' +
        'zahodí celou — web dostal doklad o ochraně, kterou neměl. Zároveň ' +
        'krátká platnost přestala být nálezem: žádný předpis délku ' +
        'nestanoví a postupné nasazování od krátkých hodnot je doporučený ' +
        'postup, takže web uprostřed něj dostával doklad o porušení.',
    },
  },
  {
    id: 'tls.ciphers.weak',
    // v2: nezměřitelné sondy se z verdiktu VYŘAZUJÍ, místo aby ho srážely
    // na neprůkazný. Mění to, kdy kontrola vychází jako splněná, takže se
    // musí zvýšit verze — jinak by dva audity s opačným výsledkem odkazovaly
    // na totéž znění a spis by tvrdil, že se pravidla nezměnila.
    version: 2,
    title: 'Přijímání slabých sad šifer',
    method:
      'Každá skupina se zkouší SAMOSTATNÝM spojením, ve kterém klient ' +
      'nabídne jen ji. Projde-li handshake, server ji prokazatelně přijímá. ' +
      'Zkouší se: sady bez dopředné utajenosti (výměna klíče přes RSA), ' +
      'sady s SHA-1 a sady s 3DES. Vše po TLS 1.2, protože u TLS 1.3 je ' +
      'sada pevná a volbou klienta se neřídí.',
    limits:
      'Seznam zkoušených skupin je UZAVŘENÝ. Odmítnutí všech tří neznamená, ' +
      'že server přijímá jen doporučené sady — znamená, že tyhle tři ne. ' +
      'Skupiny se rozlišují dvojím způsobem. Sadu, kterou náš build OpenSSL ' +
      'vůbec neobsahuje (z novějších buildů zmizely sady s 3DES), klient ' +
      'nemůže nabídnout nikdy; report ji uvede jako NEZMĚŘITELNOU a do ' +
      'verdiktu se nepočítá — jinak by kladný výsledek nemohl vzniknout ' +
      'vůbec. Sadu, u které se nepodařilo dobrat odpovědi, uvede jako ' +
      'NEPRŮKAZNOU a ta verdikt kladně vyjít nenechá. Kladný verdikt tedy ' +
      'může stát na části zkoušených skupin; kolik jich bylo, report uvádí. ' +
      'Za odmítnutou se skupina považuje jen po TLS alertu od serveru — ' +
      'síťová chyba ani odpověď, která není TLS, odmítnutím není.',
    changelog: {
      2:
        'Verze 1 nerozlišovala sadu, kterou náš build OpenSSL vůbec neumí ' +
        'nabídnout, od sady, u které se nepodařilo dobrat odpovědi. Sady ' +
        's 3DES z novějších buildů zmizely, takže kladný verdikt nemohl ' +
        'vzniknout nikdy a bezvadný server dostával trvale neprůkazné. ' +
        'Verze 1 také považovala za odmítnutí jakoukoli chybu spojení, ' +
        'takže appliance odpovídající místo TLS prostým HTTP vyrobila ' +
        'doklad o odmítnutí, ke kterému se sonda nikdy nedostala.',
    },
  },
  {
    id: 'tls.certificate.chain',
    version: 1,
    title: 'Ověření řetězu certifikátů',
    method:
      'Spojení se navazuje bez odmítání vadného certifikátu, aby vada byla ' +
      'zjištěním a ne důvodem sken ukončit. Výsledek ověření řetězu se čte ' +
      'z navázaného spojení.',
    limits:
      'Ověřuje se proti kořenům vestavěným v Node.js. Ty se neshodují ' +
      's úložištěm operačního systému ani prohlížeče, takže úspěch ' +
      'neznamená, že certifikát uzná každý klient — a neúspěch může ' +
      'u vnitrofiremní certifikační autority znamenat jen to, že její kořen ' +
      'v našem seznamu není. Odvolání certifikátu (CRL/OCSP) se neověřuje.',
  },
  {
    id: 'tls.ocsp.stapling',
    version: 1,
    title: 'Přikládání OCSP odpovědi (stapling)',
    method:
      'Při navazování spojení se o OCSP odpověď požádá. Přijde-li, server ji ' +
      'přikládá.',
    limits:
      'POZOROVÁNÍ, ne kontrola. Stapling žádný předpis nevyžaduje — je to ' +
      'zrychlení a ochrana soukromí uživatele, který se pak nemusí ptát ' +
      'vydavatele certifikátu a prozrazovat mu, které weby navštěvuje. ' +
      'Jeho absence proto není vada a do verdiktu se nepočítá. Platnost ' +
      'ani podpis přiložené odpovědi se neověřuje.',
  },
  {
    id: 'nis2.headers.csp',
    version: 3,
    title: 'Content-Security-Policy — obsah politiky',
    method:
      'Politika se rozebere na direktivy a posoudí se, co skutečně zakazuje. ' +
      'Hledá se `*`, `https:`, `http:`, `data:` a `https://*` u skriptů, ' +
      "`'unsafe-inline'` bez nonce, hashe či `'strict-dynamic'`, " +
      "`'unsafe-eval'`, a chybějící `base-uri`, `frame-ancestors`, " +
      '`object-src` a hlášení porušení. Posuzují se i `script-src-elem` ' +
      'a `script-src-attr`, které `script-src` pro své kontexty přebíjejí. ' +
      'Když hlavička obsahuje víc politik (oddělených čárkou), vyhodnocuje ' +
      'se jejich průnik — stejně jako to dělá prohlížeč.',
    limits:
      'Posuzuje se text politiky, ne její účinek na konkrétní stránce. ' +
      'Klíčová slova se porovnávají bez ohledu na velikost písmen. ' +
      "Politika s nonce, hashem nebo `'strict-dynamic'` vedle " +
      "`'unsafe-inline'` se NEhlásí jako vada — prohlížeče od CSP Level 2 " +
      'tuhle hodnotu ignorují; v seznamu se objeví jen jako poznámka. ' +
      'Hlavička `Content-Security-Policy-Report-Only` se nečte vůbec, ' +
      'protože nic nevynucuje. Za splněné se považuje politika bez ' +
      'závažného nálezu; střední a nízké se vypisují, ale verdikt neshazují.',
    changelog: {
      2:
        'Doplněn rozbor obsahu. Verze 1 posuzovala jen script-src na ' +
        'unsafe-inline a hvězdičku, takže politika bez base-uri nebo ' +
        'frame-ancestors procházela bez poznámky.',
      3:
        "Doplněno `'strict-dynamic'`, průnik více politik v jedné hlavičce, " +
        'porovnávání klíčových slov bez ohledu na velikost písmen, tvary ' +
        'typu `https://*` a direktivy `script-src-elem` a `script-src-attr`. ' +
        "Verze 2 hlásila doporučenou přísnou politiku s `'strict-dynamic'` " +
        'jako závažnou díru — falešný nález u nejlépe zabezpečených webů.',
    },
  },
  {
    id: 'nis2.headers.frame-options',
    // v2: dřív stačil výskyt názvu direktivy, takže `frame-ancestors *` —
    // které nezakazuje nikoho — procházelo jako ochrana.
    version: 2,
    title: 'Ochrana proti vkládání do rámu',
    method:
      'X-Frame-Options s hodnotou DENY nebo SAMEORIGIN, anebo direktiva ' +
      'frame-ancestors v CSP, která alespoň někoho zakazuje. Hodnoty ' +
      '`*`, `http:` a `https:` se za ochranu nepovažují — povolují kohokoli.',
    limits: 'Neposuzuje se, zda je nastavení pro danou aplikaci vhodné.',
    changelog: {
      2:
        'Verze 1 hledala v politice jen výskyt názvu direktivy, takže ' +
        '`frame-ancestors *` — které nezakazuje nikomu vložit stránku do ' +
        'rámu — procházelo jako splněná ochrana proti clickjackingu.',
    },
  },
  {
    id: 'nis2.headers.content-type-options',
    version: 1,
    title: 'X-Content-Type-Options: nosniff',
    method:
      'Hodnota hlavičky musí být nosniff. U hlavičky nastavené víckrát ' +
      '(prohlížeč ji dostane sloučenou čárkou) se posuzuje první hodnota, ' +
      'stejně jako podle Fetch Standard.',
    limits: 'Nic neříká o správnosti Content-Type u jednotlivých zdrojů.',
  },
  {
    id: 'nis2.headers.referrer-policy',
    // v2: dosavadní znění tvrdilo, že se posuzuje jen přítomnost hlavičky.
    // Kód přitom hodnotu posuzoval — nepravdivá metoda ve spisu je vada
    // důkazu, ne překlep.
    version: 2,
    title: 'Referrer-Policy',
    method:
      'Posuzuje se HODNOTA, kterou by použil prohlížeč: z čárkou odděleného ' +
      'seznamu poslední hodnota, které rozumí. Za chránící se považují ' +
      'no-referrer, same-origin, strict-origin, origin-when-cross-origin a ' +
      'strict-origin-when-cross-origin.',
    limits:
      'Nezkoumá se, jestli je zvolená hodnota pro danou aplikaci vhodná. ' +
      'Hodnota no-referrer-when-downgrade se za ochranu nepovažuje, protože ' +
      'posílá celou adresu včetně cesty na cizí weby přes HTTPS.',
    changelog: {
      2:
        'Verze 1 tvrdila, že se posuzuje jen přítomnost hlavičky, zatímco ' +
        'kód hodnotu posuzoval — a to podřetězcem, takže selhával v obou ' +
        'směrech: no-referrer-when-downgrade prošlo, protože obsahuje ' +
        '„no-referrer", a naopak fallback seznam zakončený bezpečnou ' +
        'hodnotou dostal nález. Nepravdivé znění metody je vada důkazu.',
    },
  },
  {
    id: 'nis2.headers.permissions-policy',
    version: 1,
    title: 'Permissions-Policy',
    method: 'Přítomnost hlavičky v odpovědi.',
    limits: 'Neposuzuje se, které funkce jsou omezené.',
  },

  // ── TLS ────────────────────────────────────────────────────────────────
  {
    id: 'tls.pqc.x25519mlkem768',
    version: 1,
    title: 'Hybridní post-kvantová výměna klíčů',
    method:
      'Naváže se TLS spojení, které serveru nabídne VÝHRADNĚ skupinu ' +
      'X25519MLKEM768 (ML-KEM-768 podle FIPS 203 + X25519). Projde-li ' +
      'handshake, server ji prokazatelně podporuje.',
    limits:
      'Neúspěch znamená „nenabízí tuhle skupinu", ne „není kvantově odolný". ' +
      'Selhání sítě nebo starý OpenSSL na naší straně dává neprůkazný ' +
      'výsledek, nikoli negativní. Absence PQC dnes není porušením předpisu.',
  },
  {
    id: 'tls.protocols.deprecated',
    version: 1,
    title: 'Zastaralé verze protokolu (TLS 1.0, 1.1)',
    method:
      'Každá verze se testuje samostatným spojením. TLS 1.0 a 1.1 se posílají ' +
      'ručně sestaveným ClientHellem po holém TCP, protože moderní OpenSSL je ' +
      'odmítá už na straně klienta.',
    limits:
      'Verze, kterou se nepodařilo otestovat, je označená jako netestovaná — ' +
      'ne jako odmítnutá. Vydávat neschopnost našeho klienta za odmítnutí ' +
      'serverem by znamenalo tvrdit výsledek testu, který neproběhl.',
  },
  {
    id: 'tls.certificate.validity',
    // v2: blížící se konec platnosti přestal být nálezem. Mění to výsledek
    // kontroly u webů s krátkodobými certifikáty, takže se zvyšuje verze.
    version: 2,
    title: 'Platnost a síla certifikátu',
    method:
      'Čte se z navázaného spojení: platnost, typ klíče, délka, vydavatel. ' +
      'Nálezem je certifikát PROŠLÝ nebo dosud neplatný, RSA klíč kratší ' +
      'než 2048 bitů a certifikát podepsaný sám sebou.',
    limits:
      'Neověřuje se řetěz důvěry proti konkrétnímu úložišti kořenů ani ' +
      'odvolání certifikátu (CRL/OCSP). Blížící se konec platnosti se uvádí ' +
      'jako upozornění, NE jako nález: krátká zbývající platnost je u ' +
      'certifikátů obnovovaných automaticky běžný stav a žádný předpis ' +
      'minimální délku nestanoví.',
    changelog: {
      2:
        'Verze 1 hlásila jako nález i certifikát, kterému zbývá méně než ' +
        '14 dnů platnosti. U webů s krátkodobými certifikáty z ACME tím ' +
        'vycházel trvale nevyhovující právě ten provozovatel, který je ' +
        'obnovuje často a správně.',
    },
  },

  // ── AI Act, čl. 50 ─────────────────────────────────────────────────────
  {
    id: 'aiact.cl50.1.chatbot-disclosure',
    version: 2,
    title: 'Informování uživatele, že komunikuje s AI (čl. 50 odst. 1)',
    method:
      'Hledají se volání známých AI API, konverzační widgety a vzory v DOM ' +
      '(role="log" s textovým vstupem apod.). Je-li použití AI prokázané, ' +
      'posuzuje se UMÍSTĚNÍ upozornění: jestli se vykresluje, jestli je vidět ' +
      'bez posouvání a jestli stojí u konverzačního prvku, nebo jen v patičce.',
    limits:
      'Server-side integraci externí sken nevidí. Nezachycení proto znamená ' +
      'neprůkazné, nikoli splněné ani porušené. ' +
      'Posuzuje se umístění, NE formulace: rozlišit „tento chat používá AI" ' +
      'od marketingové zmínky o AI automaticky nelze. ' +
      'Měření vidí jen hlavní rámec a světlý DOM — do vloženého widgetu ' +
      '(iframe) ani do shadow DOM nedohlédne, a právě tam bývá upozornění ' +
      'umístěné. Když je takový widget na stránce a upozornění se nenajde, ' +
      'výsledek je neprůkazný, ne porušení. Totéž platí, když se čtení ' +
      'stránky nezdaří. ' +
      'Upozornění pouze v patičce se hodnotí jako neprůkazné — jestli splňuje ' +
      '„nejpozději při první interakci", je právní výklad, ne měření. ' +
      'Za porušení se považuje jen upozornění, které se prokazatelně ' +
      'nevykresluje.',
    changelog: {
      2:
        'Verze 1 považovala za splnění pouhý výskyt slova „AI" kdekoli ' +
        'v textu stránky — projde tím zmínka v patičce i v marketingové ' +
        'větě. Nově rozhoduje umístění a splnění se přiznává jen tam, kde ' +
        'uživatel upozornění skutečně uvidí.',
    },
  },
  {
    id: 'aiact.cl50.2.synthetic-marking',
    // v3: doplněn celý slovník IPTC. Mění VÝSLEDEK — hodnota
    // `compositeSynthetic`, tedy podle IPTC „composite including
    // generative AI elements", se dřív počítala jako nepřečtená.
    version: 3,
    title: 'Strojově čitelné označení syntetického obsahu (čl. 50 odst. 2)',
    method:
      'Ve vzorku obrázků se stáhne prvních 64 kB souboru a hledá se v nich ' +
      'obal JUMBF spolu se značkou C2PA. Z manifestu se čte typ zdroje ' +
      'podle slovníku IPTC, takže se rozliší obsah hlásící se jako vytvořený ' +
      'generativním modelem od obsahu hlásícího se jako pořízený zařízením.',
    limits:
      'PODPIS MANIFESTU SE NEOVĚŘUJE. Manifest tvrdí, co tvrdí; jeho pravost ' +
      'by vyžadovala kryptografické ověření proti důvěryhodnému kořeni. ' +
      'Manifest se hledá jen v prvních 64 kB, takže u souborů s velkým ' +
      'náhledem může typ zdroje ležet mimo načtenou část. Slovník IPTC je ' +
      'pokrytý celý (stav 18. 9. 2026), ale rozšiřuje se — typ, který ' +
      'v tabulce není, se počítá jako NEPRŮKAZNÝ, nikoli jako „není to AI". ' +
      'U části hodnot slovník sám uvádí, že obsah generativní AI zahrnovat ' +
      'může i nemusí (`composite`, `virtualRecording`); ty se hlásí zvlášť ' +
      'a do „nehlásí se jako AI" se NEPOČÍTAJÍ. ' +
      'Chybějící manifest neznamená, že obsah je syntetický a neoznačený — ' +
      'většina fotografií žádné pověření nemá. Vzorkuje se jen část obrázků ' +
      'a report uvádí, kolik jich zůstalo neprozkoumaných; obrázky, které ' +
      'se nepodařilo stáhnout, se do vzorku nepočítají.',
    changelog: {
      3:
        'Verze 2 pokrývala pět hodnot slovníku IPTC z dvaceti, a mezi '
        + 'chybějícími byla `compositeSynthetic` — podle IPTC „composite '
        + 'including generative AI elements, at least one of which is '
        + 'Generative AI". Obrázek s tímhle pověřením se počítal jako '
        + 'nepřečtený, takže označený syntetický obsah se nezapočítal, '
        + 'přestože označení existovalo. Verze 3 pokrývá slovník celý '
        + 'a navíc odděluje hodnoty, u nichž IPTC sám říká, že o AI '
        + 'nerozhodují.',
      2:
        'Verze 1 uměla jen zjistit, že pověření existuje. Nově se čte typ ' +
        'zdroje, takže jde rozlišit deklarovaný výstup generativního modelu ' +
        'od fotografie s pověřením.',
    },
  },
  {
    id: 'aiact.cl50.3.emotion-recognition',
    automated: false,
    version: 1,
    title: 'Rozpoznávání emocí a biometrická kategorizace (čl. 50 odst. 3)',
    method: 'Hledají se náznaky v obsahu stránky (video, zmínky o rozpoznávání).',
    limits:
      'Mimo dosah externího skenu. Zda jde o rozpoznávání emocí nebo ' +
      'kategorizaci, ze stránky určit nelze — vždy vyžaduje ruční posouzení.',
  },
  {
    id: 'aiact.cl50.4.deepfake-disclosure',
    automated: false,
    version: 1,
    title: 'Zveřejnění, že obsah je umělý (čl. 50 odst. 4)',
    method: 'Neexistuje automatická kontrola.',
    limits:
      'Mimo dosah externího skenu. Rozpoznání deepfake vyžaduje znalost ' +
      'původu obsahu, kterou z doručené stránky získat nelze.',
  },

  // ── CRA ────────────────────────────────────────────────────────────────
  {
    id: 'cra.sbom.bundle-fingerprint',
    version: 1,
    title: 'Soupis komponent z obsahu bundlů',
    method:
      'Prohledávají se stažené skripty, běhové globály a source mapy. ' +
      'Každá položka nese, odkud pochází.',
    limits:
      'Není to kusovník podle nařízení — ten sestavuje výrobce ze zdrojového ' +
      'kódu a obsahuje i závislosti, které se do prohlížeče nikdy nedostanou. ' +
      'Knihovna bez zjistitelné verze se nepočítá jako ověřená.',
  },
  {
    id: 'cra.vulnerabilities.osv',
    version: 1,
    title: 'Známé zranitelnosti podle OSV',
    method: 'Dotaz do databáze OSV.dev pro každou komponentu se zjištěnou verzí.',
    limits:
      'Bez verze se dotaz neprovádí a komponenta zůstává neověřená. ' +
      'Nepřítomnost nálezu neznamená nepřítomnost zranitelnosti.',
  },

  // ── Přístupnost a GDPR ─────────────────────────────────────────────────
  {
    id: 'eaa.wcag21aa.axe',
    version: 1,
    title: 'WCAG 2.1 AA přes axe-core',
    method:
      'Pravidla axe-core omezená na značky wcag2a, wcag2aa, wcag21a a '+
      'wcag21aa, spuštěná nad vykreslenou stránkou. Pravidla kategorie '+
      '„best practice" se záměrně nepouštějí — jejich porušení není '+
      'porušením WCAG 2.1 AA ani EN 301 549. Konkrétní verze axe-core je '+
      'zaznamenaná u výsledku, protože chování určuje ona, ne verze '+
      'tohohle pravidla.',
    limits:
      'Automat pokrývá odhadem třetinu kritérií WCAG. Položky označené jako ' +
      '„k ručnímu posouzení" nejsou splněné ani porušené.',
  },
  {
    id: 'gdpr.cookies.pre-consent',
    version: 1,
    title: 'Trackery načtené před udělením souhlasu',
    method:
      'Stránka se načte bez interakce se souhlasovou lištou a sledují se ' +
      'požadavky na známé tracking domény a zapsané cookies.',
    limits:
      'Posuzuje se stav bez souhlasu. Neřeší se, zda je souhlasová lišta ' +
      'sama o sobě v souladu (předvybrané volby, dark patterns).',
  },
  {
    id: 'appsec.cookies.flags',
    version: 1,
    title: 'Příznaky cookies: Secure, HttpOnly, SameSite',
    method:
      'Cookies nastavené při načtení stránky se čtou z prohlížeče (vidí ' +
      'i HttpOnly, na rozdíl od `document.cookie`). Závažnost se odvíjí od ' +
      'druhu cookie: u relační či autentizační váží chybějící příznak víc ' +
      'než u analytické, kde bývá čitelnost ze skriptu záměr.',
    limits:
      'Posuzují se jen cookies vzniklé bez přihlášení a bez interakce. ' +
      'Ty, které aplikace nastaví až po přihlášení, sken nevidí — ' +
      'nenalezení proto neznamená, že žádné rizikové neexistují. ' +
      'Druh cookie se odhaduje z názvu. ' +
      'Cookies nastavené třetí stranou (vložený přehrávač, widget) se ' +
      'započítají, ale nehodnotí: provozovatel je nemá jak změnit. ' +
      'Příznak Secure se na nešifrovaném spojení neposuzuje vůbec, protože ' +
      'tam ho prohlížeč stejně nepřijme.',
  },
  {
    id: 'gdpr.residency.geoip',
    // v4: přidány rozsahy IPv6 a zavedena lhůta stárnutí snímku. Obojí
    // mění VÝSLEDEK, ne jen znění: adresa IPv6 se dřív nedala posoudit
    // vůbec, a ze snímku starého půl roku se dřív vyslovil verdikt
    // o zemi se stejnou jistotou jako z čerstvého.
    version: 4,
    title: 'Rezidence dat podle geolokace serverů',
    method:
      'IP adresy dotčených domén se posuzují ve dvou krocích. Nejdřív se ' +
      'hledají v rozsazích, které zveřejňuje sám poskytovatel cloudu (AWS, ' +
      'Azure, Google Cloud) a u nichž uvádí region; region se převádí na ' +
      'zemi podle jeho vlastní dokumentace. Teprve když adresa v žádném ' +
      'takovém rozsahu není, sáhne se po vestavěné databázi geoip-lite. ' +
      'Z verdiktu se VYŘAZUJÍ dvě skupiny domén: ty za CDN ' +
      '(poznané z hlaviček odpovědi jako cf-ray nebo x-amz-cf-id, případně ' +
      'z názvu) a ty, u kterých databáze přizná, že adresu neumístila. ' +
      'Kladný výsledek se vydá jen tehdy, když se podařilo umístit doménu ' +
      'auditovaného webu — o rezidenci dat provozovatele nelze usuzovat ' +
      'z cizích služeb. Report uvádí, kolik domén bylo posouzeno a kolik ' +
      'vyřazeno.',
    limits:
      'Geolokace IP neurčuje, kde jsou data uložena. U anycast CDN ukazuje na ' +
      'nejbližší uzel, ne na místo zpracování — u těch domén je údaj ' +
      'orientační a rezidenci lze doložit jen smlouvou s poskytovatelem. ' +
      'Databáze je přiložená k balíčku a neaktualizuje se; report uvádí ' +
      'datum jejího snímku, protože adresní rozsahy se mezi zeměmi ' +
      'převádějí a starší snímek může být vedle. Odchytit jde jen nejistota, ' +
      'kterou databáze PŘIZNÁ (chybějící město, maximální poloměr, výplňová ' +
      'souřadnice) — tichý omyl u záznamu, kterým si je jistá, ne. ' +
      'Rozsahy poskytovatelů jsou také snímek s datem, které report uvádí; ' +
      'region, který v převodní tabulce chybí, dává neprůkazné, ne odhad — ' +
      'a to i tehdy, když název regionu zemi napovídá. Snímek starší než ' +
      '90 dnů přestane zemi určovat úplně: poskytovatelé rozsahy vydávají ' +
      'průběžně a rozsah mohl mezitím přejít do jiného regionu, takže by ' +
      'z něj vyšla cizí země s plnou jistotou. Zpracovávají se adresy ' +
      'IPv4 i IPv6; která z nich se naměří, závisí na tom, po kterém ' +
      'protokolu se prohlížeč k webu skutečně připojil. Adresa IPv4 ' +
      'zapsaná v podobě mapované do IPv6 (`::ffff:1.2.3.4`) se posuzuje ' +
      'jako IPv4, protože jde o téhož hostitele.',
    changelog: {
      4:
        'Verze 3 zpracovávala jen adresy IPv4. Prohlížeč přitom na '
        + 'dvoustohovém stroji volí IPv6, takže u takového webu se korekce '
        + 'podle rozsahů poskytovatele neuplatnila ANI JEDNOU a verdikt '
        + 'spadl na geolokační databázi — na zdroj, kvůli kterému se '
        + 'rozsahy zaváděly. Verze 4 čte obě rodiny adres. Zároveň '
        + 'zavádí lhůtu 90 dnů: hlídala se jen existence snímku, takže ze '
        + 'snímku starého půl roku se vyslovil verdikt o zemi se stejnou '
        + 'jistotou jako z čerstvého, ačkoli rozsah mohl mezitím přejít '
        + 'do jiného regionu.',
      3:
        'Verze 2 uměla jen geolokační databázi, která u cloudových rozsahů '
        + 'selhává — adresa serveru v Azure Sweden Central u ní vycházela '
        + 'jako Spojené státy. Rezidenci proto nešlo potvrdit u žádného '
        + 'zákazníka hostovaného v cloudu. Verze 3 čte rozsahy zveřejněné '
        + 'poskytovatelem, což je zároveň silnější podklad: údaj pochází od '
        + 'toho, kdo o umístění serveru rozhoduje.',
      2:
        'Verze 1 poznávala CDN jen podle názvu domény, takže proxovaný web ' +
        'se nepoznal a jeho anycast adresa vyšla jako „prokazatelně mimo ' +
        'EU/EHP". Zároveň četla výplňový záznam databáze jako zjištěnou ' +
        'zemi: adresa serveru v Azure Sweden Central vracela country US se ' +
        'souřadnicí středu Spojených států a poloměrem nejistoty 1000 km, ' +
        'a z toho vzniklo doložené porušení. Týkalo by se každého ' +
        'zákazníka na Azure.',
    },
  },
];

/** Rychlé vyhledání podle id. */
const BY_ID = new Map(RULE_LIST.map((r) => [r.id, r]));

export const RULES = RULE_LIST;

/**
 * Plný identifikátor pravidla i s verzí: `nis2.headers.csp.v1`.
 *
 * Právě tenhle řetězec patří do záznamu auditu. Samotné `id` by za rok
 * neřeklo, co se testovalo.
 *
 * @param {string} id
 * @returns {string}
 * @throws když pravidlo neexistuje — překlep v id by jinak vyrobil záznam
 *   odkazující na pravidlo, které nikdy neexistovalo
 */
export function ruleRef(id) {
  const rule = BY_ID.get(id);
  if (!rule) throw new Error(`Neznámé pravidlo: ${id}`);
  return `${rule.id}.v${rule.version}`;
}

/** @param {string} id */
export function getRule(id) {
  return BY_ID.get(id) || null;
}

/**
 * Otisk celé sady pravidel.
 *
 * Do záznamu auditu se ukládá, aby šlo poznat, že mezi dvěma běhy někdo
 * sadu změnil — i když se u konkrétního nálezu verze pravidla nezměnila.
 *
 * Počítá se z id, verzí, popisů metody a mezí A ZE ZÁZNAMU ZMĚN. Pořadí
 * v poli výsledek neovlivní, protože se před hashováním třídí — jinak by
 * pouhé přeuspořádání souboru vypadalo jako změna pravidel.
 *
 * Changelog do otisku dřív nevstupoval. Přitom vysvětlení „proč se týž web
 * posuzuje jinak než dřív" je to jediné, co změnu verdiktu u nezměněného
 * webu ospravedlňuje — a šlo ho přepsat, aniž se otisk hnul.
 *
 * Pole se oddělují řídicími znaky (\u0000, \u0002), aby přesun textu
 * z konce jednoho pole na začátek dalšího nedal stejný otisk.
 */
export function rulesetDigest() {
  const canonical = RULE_LIST
    .map((r) =>
      [
        r.id,
        r.version,
        r.title,
        r.method,
        r.limits,
        // Klíče se třídí — pořadí vlastností objektu by jinak měnilo
        // otisk bez změny obsahu.
        Object.keys(r.changelog || {})
          .sort()
          .map((k) => `${k}=${r.changelog[k]}`)
          .join('\u0002'),
      ].join('\u0000')
    )
    .sort()
    .join('');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Metadata sady pro záznam auditu.
 */
export function rulesetInfo() {
  return {
    count: RULE_LIST.length,
    digest: rulesetDigest(),
  };
}

/**
 * Měří nástroj tohle pravidlo doopravdy?
 *
 * Výchozí je `true` — do registru se pravidlo přidává proto, že se podle
 * něj měří. Výslovné `false` označuje povinnost, kterou registr uvádí kvůli
 * úplnosti výčtu, ale nástroj ji neověřuje.
 */
export function isAutomated(rule) {
  return rule?.automated !== false;
}
