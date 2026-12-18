const gpsr = 'https://eur-lex.europa.eu/eli/reg/2023/988/oj/eng';
const crd = 'https://eur-lex.europa.eu/eli/dir/2011/83/2026-09-27/eng';
const prices = 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A52021XC1229%2806%29';
const dsa = 'https://eur-lex.europa.eu/eli/reg/2022/2065/oj/eng';
const wad = 'https://eur-lex.europa.eu/eli/dir/2016/2102/oj/eng';

const ecommerce = 'https://eur-lex.europa.eu/eli/dir/2000/31/oj';
const unfairPractices = 'https://eur-lex.europa.eu/eli/dir/2005/29';
const gdpr = 'https://eur-lex.europa.eu/eli/reg/2016/679/oj';
const eaa = 'https://eur-lex.europa.eu/eli/dir/2019/882/oj';
const greenClaims = 'https://eur-lex.europa.eu/eli/dir/2024/825/oj';

function observation(id, title, legalBasis, source, selector, pattern, limits) {
  return {
    id, version: 1, title, legalBasis, source, selector, pattern, limits,
    method: `Na načtené stránce se hledá viditelný text nebo přístupný popisek, který odpovídá vzoru ${pattern.source}.`,
  };
}

const content = 'main p, main li, main dt, main dd, main tr, main div, article p, article li, body > p, body > div > p';
const proximity = 'p, li, dt, dd, tr, label, small, strong, span, div';
const controls = 'button, a[href], input[type="submit"], [role="button"]';
const labelsAndLinks = 'a[href], h1, h2, h3, button, [role="button"], p, li';

const czechConsumer = 'https://e-sbirka.gov.cz/sb/1992/634';
const czechCivil = 'https://e-sbirka.gov.cz/sb/2012/89';
const czechWithdrawal = 'https://e-sbirka.gov.cz/sb/2026/159';
const withdrawalBasis = 'Občanský zákoník § 1830a, účinnost od 1. ledna 2027';

const emailMarketing = 'https://uoou.gov.cz/cinnost/obchodni-sdeleni/casto-kladene-otazky-k-zakonu-c-4802004-sb';
export const editorialEmoji = /(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)(?:[\uFE0E\uFE0F]|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)/u;

const czechAccessibility = 'https://e-sbirka.gov.cz/sb/2023/424';
const czechCookies = 'https://uoou.gov.cz/verejnost/qa-otazky-a-odpovedi/cookies';
const dataAct = 'https://eur-lex.europa.eu/eli/reg/2023/2854/oj';

export const EU_WEB_AUDITS = {
  'cz-cookie-withdrawal': {
    title: 'ČR — odvolání souhlasu s cookies',
    rules: [
      observation('cz.cookies.settings', 'Ovládací prvek pro opětovné nastavení cookies',
        'Zákon č. 127/2005 Sb., § 89 odst. 3 a GDPR čl. 7 odst. 3', czechCookies,
        controls, /nastavení cookies|spravovat cookies|změnit souhlas|odvolat souhlas|cookie (?:settings|preferences)|withdraw consent/i,
        'Ověřte, že je prvek dostupný po udělení souhlasu i na mobilu.'),
      {
        id: 'cz.cookies.revoke-behavior', version: 1, title: 'Chování po odvolání a obnovení stránky',
        legalBasis: 'GDPR čl. 7 odst. 3', source: czechCookies, manual: true,
        method: 'Mobilní průchod v testovacím prostředí zaznamená aktivitu známých volitelných trackerů.',
        limits: 'Ověřte odvolání souhlasu a následné síťové požadavky. Použijte čistý prohlížeč a seznam volitelných trackerů daného webu.',
      },
    ],
  },
  'cz-checkout-a11y': {
    title: 'ČR — přístupnost nákupního procesu',
    relatedLinks: /přístupnost|pristupnost|accessibility|obchodn[íi].{0,6}podm[íi]nk/i,
    rules: [
      observation('cz.checkout-a11y.info', 'Informace o přístupnosti služby',
        'Zákon č. 424/2023 Sb.', czechAccessibility,
        labelsAndLinks, /informace o přístupnosti|prohlášení o přístupnosti|accessibility (?:information|statement)/i,
        'Potvrďte působnost zákona. U mikropodniků poskytujících služby může platit výjimka.'),
      {
        id: 'cz.checkout-a11y.axe', version: 1, title: 'Automatické ověření WCAG na zadané stránce',
        legalBasis: 'Zákon č. 424/2023 Sb.', source: czechAccessibility, externalMeasurement: true,
        method: 'Axe ověří pravidla WCAG 2.1 AA na vykreslené stránce na zadané URL.',
        limits: 'Měření se vztahuje na zadanou stránku. Zadejte konkrétní veřejně dostupný krok nákupu.',
      },
      {
        id: 'cz.checkout-a11y.flow', version: 1, title: 'Košík a objednávka s klávesnicí',
        legalBasis: 'Zákon č. 424/2023 Sb.', source: czechAccessibility, manual: true,
        method: 'Na zadaných stavech objednávky se spouští axe a ověřuje dosažitelnost zadaných ovládacích prvků klávesou Tab.',
        limits: 'Ověřte zejména čtečku obrazovky, chybová hlášení a kroky dostupné až při testovací objednávce.',
      },
    ],
  },
  'eu-data-act': {
    title: 'Data Act — informace o datech chytrých zařízení',
    relatedLinks: /data act|data zařízení|údaje o datech|přístup.{0,15}dat|product data|data access/i,
    rules: [
      observation('eu.data-act.generated', 'Druh, formát a odhadovaný objem vytvářených dat',
        'Data Act čl. 3 odst. 2 písm. a)', dataAct,
        proximity, /(?:typ|druh|formát|objem).{0,30}(?:dat|údajů)|(?:type|format|volume) of (?:product |generated )?data/i,
        'Ověřte všechny tři údaje pro konkrétní připojený výrobek před uzavřením smlouvy.'),
      observation('eu.data-act.storage', 'Způsob ukládání a doba uchování dat',
        'Data Act čl. 3 odst. 2 písm. b) a c)', dataAct,
        proximity, /lokáln[ěí]|v cloudu|doba uchování|real[- ]time|stored (?:locally|remotely)|retention period/i,
        'Ověřte průběžné vytváření dat, místo ukládání a dobu uchování v kontextu konkrétního výrobku.'),
      observation('eu.data-act.access', 'Způsob přístupu k datům a jejich exportu',
        'Data Act čl. 3 odst. 2 písm. d)', dataAct,
        proximity, /přístup k datům|export dat|získat data|vymazat data|access (?:the |your )?data|export (?:the |your )?data|erase (?:the |your )?data/i,
        'Ověřte postup přístupu, získání a případného vymazání dat včetně technických podmínek.'),
    ],
  },
  'cz-newsletter': {
    title: 'ČR — newsletter a odhlášení',
    relatedLinks: /newsletter|odběr|odhláš|odhlasi|subscribe|ochrana soukromí/i,
    rules: [
      observation('cz.newsletter.opt-out', 'Informace o odmítnutí marketingu při zadání kontaktu',
        'Zákon č. 480/2004 Sb., § 7 odst. 3', emailMarketing,
        'form label, form p, form legend, form small, form button', /(?:odmít|nepřeji si|nechci).{0,70}(?:marketing|obchodní sdělení|nabídk|newsletter)|bez zasílání.{0,30}(?:nabídek|sdělení)/i,
        'Při využití kontaktu stávajícího zákazníka ověřte jednoduchou a bezplatnou možnost odmítnutí už při poskytnutí kontaktu.'),
      observation('cz.newsletter.public-unsubscribe', 'Veřejný prvek pro odhlášení z odběru',
        'Zákon č. 480/2004 Sb., § 7 odst. 3 a 4', emailMarketing,
        controls, /odhlásit.{0,30}(?:odběr|newsletter|novinek)|zrušit odběr|^unsubscribe[.!]?$/i,
        'Odkaz nalezený na webu nenahrazuje ověření každého doručeného obchodního sdělení.'),
      {
        id: 'cz.newsletter.message', version: 1, title: 'Odhlášení z doručeného newsletteru',
        legalBasis: 'Zákon č. 480/2004 Sb., § 7 odst. 3 a 4', source: emailMarketing, manual: true,
        method: 'Ověření na doručené zprávě v testovací schránce.',
        limits: 'V testovacím e-mailu ověřte dostupný a účinný postup odhlášení a potvrďte, že schránka další rozesílku nedostane.',
      },
    ],
  },
  'web-editorial': {
    title: 'Redakční kontrola webu',
    relatedLinks: /kontakt|o nás|obchodn[íi].{0,6}podm[íi]nk|privacy|contact|about us|terms/i,
    rules: [
      observation('web.editorial.placeholder', 'Zástupné texty a zbytky šablon', 'Redakční pravidlo', null,
        labelsAndLinks.concat(', input[placeholder]'), /lorem ipsum|\[insert[^\]]+\]|\[doplň[^\]]+\]|\{\{[^}]+\}\}|your company name|název vaší firmy/i,
        'Nahraďte zástupný text konkrétním obsahem. Ověřte kontext ukázek a dokumentace.'),
      observation('web.editorial.inline-note', 'Interní poznámky a nedokončené sekce', 'Redakční pravidlo', null,
        'h1, h2, h3, p, li', /^(?:TODO\b|TBD\b|DOPLNIT\b|COMING SOON\b|JIŽ BRZY\b)/i,
        'Ověřte, zda má být poznámka veřejná. Nahraďte ji hotovým obsahem nebo sekci dočasně skryjte.'),
      observation('web.editorial.emoji', 'Emotikony v ovládacích prvcích a podmínkách', 'Volitelné redakční pravidlo', null,
        'nav a, nav button, form button, form label, [role="button"], main article p', editorialEmoji,
        'Pokud styl webu vyžaduje text bez emotikonů, zvažte jejich odstranění. U tlačítek zachovejte srozumitelný popisek.'),
    ],
  },
  'cz-eshop': {
    title: 'E-shop pro český trh',
    relatedLinks: /obchodn[íi].{0,6}podm[íi]nk|kontakt|o nás|reklamac|odstoup|vrácení|doprava|platba/i,
    rules: [
      observation('cz.shop.trader', 'Totožnost a kontaktní údaje prodávajícího', 'Občanský zákoník § 1820', czechCivil,
        proximity.concat(', address'), /prodávající|provozovatel|identifikační číslo|\bIČO?\s*[:.]?\s*\d{8}/i,
        'Ověřte úplnost názvu, adresy a kontaktních údajů prodávajícího.'),
      observation('cz.shop.complaints', 'Informace o uplatnění reklamace', 'Zákon o ochraně spotřebitele § 13', czechConsumer,
        proximity, /reklamační řád|jak reklamovat|reklamaci (?:můžete|lze) uplatnit|práv[oa] z vadného plnění/i,
        'Ověřte české znění, postup a místo uplatnění reklamace.'),
      observation('cz.shop.adr', 'Informace o příslušném subjektu ADR', 'Zákon o ochraně spotřebitele § 14', czechConsumer,
        proximity.concat(', a[href]'), /mimosoudní.{0,45}(?:řešení|řešením).{0,45}spor|Česká obchodní inspekce|finanční arbitr/i,
        'Ověřte, zda je pro daný obor uveden příslušný subjekt a jeho webová adresa.'),
      observation('cz.shop.withdrawal-info', 'Poučení o odstoupení v češtině', 'Občanský zákoník § 1820', czechCivil,
        proximity, /právo odstoupit|lhůt[au].{0,45}odstoupení|odstoupit.{0,45}14 dnů/i,
        'Ověřte úplné poučení v češtině a jeho použitelnost pro konkrétní smlouvu.'),
    ],
  },
  'cz-withdrawal': {
    title: 'ČR — online odstoupení od smlouvy',
    effectiveFrom: '2027-01-01',
    relatedLinks: /odstoupení|odstoupeni|odstoupit|vrácení|vraceni|obchodn[íi].{0,6}podm[íi]nk/i,
    rules: [
      observation('cz.withdrawal.entry', 'Vstupní prvek pro odstoupení', withdrawalBasis, czechWithdrawal,
        controls, /^(?:online\s+)?(?:odstoupit od smlouvy|odstoupení od smlouvy)(?:\s+online)?[.!]?$/i,
        'Ověřte výraznost, snadnou dostupnost a funkčnost po celou lhůtu. Sken vyhledává běžné formulace.'),
      observation('cz.withdrawal.form', 'Formulář nebo pole pro identifikaci smlouvy', withdrawalBasis, czechWithdrawal,
        'form label, form legend, form h2, form h3, form input[placeholder]', /odstoupení|číslo (?:objednávky|smlouvy)|identifikace smlouvy/i,
        'Ověřte pole pro identifikaci spotřebitele a smlouvy a elektronický kontakt pro potvrzení.'),
      observation('cz.withdrawal.confirm', 'Ovládací prvek pro potvrzení odstoupení', withdrawalBasis, czechWithdrawal,
        controls, /^(?:potvrdit|odeslat) odstoupení(?: od smlouvy)?[.!]?$/i,
        'Na testovací objednávce ověřte, že ovládací prvek skutečně odešle prohlášení.'),
      {
        id: 'cz.withdrawal.receipt', version: 1, title: 'Doručení potvrzení o odstoupení',
        legalBasis: withdrawalBasis, source: czechWithdrawal, manual: true,
        method: 'Ověřuje se pomocí testovací objednávky a testovací e-mailové schránky.',
        limits: 'Ověřte doručení potvrzení na trvalém nosiči včetně obsahu, data a času podání.',
      },
    ],
  },
  'eu-geo-blocking': {
    title: 'Geo-blocking — dostupnost z více zemí EU',
    rules: [
      {
        id: 'eu.geo.access', version: 1, title: 'Rozdíl v dostupnosti stránky',
        legalBasis: 'Nařízení 2018/302 čl. 3 odst. 1', source: 'https://eur-lex.europa.eu/eli/reg/2018/302/oj',
        method: 'Porovnají se koncové stavy HTTP ze dvou nezávislých měřicích bodů.',
        limits: 'Rozdílný stav HTTP může způsobit ochrana proti automatizaci, dočasná chyba nebo zákonná výjimka.',
      },
      {
        id: 'eu.geo.redirect', version: 1, title: 'Rozdíl v přesměrování',
        legalBasis: 'Nařízení 2018/302 čl. 3 odst. 2', source: 'https://eur-lex.europa.eu/eli/reg/2018/302/oj',
        method: 'Porovná se posloupnost adres HTTP přesměrování s vynecháním parametrů.',
        limits: 'Souhlas s přesměrováním a dostupnost původní verze se ověřují ručně v prohlížeči.',
      },
      {
        id: 'eu.geo.language', version: 1, title: 'Rozdíl v deklarovaném jazyce',
        legalBasis: 'Nařízení 2018/302 čl. 3 odst. 2', source: 'https://eur-lex.europa.eu/eli/reg/2018/302/oj',
        method: 'Při stejné jazykové preferenci se porovná hlavička Content-Language.',
        limits: 'Hlavička je doplňkový signál. Vizuální verze webu, souhlas a právní důvod vyžadují ruční posouzení.',
      },
    ],
  },
  'eu-trader': {
    title: 'E-shop — údaje o obchodníkovi a nákupu',
    relatedLinks: /kontakt|o nás|obchodní podmínky|reklamac|vrácení|doprava|dodání|contact|about us|terms|returns|refund|delivery|shipping|impressum|agb|versand/i,
    rules: [
      observation('eu.trader.identity', 'Název obchodníka', 'Směrnice 2000/31/ES čl. 5 odst. 1 písm. a)', ecommerce,
        proximity, /provozovatel|prodávající|obchodní firma|obchodní název|company name|operated by|legal name|firmenname|\b(?:s\.\s*r\.\s*o\.|gmbh|limited|ltd\.)/i,
        'Ověřte úplný právní název a jeho vztah k provozovateli webu.'),
      observation('eu.trader.address', 'Fyzická adresa obchodníka', 'Směrnice 2000/31/ES čl. 5 odst. 1 písm. b)', ecommerce,
        proximity.concat(', address'), /sídlo|adresa provozovatele|registered (?:office|address)|business address|geschäftsanschrift|\b\d{3}\s?\d{2}\s+[\p{L}]/iu,
        'Ověřte, že jde o skutečnou adresu usazení obchodníka.'),
      observation('eu.trader.contact', 'Kontaktní e-mail', 'Směrnice 2000/31/ES čl. 5 odst. 1 písm. c)', ecommerce,
        proximity.concat(', a[href]'), /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i,
        'Ověřte, že zveřejněná adresa umožňuje přímý kontakt s obchodníkem.'),
      observation('eu.trader.registration', 'Identifikační nebo registrační údaj', 'Směrnice 2000/31/ES čl. 5 odst. 1 písm. d)', ecommerce,
        proximity, /(?:IČO?|identifikační číslo|company (?:number|registration)|handelsregister|registration number)\s*[:#.]?\s*[\dA-Z-]{3,}/i,
        'Ověřte příslušný rejstřík, zapsané číslo a použitelnost povinnosti.'),
      observation('eu.trader.delivery', 'Informace o dodání', 'Směrnice 2011/83/EU čl. 6 odst. 1 písm. g)', crd,
        proximity, /doba dodání|termín dodání|dodací lhůta|dodáme do|pracovních dnů|delivery (?:time|within|estimate)|dispatch(?:ed)? within|lieferzeit/i,
        'Ověřte podmínky a dobu dodání pro konkrétní zboží a destinaci.'),
      observation('eu.trader.complaints', 'Informace o vyřizování reklamací', 'Směrnice 2011/83/EU čl. 6 odst. 1 písm. g) a l)', crd,
        proximity, /reklamační řád|jak reklamovat|vyřizování reklamací|complaints (?:policy|handling|procedure)|beschwerdeverfahren/i,
        'Ověřte podmínky a dostupnost postupu pro konkrétní nabídku.'),
      observation('eu.trader.withdrawal-info', 'Informace o právu na odstoupení', 'Směrnice 2011/83/EU čl. 6 odst. 1 písm. h)', crd,
        proximity, /právo odstoupit|lhůt[au].{0,35}odstoupení|odstoupit.{0,45}14 dnů|right (?:of|to) withdraw(?:al)?|withdrawal period|widerrufsrecht/i,
        'Ověřte lhůtu, podmínky, postup a použitelnost práva pro danou smlouvu.'),
    ],
  },
  'eu-reviews': {
    title: 'Spotřebitelské recenze — transparentnost ověřování',
    relatedLinks: /recenz|hodnocen|reviews?|ratings?|bewertungen|review policy/i,
    rules: [
      observation('eu.reviews.presence', 'Signál zveřejněných recenzí', 'Směrnice 2005/29/ES čl. 7 odst. 6', unfairPractices,
        labelsAndLinks.concat(', [itemprop="reviewCount"], [itemprop="ratingValue"]'),
        /(?:zákaznické|spotřebitelské) recenze|customer reviews|product reviews|kundenbewertungen|\d+\s*(?:recenz[íe]|reviews?|bewertungen)/i,
        'Ověřte, zda web skutečně zobrazuje spotřebitelské recenze daného produktu.'),
      observation('eu.reviews.disclosure', 'Vysvětlení, zda a jak se recenze ověřují', 'Směrnice 2005/29/ES čl. 7 odst. 6 a příloha I bod 23b', unfairPractices,
        proximity, /(?:ověřujeme|neověřujeme|ověřování).{0,55}recenz|recenz.{0,55}(?:ověřujeme|neověřujeme|způsob ověření)|(?:verify|do not verify|verification of).{0,55}reviews?|reviews?.{0,55}(?:are verified|are not verified|are checked)|bewertungen.{0,55}(?:geprüft|nicht geprüft)/i,
        'Ověřte, zda vysvětlení odpovídá praxi a je dostupné tam, kde se recenze zobrazují.'),
      observation('eu.reviews.verified-label', 'Označení ověřeného nákupu', 'Směrnice 2005/29/ES příloha I bod 23b', unfairPractices,
        proximity, /ověřený nákup|ověřený zákazník|verified (?:purchase|buyer|customer)|verifizierter kauf/i,
        'Označení je důvodem k ověření skutečného procesu a přiměřenosti kontrol.'),
    ],
  },
  'eu-privacy-notice': {
    title: 'GDPR — informace při sběru osobních údajů',
    relatedLinks: /osobn[íi]ch údaj|ochrana soukromí|zpracov[aá]n[íi] údaj|soukromí|privacy|data protection|datenschutz/i,
    rules: [
      observation('eu.privacy.controller', 'Totožnost nebo kontakt správce', 'GDPR čl. 13 odst. 1 písm. a)', gdpr,
        proximity, /správce (?:osobních údajů|údajů)|data controller|controller of (?:your|personal) data|verantwortliche stelle/i,
        'Ověřte skutečnou totožnost a kontaktní údaje správce a případného zástupce.'),
      observation('eu.privacy.purpose', 'Účely zpracování', 'GDPR čl. 13 odst. 1 písm. c)', gdpr,
        proximity, /účel(?:y|em|ům)? zpracování|proč.{0,24}zpracováváme|purposes? of (?:the )?processing|why we process|verarbeitungszweck/i,
        'Ověřte konkrétní účely pro všechna data sbíraná v daném formuláři.'),
      observation('eu.privacy.legal-basis', 'Právní základ zpracování', 'GDPR čl. 13 odst. 1 písm. c)', gdpr,
        proximity, /právní (?:základ|titul|důvod)|legal (?:basis|grounds?)|rechtsgrundlage/i,
        'Ověřte odpovídající právní základ u jednotlivých účelů.'),
      observation('eu.privacy.retention', 'Doba nebo kritéria uchování', 'GDPR čl. 13 odst. 2 písm. a)', gdpr,
        proximity, /doba (?:uchování|uložení)|jak dlouho.{0,35}(?:uchováváme|zpracováváme)|retention period|how long we (?:keep|retain)|speicherdauer/i,
        'Ověřte, zda jsou uvedeny doby nebo určitelná kritéria uchování.'),
      observation('eu.privacy.rights', 'Práva subjektu údajů a stížnost', 'GDPR čl. 13 odst. 2 písm. b) až d)', gdpr,
        proximity, /právo na (?:přístup|opravu|výmaz|přenositelnost)|právo podat stížnost|right to (?:access|rectification|erasure|lodge a complaint)|recht auf (?:auskunft|löschung)/i,
        'Ověřte všechny relevantní informace, možnost stížnosti a praktickou cestu k uplatnění práv.'),
    ],
  },
  'eu-eaa-info': {
    title: 'EAA — informace o přístupnosti služby',
    relatedLinks: /přístupnost|pristupnost|accessibility|barrierefreiheit|obchodní podmínky|terms/i,
    rules: [
      observation('eu.eaa.info', 'Informace o přístupnosti služby', 'Směrnice 2019/882 čl. 13 odst. 2 a příloha V', eaa,
        proximity, /informace o přístupnosti|prohlášení o přístupnosti|accessibility (?:information|statement)|informationen zur barrierefreiheit/i,
        'Ověřte působnost EAA, dostupnost informací a jejich vztah ke konkrétní službě.'),
      observation('eu.eaa.explanation', 'Vysvětlení přístupnosti a fungování služby', 'Směrnice 2019/882 příloha V bod 1', eaa,
        proximity, /(?:služba|služby).{0,65}(?:splňuje.{0,25}přístupnost|požadavky na přístupnost)|(?:service|services).{0,65}(?:meets?|complies with).{0,30}accessibility|dienst.{0,65}barrierefreiheitsanforderungen/i,
        'Ověřte popis služby, její fungování a konkrétní vysvětlení plnění relevantních požadavků.'),
    ],
  },
  'eu-green-claims': {
    title: 'Environmentální tvrzení a označení',
    rules: [
      observation('eu.green.generic', 'Obecné environmentální tvrzení', 'Směrnice 2005/29/ES příloha I bod 4a ve znění směrnice 2024/825', greenClaims,
        proximity, /ekologick[ýáée]|šetrn[ýáé] k životnímu prostředí|eco[- ]?friendly|environmentally friendly|umweltfreundlich/i,
        'Posuďte, zda je tvrzení na stejném médiu konkrétně vysvětleno a zda má odpovídající podklady.'),
      observation('eu.green.offsets', 'Tvrzení o neutrálním nebo sníženém dopadu', 'Směrnice 2005/29/ES příloha I bod 4c ve znění směrnice 2024/825', greenClaims,
        proximity, /(?:klimaticky|uhlíkově) neutrální|[úu]hlíkov[áé] neutralita|carbon[- ]neutral|climate[- ]neutral|net[- ]zero|klimaneutral/i,
        'Ověřte, zda je tvrzení o produktu založené na kompenzaci emisí mimo jeho hodnotový řetězec.'),
      observation('eu.green.label', 'Označení udržitelnosti', 'Směrnice 2005/29/ES příloha I bod 2a ve znění směrnice 2024/825', greenClaims,
        proximity.concat(', img[alt]'), /značka udržitelnosti|ekoznačka|ekologick[áé] certifikace|eco[- ]?label|sustainability (?:label|certification)|umweltzeichen/i,
        'Ověřte, zda je označení založeno na certifikačním systému nebo zavedeno orgánem veřejné moci.'),
    ],
  },
  'eu-gpsr': {
    title: 'GPSR — nabídka výrobku',
    rules: [
      observation('eu.gpsr.product', 'Identifikace výrobku', 'GPSR čl. 19 písm. c)', gpsr,
        proximity, /\bsku\b|\be(an|pc)\b|\bgtin\b|product (?:id|code)|kód (?:výrobku|produktu)|model\s*[:#]/i,
        'Ověřte, že identifikátor, typ a snímek patří právě nabízenému výrobku.'),
      observation('eu.gpsr.manufacturer', 'Výrobce a jeho kontakty', 'GPSR čl. 19 písm. a)', gpsr,
        proximity, /výrobce|manufacturer|hersteller/i,
        'Ověřte identitu výrobce a jeho poštovní i elektronickou adresu v kontextu nabídky.'),
      observation('eu.gpsr.responsible', 'Odpovědná osoba v EU', 'GPSR čl. 19 písm. b)', gpsr,
        proximity, /odpovědn[áé] osob[ay]|(?:eu |european )?responsible person|verantwortliche person/i,
        'Ověřte, zda výrobce sídlí mimo EU a zda jsou uvedeny správné kontakty odpovědné osoby.'),
      observation('eu.gpsr.warnings', 'Bezpečnostní upozornění', 'GPSR čl. 19 písm. d)', gpsr,
        proximity, /bezpečnostní (?:upozornění|pokyny|informace)|varování|safety (?:warning|information|instructions)|warnings?|warnhinweise/i,
        'Potřebná varování, jejich platnost a jazyk závisejí na výrobku a trhu.'),
    ],
  },
  'eu-prices': {
    title: 'Oznamování slev — předchozí cena',
    rules: [
      observation('eu.prices.prior', 'Označení předchozí ceny při slevě', 'Směrnice 98/6/ES čl. 6a', prices,
        proximity, /(?:předchozí|nejnižší|původní) cena|(?:prior|previous|lowest|original) price|niedrigster preis/i,
        'Ověřte, zda jde o oznámenou slevu a správnou variantu. Správnost částky vyžaduje cenovou historii a posouzení použitelných výjimek.'),
    ],
  },
  'eu-checkout': {
    title: 'Práva spotřebitelů — objednávka',
    rules: [
      observation('eu.checkout.total', 'Celková cena v objednávce', 'Směrnice 2011/83/EU čl. 8 odst. 2', crd,
        proximity, /(?:celkem k úhradě|celková cena|k zaplacení|order total|total to pay|grand total|gesamtbetrag)/i,
        'Ověřte, že jde o konečnou cenu včetně relevantních poplatků a že je viditelná těsně před objednáním.'),
      observation('eu.checkout.payment', 'Tlačítko objednávky se závazkem platby', 'Směrnice 2011/83/EU čl. 8 odst. 2', crd,
        controls, /objednávka zavazující k platbě|objednat a zaplatit|objednat s povinností platby|order with obligation to pay|order and pay|zahlungspflichtig bestellen/i,
        'Kontrola proběhla bez odeslání objednávky. Ověřte finální krok, správný kontext ovládacího prvku a místní jazykové znění.'),
    ],
  },
  'eu-withdrawal': {
    title: 'Práva spotřebitelů — odstoupení od smlouvy',
    rules: [
      observation('eu.withdrawal.entry', 'Vstup do procesu odstoupení', 'Směrnice 2011/83/EU čl. 11a', crd,
        controls, /odstoupit od smlouvy|odstoupení od smlouvy|withdraw from (?:the |your )?contract|widerrufen|widerruf(?: starten)?/i,
        'Úplný průchod a potvrzení odstoupení vyžadují vhodnou testovací objednávku.'),
    ],
  },
  'eu-dsa': {
    title: 'DSA — transparentnost online platformy',
    rules: [
      observation('eu.dsa.interface', 'Ovládání ukončení služby', 'DSA čl. 25', dsa,
        controls, /zrušit (?:účet|předplatné)|ukončit (?:službu|předplatné)|cancel (?:subscription|membership|account)|unsubscribe|kündigen/i,
        'Posouzení manipulativního rozhraní vyžaduje porovnání celých cest k přihlášení a ukončení a ověření působnosti DSA.'),
      observation('eu.dsa.ad-label', 'Označení reklamy', 'DSA čl. 26 odst. 1 písm. a)', dsa,
        labelsAndLinks.concat(', span, small'), /^(?:reklama|inzerce|sponzorováno|placená propagace|ad|advertisement|sponsored|anzeige|werbung)[.:]?$/i,
        'Ověřte, že označení je srozumitelně spojeno s konkrétní reklamou.'),
      observation('eu.dsa.ad-sponsor', 'Označení zadavatele nebo plátce reklamy', 'DSA čl. 26 odst. 1 písm. b) a c)', dsa,
        proximity, /zadavatel reklamy|placeno kým|zaplaceno uživatelem|paid for by|advertiser\s*:|sponsored by|bezahlt von/i,
        'Ověřte vazbu na konkrétní reklamu a zda je odlišný plátce uveden, pokud je to relevantní.'),
      observation('eu.dsa.ad-targeting', 'Vysvětlení zobrazení reklamy', 'DSA čl. 26 odst. 1 písm. d)', dsa,
        labelsAndLinks, /proč (?:se mi zobrazuje|vidím) (?:tuto reklamu|tato reklama)|why (?:am i seeing|this) (?:this )?ad|proč tato reklama|warum diese werbung/i,
        'Ověřte obsah a dostupnost vysvětlení parametrů pro konkrétní reklamu.'),
      observation('eu.dsa.recommenders', 'Vysvětlení doporučování nebo volba řazení', 'DSA čl. 27', dsa,
        labelsAndLinks, /jak (?:fungují|vybíráme) doporučení|proč (?:tohle|toto) vidím|how (?:we recommend|recommendations work)|why am i seeing this|nastavení doporučení|recommendation settings/i,
        'Úplnost hlavních parametrů a případné volby preferencí ověřte v podmínkách a v příslušném rozhraní.'),
    ],
  },
  'eu-public-web': {
    title: 'Přístupnost veřejného sektoru — prohlášení',
    rules: [
      observation('eu.wad.statement', 'Prohlášení o přístupnosti', 'Směrnice 2016/2102 čl. 7 odst. 1', wad,
        labelsAndLinks, /prohlášení o přístupnosti|accessibility statement|erklärung zur barrierefreiheit/i,
        'Ověřte, zda prohlášení patří auditovanému webu a obsahuje aktuální a přístupné informace.'),
      observation('eu.wad.feedback', 'Zpětná vazba k přístupnosti', 'Směrnice 2016/2102 čl. 7 odst. 1 písm. b)', wad,
        content.concat(', a[href]'), /(?:přístupnost.{0,60}(?:zpětná vazba|nahlásit|kontakt)|(?:zpětná vazba|nahlásit problém).{0,60}přístupnost)|accessibility feedback|report an accessibility (?:issue|problem)/i,
        'Ruční kontrola má ověřit, že odkaz funguje a umožňuje oznámit problém s přístupností.'),
      observation('eu.wad.enforcement', 'Informace o postupu vymáhání', 'Směrnice 2016/2102 čl. 7 odst. 1 písm. c)', wad,
        labelsAndLinks, /postup pro vymáhání|vymáhání práva|opravný prostředek|enforcement procedure|enforcement body|durchsetzungsverfahren/i,
        'Ověřte odkaz na příslušný postup a použitelnost pro daný veřejný subjekt.'),
    ],
  },
};
