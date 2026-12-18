import { archivePdf, recordPilotTelemetry } from './azure-pilot.js';
import { auditGeoBlocking, geoBlockConfigured } from './geo-block-audit.js';
import { reportFilename, reportHostname } from './report-filename.js';
import { EU_WEB_AUDITS } from './eu-web-rules.js';
import { auditEuWebPage } from './eu-web-audit.js';
import express from 'express';
import http from 'http';
import { randomUUID, timingSafeEqual } from 'crypto';
import { WebSocketServer } from 'ws';
import cors from 'cors';
import { hlidejStariSnimku } from './cloud-ranges.js';
import path from 'path';
import fs from 'fs';
import { runAutonomousTest, comparePages, auditTranslations, extractInternalLinks, analyzeSecurityVulnerabilities, auditAccessibility, auditNIS2AndPQC, auditGreenAndResidency, generateAutoHealPatch, auditCRA_SBOM, runChaosTest, getGridEnergyStatus, auditAIAct, auditStrictCookies, auditCRAVulnerabilities, checkPage, checkForm } from './agent.js';
import { fetchTranslations } from './db-connector.js';
import { authenticateToken } from './auth.js';
import { auth } from './db.js';
import { assertPublicHttpUrl, resolvePublicHttpTarget } from './ssrf-guard.js';
import { MAX_AGENT_STEPS, omezKroky, vynutHeadless } from './agent-limits.js';
import { fetchPripnute } from './safe-fetch.js';
import { isTokenEmailAllowed, accessConfig } from './access-control.js';
import { verifySlackRequest, parseSlackPayload } from './slack-verify.js';
import { sendSlackNotification } from './slack-notifier.js';
import * as db from './db.js';
import { redactEventData } from './pii-redactor.js';
import { SCREENSHOTS_DIR, VIDEOS_DIR, SDK_DIR, FRONTEND_DIST_DIR, ensureDir } from './paths.js';
import { resolveSpaFallback } from './spa-fallback.js';
import { popisUkonceni, souhrnneUkonceni } from './finish-policy.js';
import { zaznamBehu, stavMonitoru } from './run-result.js';
import { STAV_SLOTU, posudSpusteniMonitoru } from './monitor-slot.js';
import {
  appendRecord,
  verifyChain,
  recordsForSession,
  readLedger,
  auditResultOf,
} from './audit-ledger.js';
import { buildCaseFile, renderCaseFileHtml } from './case-file.js';
import { renderCaseFilePdf } from './case-file-pdf.js';
import { accessWarnings } from './access-control.js';
import {
  createAnchor,
  readAnchors,
  anchorSummary,
  recordAnchorDelivery,
  DEFAULT_ANCHOR_INTERVAL_MS,
} from './ledger-anchor.js';
import {
  rulesForAudit,
  verdictsForAudit,
  overallVerdict,
  AUDIT_TITLES,
} from './audit-scope.js';

import { serverBuildInfo } from './build-info.js';
import {
  jeZaseknuty,
  zaznamPrerusenehoBehu,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_STALE_MS,
} from './stale-runs.js';

/**
 * Rozdělané běhy TOHOHLE procesu.
 *
 * Klíč je sessionId, hodnota časovač tepu. Slouží ke dvěma věcem: běh
 * si díky tepu drží známku života v databázi, a při korektním vypnutí
 * víme, které záznamy máme dopsat — bez dotazu do databáze, na který
 * při SIGTERM nemusí být čas.
 */
const beziciBehy = new Map();

/** Identita procesu. Kdyby běželo víc instancí, jde poznat, čí běh je čí. */
const instanceId = randomUUID();

/**
 * Začne běhu tepat.
 *
 * Bez tepu nejde odlišit dlouhý ŽIVÝ běh od mrtvého — podle času startu
 * vypadají stejně. Zabít živý běh přitom znamená zahodit výsledek,
 * o kterém se uživatel nikdy nedozví, takže se to nesmí odhadovat.
 */
function zacniTepat(sessionId) {
  const tep = async () => {
    try {
      await db.saveSession(sessionId, { heartbeatAt: new Date().toISOString(), instanceId });
    } catch (err) {
      // Neúspěšný tep běh neshazuje. Nejhorší následek je, že hlídač
      // po prahu prohlásí živý běh za mrtvý — a to je pořád lepší než
      // shodit běh kvůli zápisu, který s měřením nesouvisí.
      console.warn(`Tep běhu ${sessionId} selhal:`, err.message);
    }
  };
  tep();
  const timer = setInterval(tep, HEARTBEAT_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  beziciBehy.set(sessionId, timer);
}

/** Běh doběhl (jakkoli) — tep se zastaví. */
function prestanTepat(sessionId) {
  const timer = beziciBehy.get(sessionId);
  if (timer) clearInterval(timer);
  beziciBehy.delete(sessionId);
}

/**
 * Je tenhle běh už v neměnném záznamu?
 *
 * Rychlá cesta je příznak v databázi, ROZHODUJE ale samotný záznam:
 * příznak se ukládá tím zápisem, jehož selhání jako jediné tuhle
 * situaci vyrábí, takže spoléhat na něj znamená pojistku, která
 * nefunguje právě když má.
 *
 * Nečitelný záznam se bere jako „možná tam je" — přepsat běh, o kterém
 * nevíme, je horší než ho nechat k ručnímu posouzení.
 */
function jeVZaznamu(sessionData, sessionId) {
  if (sessionData?.ledger?.recorded === true) return true;
  try {
    return recordsForSession(sessionId).length > 0;
  } catch (err) {
    console.warn(`Záznam pro běh ${sessionId} se nepodařilo přečíst:`, err.message);
    return true;
  }
}

/**
 * Dopíše zaseknuté běhy.
 *
 * Volá se ze tří míst: při startu (doučistí zombie po předchozím
 * procesu), periodicky (kryje tvrdé pády, kde vypnutí neproběhne)
 * a při SIGTERM (pro běhy tohohle procesu).
 *
 * Přerušený běh se zapisuje jako `failed` s důvodem v `runErrors`.
 * NIKDY jako `completed` — ten stav ve spisu znamená „výsledek platí" —
 * a nikdy mezi `bugs`, protože to není nález o testovaném webu.
 */
async function doucistiZaseknuteBehy(duvod = 'bez-tepu') {
  let sessions;
  try {
    sessions = await db.getRunningSessions();
  } catch (err) {
    console.warn('Nepodařilo se načíst rozdělané běhy:', err.message);
    return 0;
  }

  let dopsano = 0;
  for (const session of sessions) {
    // 1. Běhy TOHOHLE procesu se nekontrolují vůbec.
    //
    // Jsou v `beziciBehy`, takže z definice žijí — a jediné chybné
    // rozhodnutí (třeba série neúspěšných tepů kvůli kvótě Firestore)
    // by živému běhu zastavilo tep a připravilo ho o možnost doložit,
    // že běží. Zabít živý běh znamená zahodit výsledek, o kterém se
    // uživatel nikdy nedozví.
    if (beziciBehy.has(session.id)) continue;

    if (!jeZaseknuty(session)) continue;

    // 2. Stav se čte ZNOVU těsně před zápisem.
    //
    // Mezi dotazem a zápisem je několik síťových operací na položku —
    // běh mohl mezitím doběhnout. Přepsat hotový výsledek na `failed`
    // by ho nenávratně zahodilo a spis by běh vykázal jako neprůkazný,
    // tedy tvrzení o vlastním měření, které neodpovídá skutečnosti.
    let cerstvy;
    try {
      cerstvy = await db.getSession(session.id);
    } catch (err) {
      console.warn(`Běh ${session.id} se nepodařilo ověřit:`, err.message);
      continue;
    }
    if (cerstvy?.status !== 'running') continue;
    if (beziciBehy.has(session.id)) continue;
    if (!jeZaseknuty(cerstvy)) continue;

    // 3. Běh, který je už v neměnném záznamu, se nepřepisuje.
    //
    // `recordInLedger` se volá PŘED finálním zápisem session. Když ten
    // zápis selže, zůstane v databázi `running`, zatímco v ledgeru už je
    // položka o dokončeném běhu. Otisk kryje `status`, `summary`
    // i `runErrors` — přepsat je znamená, že spis vytiskne „Otisk
    // souhlasí: Ne". Tedy signál o porušené integritě záznamu, který
    // způsobil náš vlastní úklid, na nejcitlivějším místě dokumentu.
    //
    // ČTE SE ZE ZÁZNAMU, ne z příznaku v databázi.
    //
    // `cerstvy.ledger.recorded` do databáze zapisuje právě ten zápis,
    // jehož selhání celou situaci vytvořilo — příznak tedy chybí přesně
    // v případě, na který má pojistka reagovat. Kontrolní vlna to
    // ověřila: session zůstala `running` bez `ledger`, hlídač ji přepsal
    // a spis by zákazníka obvinil z manipulace se záznamem.
    if (jeVZaznamu(cerstvy, session.id)) {
      console.warn(
        `Běh ${session.id} visí jako running, ale je už v neměnném záznamu. `
        + 'Nepřepisuji — vyžaduje ruční posouzení.'
      );
      continue;
    }

    try {
      await db.saveSession(session.id, zaznamPrerusenehoBehu(cerstvy, duvod));
      dopsano++;
    } catch (err) {
      console.warn(`Běh ${session.id} se nepodařilo dopsat:`, err.message);
    }
  }
  if (dopsano > 0) {
    console.log(`Dopsáno ${dopsano} zaseknutých běhů (${duvod}).`);
  }
  return dopsano;
}


// Global error handlers to prevent unhandled rejections from crashing the process
// Po nezachycené výjimce je proces v nedefinovaném stavu (viselé Playwright
// prohlížeče, poloviční zápisy do Firestore). Logovat a běžet dál je
// anti-pattern — ukončíme se a spoléháme na restart přes process manager.
let isShuttingDown = false;

function shutdownWithError() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  try {
    server.close(() => process.exit(1));
  } catch {
    process.exit(1);
  }
  // Pojistka, kdyby se server.close() zaseklo na otevřených spojeních.
  // Bez .unref() — unref'nutý timer event loop neudrží a pojistka by se
  // nikdy nevykonala, přesně naopak, než komentář sliboval.
  setTimeout(() => process.exit(1), 5000);
}

process.on('uncaughtException', (err) => {
  console.error('Kritická chyba: Uncaught Exception:', err);
  if (process.env.NODE_ENV === 'test') return;
  shutdownWithError();
});

// Stejná politika jako u uncaughtException: neošetřené odmítnutí promise
// znamená, že nějaká cesta kódem doběhla v nedefinovaném stavu.
// (Dřív se tu jen logovalo, což bylo v rozporu s komentářem výš.)
process.on('unhandledRejection', (reason, promise) => {
  console.error('Kritická chyba: Unhandled Rejection at:', promise, 'reason:', reason);
  if (process.env.NODE_ENV === 'test') return;
  shutdownWithError();
});

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

// Za reverzní proxy / TLS terminátorem je jinak req.protocol vždy 'http'
// a req.ip je IP proxy, což rozbíjí rate limiting podle klienta.
// Pozor: Number('true') je NaN a Express pro NaN nedůvěřuje žádnému hopu,
// takže nejpravděpodobnější zápis TRUST_PROXY=true by ochranu tiše vypnul.
function parseTrustProxy(raw) {
  if (!raw) return false;
  const value = String(raw).trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value; // IP, CIDR nebo seznam ('loopback', '10.0.0.0/8', ...)
}
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

// ─────────────────────────────────────────────────────────────────────────────
// Rate limiting. Záměrně bez další závislosti — in-memory okno stačí pro
// jednoinstanční nasazení, kterým aplikace dnes je (viz wsClients a
// recentEventsCache). Při škálování na víc instancí nahradit Redisem.
//
// Chrání hlavně: /api/auraguard/report (veřejný, zapisuje do Firestore),
// /api/trigger-test (brute-force sdíleného secretu) a audit endpointy
// (každý request spouští Chromium).
// ─────────────────────────────────────────────────────────────────────────────
function rateLimit({ windowMs, max, keyFn = (req) => req.ip }) {
  const hits = new Map();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (now > entry.resetAt) hits.delete(key);
    }
  }, windowMs);
  if (typeof sweep.unref === 'function') sweep.unref();

  return (req, res, next) => {
    const key = keyFn(req) || 'unknown';
    const now = Date.now();
    const entry = hits.get(key);

    if (!entry || now > entry.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (entry.count >= max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'Příliš mnoho požadavků. Zkuste to za chvíli.' });
    }
    entry.count += 1;
    next();
  };
}

// Obecný strop pro celé API.
const apiLimiter = rateLimit({ windowMs: 60_000, max: 300 });
// Telemetrie je veřejná a zapisuje do DB — limit per projekt, ne per IP
// (jeden web má mnoho návštěvníků s různými IP).
// Klíčováno DVOJICÍ projekt+IP. Samotný `project` je neověřený vstup od
// anonyma, takže by útočník posláním cizího klíče vyčerpal okno konkrétního
// zákazníka (DoS jeho telemetrie). Samotná IP zase nefunguje, protože web
// má mnoho návštěvníků.
const reportLimiter = rateLimit({
  windowMs: 60_000,
  max: 600,
  keyFn: (req) => `${req.body?.project || 'unknown'}|${req.ip}`,
});
// Druhá vrstva: strop na projekt bez ohledu na IP, ale výrazně vyšší.
const reportProjectLimiter = rateLimit({
  windowMs: 60_000,
  max: 5000,
  keyFn: (req) => req.body?.project || req.ip,
});
// Endpointy spouštějící prohlížeč nebo LLM — drahé, přísnější limit.
const heavyLimiter = rateLimit({ windowMs: 60_000, max: 20 });
// CI/CD trigger chráněný sdíleným secretem — brzda na brute-force.
const triggerLimiter = rateLimit({ windowMs: 60_000, max: 10 });

// CORS: veřejné SDK/telemetrické cesty mají otevřené CORS (volají je weby
// zákazníků), zbytek API je omezen na povolené originy z ALLOWED_ORIGINS.
// V dev (bez ALLOWED_ORIGINS) se povolí lokální vývojové originy.
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://localhost:3000')
  .split(',').map((s) => s.trim()).filter(Boolean);

const publicCors = cors(); // permisivní — pro veřejné SDK endpointy
const restrictedCors = cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true); // server-to-server / curl / stejný původ
    return cb(null, allowedOrigins.includes(origin));
  },
  credentials: true,
});

app.use((req, res, next) => {
  const isPublicSdk =
    req.path.startsWith('/sdk') ||
    req.path === '/api/auraguard/report' ||
    req.path === '/api/auraguard/sdk.js';
  return (isPublicSdk ? publicCors : restrictedCors)(req, res, next);
});

app.use(express.json({ limit: '10mb' }));
// Artefakty mají vlastní, výrazně vyšší limit: stránka se session o padesáti
// krocích načte padesát screenshotů najednou a obecných 300/min by na ni
// nestačilo. Chráněné jsou capability tokenem, ne limitem.
const artifactLimiter = rateLimit({ windowMs: 60_000, max: 2000 });
app.use(['/api/screenshots', '/api/videos'], artifactLimiter);
app.use('/api', apiLimiter);

// Cesty z paths.js, ne z process.cwd()/path.resolve() — agent.js zapisoval
// jinam, než server.js servíroval, takže artefakty vracely 404, pokud se
// server spustil z jiného adresáře.
const screenshotsDir = ensureDir(SCREENSHOTS_DIR);
const videosDir = ensureDir(VIDEOS_DIR);

// ─────────────────────────────────────────────────────────────────────────────
// Artefakty (screenshoty, videa) byly dřív servírované přes express.static bez
// autentizace. Názvy jsou `<sessionId>_step_N.png`, takže s dřívějším
// predikovatelným sessionId (Date.now()) šly cizí screenshoty prostě uhodnout —
// a ty typicky obsahují přihlášené obrazovky.
//
// Bearer token tu použít nejde: <img src> ani <video src> hlavičky neposílají.
// Řešíme capability tokenem — každá session má `artifactToken` (128 bit),
// který se posílá v query. Bez znalosti tokenu je artefakt nedostupný.
// Jméno souboru navíc prochází regexem a servíruje se root-relativně, takže
// neprojde path traversal.
// ─────────────────────────────────────────────────────────────────────────────
const ARTIFACT_NAME = /^[A-Za-z0-9_-]+\.(png|webm)$/;

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Vydá artefakt (screenshot, video) vlastníkovi běhu.
 *
 * PROČ UŽ NE CAPABILITY TOKEN V QUERY
 * Dřív stačil `?t=<artifactToken>`, protože `<img src>` neumí posílat
 * hlavičky. Jenže Caddy zapisuje celé URI do access logu s retencí
 * 720 hodin — token tam tedy skončil u každého požadavku a kdo se dostal
 * k logům, dostal se ke všem screenshotům všech běhů.
 *
 * Nástroj přitom cizím webům vytýká úniky přes URL a vlastní
 * `lib/download.js` má u sebe poznámku, proč token do query nepatří.
 * U artefaktů se to porušovalo.
 *
 * Klient je proto načítá `fetch`em s hlavičkou `Authorization` a podstrkuje
 * prohlížeči jako blob — viz `hooks/useArtifact.js`.
 */
function serveArtifact(dir) {
  return async (req, res) => {
    const name = req.params.file;
    if (!ARTIFACT_NAME.test(name)) {
      return res.status(400).json({ error: 'Neplatný název souboru.' });
    }

    // Názvy artefaktů: `<sessionId>_step_<n>.png` a `<sessionId>_video.webm`
    // (viz agent.js). Z obou se sessionId vytáhne odstraněním přípony.
    const sessionId = name
      .replace(/_step_\d+\.png$/, '')
      .replace(/_video\.webm$/, '');

    try {
      const session = await db.getSession(sessionId);
      // 404 i u cizího běhu: rozlišovat „neexistuje" od „není tvůj" by
      // prozradilo, které identifikátory v systému jsou obsazené.
      if (!session || session.userId !== req.user.userId) {
        return res.status(404).json({ error: 'Artefakt nenalezen.' });
      }
    } catch (err) {
      console.error('Chyba ověření artefaktu:', err);
      return res.status(500).json({ error: 'Artefakt se nepodařilo ověřit.' });
    }

    res.sendFile(name, { root: dir }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'Artefakt nenalezen.' });
    });
  };
}

app.get('/api/screenshots/:file', authenticateToken, serveArtifact(screenshotsDir));
app.get('/api/videos/:file', authenticateToken, serveArtifact(videosDir));

app.use('/sdk', express.static(ensureDir(SDK_DIR)));

const PORT = process.env.PORT || 3001;
// Veřejná adresa serveru. Dřív se do generovaného SDK reflektovala hlavička
// Host z requestu — útočník s kontrolou nad Host (nebo přes cache poisoning)
// tak mohl přesměrovat telemetrii zákazníků na vlastní server.
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || '';
// Sdílený kanál pro živou telemetrii; doručení je filtrované podle ws.userId.
const GLOBAL_WS_CHANNEL = 'global_auraguard';

const MAX_ANALYZED_EVENTS = 200;

// ─────────────────────────────────────────────────────────────────────────────
// Strop na souběžně běžící Playwright instance. Každý audit i test spouští
// Chromium; bez limitu vyčerpá pár desítek paralelních požadavků RAM stroje.
// ─────────────────────────────────────────────────────────────────────────────
const MAX_CONCURRENT_BROWSERS = parseInt(process.env.MAX_CONCURRENT_BROWSERS, 10) || 3;
// Strop, po kterém se slot uvolní i bez dokončené odpovědi (zamrzlý handler).
//
// POZOR NA VZTAH K `MAX_AGENT_STEPS`.
// Deset minut na padesát kroků je asi dvanáct sekund na krok. Krok přitom
// zahrnuje čekání na prvek (5 s timeout u kliknutí), načtení stránky,
// snímek obrazovky i extrakci prvků, takže dlouhý ZDRAVÝ běh tenhle strop
// běžně překročí. Pojistka na zamrzlý handler pak vystřelí na běhu, který
// jen trvá — uvolní slot, zatímco Chromium žije dál, a `MAX_CONCURRENT_BROWSERS`
// přestane platit.
//
// Číslo níž NENÍ změřená horní mez běhu; je to velkorysá rezerva, aby
// pojistka nestřílela na zdravé běhy. Kdy opravdu vystřelí, se pozná
// z `/api/ops/browser-slots` — viz `uvolnenoPojistkou`. Kdyby to číslo rostlo,
// je to buď zaseklý handler, nebo je rezerva pořád malá; hádat, co
// z toho, nemá smysl, proto se to počítá a vykazuje.
const BROWSER_SLOT_MAX_HOLD_MS = parseInt(process.env.BROWSER_SLOT_MAX_HOLD_MS, 10)
  || Math.max(30 * 60_000, MAX_AGENT_STEPS * 30_000);

const browserSlots = {
  inUse: 0,
  // Kolikrát slot uvolnila pojistka místo dokončené odpovědi. Každé takové
  // uvolnění znamená, že jsme SI NEJSPÍŠ PŮJČILI kapacitu navíc: Chromium
  // z toho běhu mohlo pořád běžet.
  uvolnenoPojistkou: 0,
  tryAcquire() {
    if (this.inUse >= MAX_CONCURRENT_BROWSERS) return false;
    this.inUse += 1;
    return true;
  },
  release() {
    this.inUse = Math.max(0, this.inUse - 1);
  },
  stav() {
    return {
      inUse: this.inUse,
      max: MAX_CONCURRENT_BROWSERS,
      maxHoldMs: BROWSER_SLOT_MAX_HOLD_MS,
      uvolnenoPojistkou: this.uvolnenoPojistkou,
    };
  },
};

/** Odmítne požadavek s 429, když nejsou volné sloty pro prohlížeč. */
function browserSlotGuard(req, res, next) {
  if (!browserSlots.tryAcquire()) {
    res.set('Retry-After', '30');
    return res.status(429).json({ error: 'Server právě zpracovává maximum souběžných testů. Zkuste to za chvíli.' });
  }
  // Slot se uvolní, až odpověď doopravdy skončí.
  //
  // Dřív se poslouchalo i na 'close', jenže ten padne i když se klient odpojí
  // uprostřed zpracování — Chromium přitom běží dál. Šlo tak limit obejít
  // spamováním požadavků a okamžitým odpojením.
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    browserSlots.release();
  };
  res.on('finish', release);
  // Pojistka pro případ, že se odpověď nikdy neodešle (např. zamrzlý handler).
  //
  // Uvolnit slot je menší zlo než ho ztratit natrvalo — ale NENÍ to zadarmo.
  // Nevíme, jestli Chromium z toho běhu dojelo; může běžet dál a pak je
  // souběžných prohlížečů víc, než kolik `MAX_CONCURRENT_BROWSERS` slibuje.
  // Proto se to nedělá tiše: hlásí se to a počítá.
  const safetyTimer = setTimeout(() => {
    if (released) return;
    browserSlots.uvolnenoPojistkou += 1;
    console.error(
      `[SLOT] Pojistka uvolnila slot po ${BROWSER_SLOT_MAX_HOLD_MS} ms bez dokončené `
      + `odpovědi (${req.method} ${req.originalUrl}). Prohlížeč z toho běhu mohl `
      + `zůstat naživu — souběžných instancí teď může být víc než `
      + `${MAX_CONCURRENT_BROWSERS}. Celkem takových uvolnění: `
      + `${browserSlots.uvolnenoPojistkou}.`
    );
    release();
  }, BROWSER_SLOT_MAX_HOLD_MS);
  if (typeof safetyTimer.unref === 'function') safetyTimer.unref();
  res.on('finish', () => clearTimeout(safetyTimer));
  next();
}

// Whitelist polí, která smí klient měnit přes PATCH /api/monitors/:id.
// Mimo něj zůstávají userId, lastRunTime, lastRunStatus, lastRunBugsCount.
const MONITOR_PATCHABLE_FIELDS = [
  'name', 'url', 'goal', 'interval', 'active', 'provider', 'model', 'host',
  'maxSteps', 'mode', 'trackExceptions', 'trackPromiseRejections',
  'trackLongTasks', 'trackNetworkErrors', 'slowApiThresholdMs',
];

// Pozn.: dřív tu byla in-memory `sessions` mapa — zapisovalo se do ní, ale
// nikdy se z ní nečetlo, takže jen rostla. Zdrojem pravdy je Firestore.
// WebSocket clients map: sessionId -> Set of WS connections
const wsClients = new Map();

// ─────────────────────────────────────────────────────────────────────────────
// SSRF: middleware, které ověří uživatelem zadanou URL dřív, než na ni server
// pošle prohlížeč nebo HTTP požadavek. Ověřenou URL dá do req.safeUrl.
//
// Dřív se assertPublicHttpUrl volal ručně jen na 3 endpointech z ~15 — právě
// proto, že se handlery přidávaly kopírováním. Middleware to řeší systémově.
// ─────────────────────────────────────────────────────────────────────────────
function urlGuard(pick = (req) => req.body?.url) {
  return async (req, res, next) => {
    const raw = pick(req);
    if (!raw) return res.status(400).json({ error: 'Chybí URL.' });
    try {
      req.safeUrl = await assertPublicHttpUrl(raw);
      next();
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// LLM host allowlist: `host` se dřív bral přímo z těla requestu a queryLLM na
// něj poslal POST — tedy libovolný POST na interní službu. Host teď pochází
// výhradně z konfigurace serveru; klient smí zvolit jen provider a model.
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULT_LLM_HOST = process.env.LLM_HOST || 'http://localhost:11434';
const ALLOWED_LLM_HOSTS = (process.env.ALLOWED_LLM_HOSTS ?? DEFAULT_LLM_HOST)
  .split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Je v týhle instalaci vůbec nějaký LLM?
 *
 * `ALLOWED_LLM_HOSTS=` (prázdné) znamená VYPNUTO — proto `??` místo `||`,
 * které by prázdný řetězec přepsalo výchozím localhostem.
 *
 * Bez tohohle rozlišení skončilo nasazení bez Ollamy tak, že každý běh
 * agenta v AI režimu spadl na odmítnuté spojení na localhost:11434.
 * Uživatel dostal „fetch failed" a neměl šanci poznat, že jde o chybějící
 * konfiguraci, ne o chybu testovaného webu.
 */
export const isLlmConfigured = () => ALLOWED_LLM_HOSTS.length > 0;

/** Režimy agenta, které se bez LLM obejdou. */
const LLM_FREE_MODES = new Set(['monkey', 'smoke_test']);

function resolveLlmHost(requested) {
  if (!requested) return DEFAULT_LLM_HOST;
  return ALLOWED_LLM_HOSTS.includes(requested) ? requested : DEFAULT_LLM_HOST;
}

/**
 * Vrátí chybovou hlášku, pokud zvolený režim potřebuje LLM a žádný není.
 * Jinak null.
 */
function llmUnavailableFor(mode) {
  if (LLM_FREE_MODES.has(mode) || isLlmConfigured()) return null;
  return 'Tahle instalace nemá nakonfigurovaný jazykový model, takže režimy '
    + 'závislé na LLM nejsou k dispozici. Použijte režim "monkey" (náhodná '
    + 'interakce) nebo "smoke_test". Compliance skenery (NIS2/PQC, CRA, AI Act, '
    + 'GDPR, EAA, DORA) fungují bez LLM v plném rozsahu.';
}

function sanitizeLlmConfig(raw = {}) {
  return {
    provider: raw.provider || 'ollama',
    model: raw.model || 'llama3',
    host: resolveLlmHost(raw.host),
  };
}

// Helper to broadcast step updates to WebSocket clients for a session
function broadcastToSession(sessionId, data) {
  const clients = wsClients.get(sessionId);
  if (clients) {
    const payload = JSON.stringify(data);
    clients.forEach((ws) => {
      if (ws.readyState === 1) { // OPEN
        ws.send(payload);
      }
    });
  }
}

// REST Endpoints
/**
 * Zapíše dokončený audit do neměnného záznamu.
 *
 * Selhání zápisu NESMÍ shodit dokončený audit — výsledek už existuje
 * a zahodit ho kvůli logu by bylo horší. Nesmí se ale ani zamlčet: session
 * si nese `ledger.recorded`, takže report umí říct „tenhle běh v záznamu
 * není" místo aby doložitelnost jen předstíral.
 */
function recordInLedger(sessionData, rules = []) {
  try {
    const record = appendRecord({
      sessionId: sessionData.id,
      target: sessionData.url,
      userId: sessionData.userId,
      // Identifikátory pravidel, na která se běh odvolává. Spis pak vytiskne
      // znění JEN těchto — dřív tiskl celý registr pod nadpisem „Znění
      // použitých pravidel", takže kontrolor četl i o kontrolách, které
      // vůbec neproběhly.
      //
      // Agentní běh (prozkoumání aplikace jazykovým modelem) se na žádné
      // pravidlo registru neodvolává, a prázdný seznam to říká pravdivě.
      rules,
      // Do otisku jde to, co tvoří zjištění. Předpis je vyexportovaný
      // v audit-ledger.js, aby ho spis mohl použít k PŘEPOČÍTÁNÍ otisku
      // a k porovnání — jinak by to bylo číslo, které nikdo neověří.
      result: auditResultOf(sessionData),
    });
    sessionData.ledger = { recorded: true, hash: record.hash, recordedAt: record.recordedAt };
  } catch (err) {
    console.error('Zápis do záznamu auditů selhal:', err.message);
    sessionData.ledger = { recorded: false, error: err.message };
  }
}

/**
 * Zapíše do spisu okno, ve kterém se nezměřilo nic.
 *
 * PROČ TO NENÍ JEN ŘÁDEK V LOGU
 * Spis se staví ze session, ne ze záznamů řetězu. Kdyby mezera existovala
 * jen v logu, byl by mezi dvěma měřeními prostě delší odstup — a čtenář
 * by nepoznal, jestli se neměřilo, nebo se měřilo a výsledek se ztratil.
 * To druhé je obvinění, to první je fakt; splývat nesmí.
 *
 * PROČ TO VYPADÁ JAKO BĚH
 * Protože to běh je — jen nedoběhlý. Použít stejný tvar jako u ostatních
 * přerušených běhů (`zaznamPrerusenehoBehu`) znamená, že to spis umí
 * vytisknout bez jediné nové větve, otisk se počítá stejným předpisem
 * a `overOtisk` najde session v databázi. Vlastní druh záznamu by naopak
 * skončil jako „session už v databázi není" — tedy jako podezření
 * z manipulace u něčeho, co je v pořádku. Tuhle chybu už tenhle spis
 * jednou udělal u 45 ze 48 záznamů.
 *
 * `status` NIKDY `completed`: `bugs` zůstávají prázdné, protože o webu
 * se nezjistilo nic. Věta o příčině jde do `runErrors` — chyby našeho
 * měření se nikdy nemíchají mezi nálezy o auditovaném webu.
 */
async function zapisMezeruVMereni(monitor, mezera) {
  const od = new Date(mezera.od || Date.now()).toISOString();
  const sessionData = {
    id: mezera.sessionId,
    userId: monitor.userId,
    url: monitor.url,
    goal: monitor.goal,
    // Čas ZAČÁTKU nezměřeného okna, ne čas zápisu. Spis běhy řadí podle
    // `timestamp`, takže se mezera vytiskne tam, kam patří — mezi měření,
    // která ji obklopují.
    timestamp: od,
    isSynthetic: true,
    monitorId: monitor.id,
    steps: [],
    bugs: [],
    ...zaznamPrerusenehoBehu({}, 'nespusteno'),
  };

  await db.saveSession(sessionData.id, sessionData);
  // Do řetězu stejnou cestou jako každý jiný běh. Mezera, která by
  // v řetězu chyběla, by se dala nepozorovaně smazat ze session.
  recordInLedger(sessionData);
  // Otisk a stav zápisu doplní `recordInLedger` až po prvním uložení.
  await db.saveSession(sessionData.id, sessionData);
  console.warn(
    `[NexusSync Web Assurance] Mezera v měření monitoru ${monitor.id}: běh ${mezera.sessionId} `
    + `rezervovaný v ${od} nikdy nezačal měřit. Zapsáno do spisu.`
  );
}

/**
 * Ověření neporušenosti záznamu.
 *
 * Dostupné každému přihlášenému záměrně: kdo má důkazy doložit, musí je
 * umět i ověřit, aniž by o to musel žádat.
 */
app.get('/api/ledger/verify', authenticateToken, (req, res) => {
  try {
    // Ověřuje se podmnožina vlastníka. Ověření celého souboru sem vracelo
    // počet záznamů všech nájemců a v `problems` i jejich sessionId —
    // a projevilo by se to zrovna ve chvíli porušené integrity, tedy tehdy,
    // kdy se to hodí nejmíň.
    const mine = readLedger().filter(
      (r) => !r.__malformed && r.userId === req.user.userId
    );
    const result = verifyChain(undefined, mine);

    // Kontrola nad podmnožinou NEODHALÍ smazání ani vložení — mezi dvěma
    // záznamy vlastníka leží cizí, takže navazování ověřit nelze. Tvrdit
    // z ní „řetěz je neporušený" bylo nepodložené.
    //
    // Plná kontrola běží nad celým souborem, ale ven jde jen jediný boolean:
    // počty ani cizí identifikátory ne.
    const full = verifyChain();
    const anchor = anchorSummary(readLedger(), readAnchors(), full.ok);

    res.json({
      // Celkový výsledek shrnuje obě kontroly i stav kotvy. Zelená fajfka
      // vedle červeného řádku byla matoucí.
      ok: result.ok && full.ok && anchor.state !== 'broken',
      ownRecordsOk: result.ok,
      fullChainOk: full.ok,
      count: result.count,
      scope: result.scope,
      problems: result.problems.map(({ index, problem }) => ({ index, problem })),
      anchor: {
        state: anchor.state,
        anchoredAt: anchor.anchoredAt,
        rationale: anchor.rationale,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Ruční ukotvení otisku.
 *
 * Automatické ukotvení nechává na konci řetězu nekrytou mezeru danou
 * periodou. Před předáním spisu se proto hodí ukotvit ručně, aby byl kryt
 * i nejnovější záznam.
 *
 * Vrací text kotvy — ten je potřeba uschovat MIMO tento systém. Kopie
 * uložená vedle záznamu důkazní hodnotu nemá.
 */
app.post('/api/ledger/anchor', authenticateToken, async (req, res) => {
  try {
    const { anchor, message } = createAnchor({
      note: `ruční ukotvení (${req.user.email || req.user.userId})`,
    });
    // `message` obsahuje počet záznamů CELÉHO řetězu, tedy i cizích auditů.
    // Uživateli se posílá text bez toho řádku; provozovatel má úplné znění
    // v logu a v CLI skriptu.
    res.json({
      anchoredAt: anchor.anchoredAt,
      headHash: anchor.headHash,
      message: message.replace(/^Položek v záznamu:.*$/m, '').replace(/\n{3,}/g, '\n\n'),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Záznamy k jedné session. Filtrováno na vlastníka — cizí audity sem nepatří. */
app.get('/api/ledger/session/:sessionId', authenticateToken, (req, res) => {
  try {
    const records = recordsForSession(req.params.sessionId)
      .filter((r) => r.userId === req.user.userId);
    res.json(records);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Spis za období — to, co se odevzdává při kontrole.
 *
 * `format=pdf` drží slot pro prohlížeč: vykreslení spouští Chromium a bez
 * limitu by opakovaný export položil stroj stejně jako spuštěné audity.
 */
app.get('/api/case-file', authenticateToken, (req, res, next) => {
  // Slot drží jen PDF: vykreslení spouští Chromium. Strojově čitelný export
  // důkazů žádný prohlížeč nepotřebuje a vyčerpané sloty ho blokovat nemají.
  if (req.query.format === 'pdf') return browserSlotGuard(req, res, next);
  return next();
}, async (req, res) => {
  const startedAt = Date.now();
  try {
    const { from, to, format = 'json' } = req.query;

    for (const [name, value] of [['from', from], ['to', to]]) {
      if (value && Number.isNaN(Date.parse(value))) {
        return res.status(400).json({ error: `Neplatné datum v parametru ${name}.` });
      }
    }

    // Úplná kontrola řetězu. Do spisu z ní jde jen boolean — počty ani
    // cizí sessionId ne.
    const fullChain = verifyChain();

    const sessions = await db.getSessionsDetailed(req.user.userId);
    // Záznam se filtruje na vlastníka stejně jako běhy — spis nesmí
    // prozradit, že v systému existují cizí audity.
    const records = readLedger().filter(
      (r) => !r.__malformed && r.userId === req.user.userId
    );

    const caseFile = buildCaseFile({
      sessions,
      records,
      from,
      to,
      subject: req.user.email || req.user.userId,
      // Kotva se ověřuje proti CELÉMU řetězu, ne proti podmnožině uživatele:
      // ukotvuje se otisk hlavy, což je vlastnost celého souboru. Ven jde
      // jen stav a čas — počet položek ani cizí identifikátory ne.
      //
      // Plná kontrola řetězu je podmínkou: nad porušeným řetězem kotva
      // nedokládá nic, protože ukotvený otisk pak může sedět na čemkoli.
      anchor: anchorSummary(readLedger(), readAnchors(), fullChain.ok),
      fullChainOk: fullChain.ok,
    });

    if (format === 'json') {
      return res.json(caseFile);
    }

    if (format === 'pdf') {
      const html = renderCaseFileHtml(caseFile);
      const pdf = await renderCaseFilePdf(html);
      const hosts = new Set(caseFile.runs.map(({ target }) => reportHostname(target)).filter(Boolean));
      const host = hosts.size > 1 ? 'vice-webu' : [...hosts][0];
      const filename = reportFilename(host, 'spis-skenu');
      let archiveStatus = 'served';
      try {
        const archiveId = await archivePdf(pdf);
        if (archiveId) {
          res.setHeader('X-Report-Archive-Id', archiveId);
          archiveStatus = 'archived';
        }
      } catch {
        archiveStatus = 'archive-unavailable';
        res.setHeader('X-Report-Archive-Status', 'unavailable');
        console.warn('PDF se podařilo vytvořit, ale soukromé úložiště je nedostupné.');
      }
      recordPilotTelemetry('pdf', 'case-file', archiveStatus, startedAt);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
      return res.send(pdf);
    }

    return res.status(400).json({ error: 'Neznámý formát. Použij json nebo pdf.' });
  } catch (err) {
    if (req.query.format === 'pdf') recordPilotTelemetry('pdf', 'case-file', 'failed', startedAt);
    console.error('Export spisu selhal:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Z čeho je postavený BĚŽÍCÍ server.
 *
 * Bez přihlášení schválně: je to provozní údaj, ne data zákazníka, a
 * potřebuje ho i ten, kdo řeší, proč mu nasazení „nezabralo". Commit
 * repozitáře není tajemství — kód je u zákazníka v prohlížeči.
 *
 * Frontend si svou verzi nese z buildu; rozdíl proti téhle znamená, že
 * prohlížeč drží starý bundle.
 */
app.get('/api/version', (req, res) => {
  // ZÁMĚRNĚ BEZ PŘIHLÁŠENÍ — a záměrně BEZ provozních údajů.
  //
  // Odznak verze ve frontendu tenhle endpoint čte před přihlášením, aby
  // uměl ohlásit nesoulad mezi nasazeným frontendem a serverem. Proto tu
  // je jen `commit` a `buildTime`.
  //
  // Stav slotů sem nepatří a chvíli tu omylem byl: `inUse` je vytížení
  // serveru, které by nepřihlášený pozorovatel mohl vyčítat v čase
  // a načasovat podle něj vyčerpání kapacity. Je to slabý únik, ale
  // zadarmo a bez důvodu.
  res.json(serverBuildInfo());
});

/**
 * Provozní stav slotů pro prohlížeč. Za přihlášením.
 *
 * `uvolnenoPojistkou > 0` znamená, že `MAX_CONCURRENT_BROWSERS` možná
 * neplatí — pojistka uvolnila slot, aniž bychom věděli, jestli Chromium
 * z toho běhu dojelo. Z logu se to nedozví nikdo, kdo se zrovna nedívá,
 * takže to má být i dotazovatelné.
 */
app.get('/api/ops/browser-slots', authenticateToken, (req, res) => {
  res.json(browserSlots.stav());
});

app.get('/api/auth/access', authenticateToken, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ allowed: true });
});

app.get('/api/sessions', authenticateToken, async (req, res) => {
  try {
    const list = await db.getSessions(req.user.userId);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/sessions/:id', authenticateToken, async (req, res) => {
  try {
    const session = await db.getSession(req.params.id);
    if (!session) {
      return res.status(404).json({ error: 'Relace nenalezena.' });
    }
    if (session.userId !== req.user.userId) {
      return res.status(403).json({ error: 'Přístup odepřen. Relace nepatří vám.' });
    }
    res.json(session);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Mock translations API for dynamic loading test
app.get('/api/mock-translations', (req, res) => {
  res.json({
    "hn.title": "Hacker News",
    "hn.new": "new",
    "hn.past": "past",
    "hn.comments": "comments",
    "hn.ask": "ask",
    "hn.show": "show",
    "hn.jobs": "jobs",
    "hn.submit": "submit"
  });
});

/**
 * Co tahle konkrétní instalace umí.
 *
 * Frontend si podle toho nastaví výchozí režim a schová volby, které by
 * stejně skončily chybou. Bez toho uživatel klikne na AI režim, počká
 * a dostane „fetch failed".
 *
 * Bez autentizace schválně: přihlašovací obrazovka potřebuje vědět, co
 * nabídnout, ještě než se kdokoli přihlásí. Nevrací nic citlivého — jen
 * příznaky funkcí, žádné hosty ani tokeny.
 */
app.get('/api/capabilities', (req, res) => {
  res.json({
    llmConfigured: isLlmConfigured(),
    // Režimy, které jsou v týhle instalaci reálně použitelné.
    agentModes: isLlmConfigured()
      ? ['ai', 'smart_monkey', 'monkey', 'smoke_test']
      : ['monkey', 'smoke_test'],
    // Compliance skenery na LLM nezávisí — běží vždycky.
    complianceAudits: ['nis2', 'cra', 'cve', 'eaa', 'ai-act', 'gdpr', 'dora', 'green', ...Object.keys(EU_WEB_AUDITS).filter((slug) => slug !== 'eu-geo-blocking' || geoBlockConfigured())],
    // Kolik skenů smí běžet zároveň.
    //
    // Klient to potřebuje vědět, aby si dávkoval „komplexní audit". Dokud to
    // nevěděl, poslal všech deset naráz, server jich devět odmítl kódem 429
    // a uživatel dostal chybovou hlášku místo výsledků — přestože server
    // fungoval přesně tak, jak měl.
    maxConcurrentBrowsers: MAX_CONCURRENT_BROWSERS,
  });
});

// 1. Run Autonomous Test
app.post('/api/run-test', authenticateToken, heavyLimiter, urlGuard(), async (req, res) => {
  const { goal, model, headless, maxSteps, mode, provider, testLogin, testPassword } = req.body;
  const url = req.safeUrl;

  if (mode !== 'monkey' && mode !== 'smart_monkey' && !goal) {
    return res.status(400).json({ error: 'Chybí cíl testu.' });
  }

  // Chybějící LLM se musí ohlásit TEĎ, ne až selháním spojení uvnitř agenta.
  // Kontrola je před založením session, aby po sobě nezůstávala mrtvá session
  // ve stavu "running".
  const llmError = llmUnavailableFor(mode || 'ai');
  if (llmError) {
    return res.status(503).json({ error: llmError, llmConfigured: false });
  }

  // Nepredikovatelné ID: `session_${Date.now()}` šlo uhodnout (odposlech cizího
  // WebSocketu, stahování cizích screenshotů) a při dvou requestech ve stejné
  // milisekundě se session slily dohromady.
  const sessionId = `session_${randomUUID()}`;
  const artifactToken = randomUUID();
  const sessionData = {
    id: sessionId,
    userId: req.user.userId,
    artifactToken,
    url,
    goal: mode === 'monkey' 
      ? 'Průzkumný test (Monkey Mode - bez AI)' 
      : (mode === 'smart_monkey' ? 'Chytrý průzkum s AI (Smart Monkey)' : goal),
    status: 'running',
    steps: [],
    bugs: [],
    summary: '',
    timestamp: new Date().toISOString()
  };

  // Express 4 nepředává odmítnuté promise z async handleru do error middleware,
  // takže selhání zápisu tu dřív znamenalo request visící do timeoutu
  // a jedinou stopou byl unhandledRejection.
  try {
    await db.saveSession(sessionId, sessionData);
  } catch (err) {
    console.error('Nepodařilo se založit session:', err);
    return res.status(503).json({ error: 'Session se nepodařilo založit. Zkuste to znovu.' });
  }

  // Tep začíná hned, jak je běh v databázi. Bez něj by ho hlídač
  // po prahu prohlásil za mrtvý, i kdyby normálně pokračoval.
  zacniTepat(sessionId);

  // Return sessionId immediately, run Playwright test in background
  res.json({ sessionId, artifactToken, status: 'running' });

  // Background agent run
  const llmConfig = {
    ...sanitizeLlmConfig({ provider, model, host: req.body.host }),
    // headless natvrdo true mimo dev — klient si nesmí na serveru otevřít GUI
    // prohlížeč, a maxSteps má strop, aby jeden request nevytížil stroj.
    headless: vynutHeadless(headless),
    maxSteps: omezKroky(maxSteps),
    mode: mode || 'ai',
    // Odkliknutí cookie lišty se dá vypnout.
    //
    // Nástroj kliknutím na cizí stránce JEDNÁ, ne měří. Rozpoznání lišty
    // je zpřísněné (překryv + text o cookies + jednoznačné znění
    // tlačítka), ale úsudek je to pořád — a zákazník, který si testuje
    // aplikaci se schvalovacími workflow, musí mít možnost říct ne.
    dismissCookieBanner: req.body.dismissCookieBanner !== false,
    testLogin: testLogin || '',
    testPassword: testPassword || ''
  };

  // Test běží na pozadí až po odeslání odpovědi, takže slot pro prohlížeč
  // se drží ručně (res.finish by ho uvolnil předčasně).
  (async () => {
    if (!browserSlots.tryAcquire()) {
      // `return` je před `try`/`finally` níž, takže se tep musí zastavit
      // tady — jinak by běh, který se nikdy nespustil, tepal navěky
      // a hlídač by ho považoval za živý.
      prestanTepat(sessionId);
      sessionData.status = 'failed';
      sessionData.summary = 'Server zpracovává maximum souběžných testů. Zkuste to znovu za chvíli.';
      await db.saveSession(sessionId, sessionData).catch(() => {});
      broadcastToSession(sessionId, { type: 'failed', error: sessionData.summary, summary: sessionData.summary });
      return;
    }
    try {
      try {
        if (mode === 'crawler') {
          broadcastToSession(sessionId, { type: 'progress', message: '🕷️ CRAWLER: Hledám podstránky na webu...' });
          const links = await extractInternalLinks(url);
          const targetUrls = [url, ...links].slice(0, 4); // home + max 3 links

          let totalBugs = [];
          let combinedScripts = '';
          let lastPerformance = null;
          let lastVideoUrl = null;
          // Crawler jako jediná větev ignoroval `measured` a `runErrors`
          // a nastavoval `completed` natvrdo. Běh, kde selhalo měření
          // VŠECH stránek, tak skončil se `status: 'completed'` a
          // prázdným seznamem nálezů — tedy v neměnném záznamu i v PDF
          // jako „prozkoumáno, nic nenalezeno".
          let measuredCount = 0;
          const totalRunErrors = [];
          const totalWarnings = [];
          const totalModelObservations = [];
          const totalRunNotes = [];
          // Jak skončila každá stránka. Crawler běží s nízkým `maxSteps`,
          // takže se na limitu zastaví často — a dokud se to nikam
          // nepsalo, report dával zelený odznak a spis „Bez nálezu" bez
          // výhrady o tom, že se z každé stránky prošla jen část.
          const ukonceniStranek = [];
          let nerozhodnutychKroku = 0;
          let nezmerenoBlokaci = 0;
          // Cookie lišta se odklikává na KAŽDÉ stránce. Crawler to
          // dosud neukládal vůbec, takže dokument o crawler běhu
          // zamlčel, že nástroj na stránkách klikal na tlačítka —
          // u agentního běhu je to přiznané, u crawleru nebylo.
          const cookiePrubeh = [];

          for (const targetUrl of targetUrls) {
            broadcastToSession(sessionId, { type: 'progress', message: `🕷️ CRAWLER: Otevírám ${targetUrl}` });
            const result = await runAutonomousTest(targetUrl, 'Prozkoumat funkčnost', { ...llmConfig, maxSteps: 5 }, (stepInfo) => {
              if (stepInfo.step === 0) return;
              stepInfo.action = `[${new URL(targetUrl).pathname}] ${stepInfo.action || ''}`;
              sessionData.steps.push(stepInfo);
              db.saveSession(sessionId, sessionData)
                .catch((e) => console.error('Uložení kroku selhalo:', e.message));
              broadcastToSession(sessionId, { type: 'step', step: stepInfo });
            }, sessionId);

            totalBugs.push(...result.bugs);
            // Stačí jedna změřená stránka, aby běh nesl výsledek; chyby
            // měření se sbírají ze všech a do nálezů se nemíchají.
            if (result.measured !== false) measuredCount++;
            totalRunErrors.push(...(result.runErrors || []));
            totalWarnings.push(...(result.warnings || []));
            totalModelObservations.push(...(result.modelObservations || []));
            totalRunNotes.push(...(result.runNotes || []));
            ukonceniStranek.push(result.ukonceni || null);
            nerozhodnutychKroku += result.nerozhodnutychKroku || 0;
            nezmerenoBlokaci += result.nezmerenoBlokaci || 0;
            cookiePrubeh.push({
              url: targetUrl,
              preConsent: result.preConsent || null,
              cookieBanner: result.cookieBanner || null,
            });
            lastPerformance = result.performanceMetrics || lastPerformance;
            lastVideoUrl = result.videoUrl || lastVideoUrl;
            if (result.generatedScript) {
              combinedScripts += `\n// --- Test pro ${targetUrl} ---\n` + result.generatedScript;
            }
          }

          const vseZmereno = measuredCount === targetUrls.length;
          // `status` nastavuje `zaznamBehu` z `measured` — mrtvé přiřazení
          // tady zmizelo, aby nevznikly dvě pravdy o tomtéž poli.
          // Týmž převodem jako ostatní cesty, jen z agregovaných hodnot —
          // tak je sada uložených polí u všech tří zaručeně stejná.
          // Nejslabší ukončení rozhoduje za celý běh: stačí jedna stránka
          // useknutá limitem a tvrzení „prošli jsme, co bylo" neplatí.
          const souhrnneU = souhrnneUkonceni(ukonceniStranek, totalRunErrors.length > 0);
          Object.assign(sessionData, zaznamBehu({
            measured: measuredCount > 0,
            bugs: [...new Set(totalBugs)],
            warnings: totalWarnings,
            runErrors: totalRunErrors,
            modelObservations: [...new Set(totalModelObservations)],
            runNotes: [...new Set(totalRunNotes)],
            ukonceni: souhrnneU,
            ukonceniPopis: popisUkonceni(souhrnneU),
            nerozhodnutychKroku,
            nezmerenoBlokaci,
            performanceMetrics: lastPerformance,
            generatedScript: combinedScripts,
            videoUrl: lastVideoUrl,
          }));
          sessionData.cookiePrubeh = cookiePrubeh;
          // Souhrn musí uvádět, KOLIK stránek se opravdu změřilo.
          // „Crawler prozkoumal 4 stránek. Nalezeno 0 chyb." u běhu, kde
          // se tři ze čtyř nezměřily, je nepravdivé tvrzení — a jde do
          // neměnného záznamu i do PDF.
          sessionData.summary = measuredCount === 0
            ? `Crawler nezměřil ani jednu z ${targetUrls.length} stránek. Běh nemá výsledek.`
            : (vseZmereno
              ? `Crawler prozkoumal ${targetUrls.length} stránek. Nalezeno ${sessionData.bugs.length} chyb.`
              : `Crawler změřil ${measuredCount} z ${targetUrls.length} stránek. `
                + `Nalezeno ${sessionData.bugs.length} chyb; zbytek se změřit nepodařilo, `
                + 'takže o něm běh nevypovídá.');
          sessionData.generatedScript = combinedScripts;
          sessionData.performanceMetrics = lastPerformance;
          sessionData.videoUrl = lastVideoUrl;
          recordInLedger(sessionData);
          await db.saveSession(sessionId, sessionData);

          broadcastToSession(sessionId, measuredCount > 0 ? {
            type: 'completed',
            bugs: sessionData.bugs,
            summary: sessionData.summary,
            // Úspěch jen tehdy, když se změřilo všechno A nic se nenašlo.
            success: vseZmereno && sessionData.bugs.length === 0,
            generatedScript: combinedScripts,
            performanceMetrics: lastPerformance,
            videoUrl: lastVideoUrl
          } : {
            // Nezměřený běh nesmí do UI dorazit jako „úspěšně dokončen".
            type: 'failed',
            error: sessionData.summary,
          });

        } else {
          const result = await runAutonomousTest(url, sessionData.goal, llmConfig, (stepInfo) => {
            if (stepInfo.step === 0) {
              broadcastToSession(sessionId, { type: 'progress', message: stepInfo.detail });
              return;
            }
            sessionData.steps.push(stepInfo);
            db.saveSession(sessionId, sessionData)
              .catch((e) => console.error('Uložení kroku selhalo:', e.message));
            broadcastToSession(sessionId, { type: 'step', step: stepInfo });
          }, sessionId);

          // Běh, jehož měření se nedokončilo, NENÍ `completed`.
          //
          // `completed` znamená ve spisu „výsledek platí". Kdyby sem spadl
          // timeout nebo pád prohlížeče, zapsal by se do neměnného záznamu
          // jako platné zjištění o zákazníkově webu.
          // Jediný převod výsledku na pole session — sdílený s crawlerem
          // i plánovačem monitorů. Dřív byl trojmo a každá kopie se
          // rozešla: crawler neposílal `warnings`, crawler ani monitor
          // neukládaly `ukonceni`. Pokaždé to znamenalo, že běh vypadal
          // v reportu líp, než jaký byl.
          Object.assign(sessionData, zaznamBehu(result));
          // Okolnosti běhu, ne verdikty: co bylo uložené před souhlasem
          // a co se zmáčklo na cookie liště. Do `bugs` to nepatří.
          // (Jen jednostránkový běh; crawler je sbírá do `cookiePrubeh`.)
          sessionData.preConsent = result.preConsent || null;
          sessionData.cookieBanner = result.cookieBanner || null;
          recordInLedger(sessionData);
          await db.saveSession(sessionId, sessionData);

          broadcastToSession(sessionId, {
            type: 'completed',
            bugs: result.bugs,
            warnings: result.warnings || [],
            summary: result.summary,
            success: result.success,
            performanceMetrics: result.performanceMetrics,
            generatedScript: result.generatedScript,
            videoUrl: result.videoUrl
          });

          // Odeslat do Slacku, pokud test najde chyby (zapojení AI do Slacku)
          if (!result.success && result.bugs && result.bugs.length > 0) {
            const channel = process.env.SLACK_CHANNEL || '#general';
            const blocks = [
              { type: 'section', text: { type: 'mrkdwn', text: `*Zpráva agenta:*\n${result.summary}` } },
              {
                type: 'actions',
                elements: [
                  { type: 'button', text: { type: 'plain_text', text: 'Spustit znovu', emoji: true }, style: 'primary', value: url, action_id: 'run_audit_again' },
                  { type: 'button', text: { type: 'plain_text', text: 'Ignorovat upozornění', emoji: true }, style: 'danger', value: 'ignore', action_id: 'ignore_alert' }
                ]
              }
            ];
            await sendSlackNotification(channel, 'NexusSync Web Assurance: Nalezena funkční chyba na webu', `URL: *${url}*\nTestováno: _${sessionData.goal}_\nBugs: ${result.bugs.length}`, true, blocks, 'ai');
          }
        }
      } catch (err) {
        sessionData.status = 'failed';
        sessionData.summary = `Selhání testu: ${err.message}`;
        // Do `bugs` NE — chyba na naší straně není nález na cizím webu.
        sessionData.runErrors = [
          ...(sessionData.runErrors || []),
          `Chyba serveru při měření: ${err.message}`,
        ];
        await db.saveSession(sessionId, sessionData);

        broadcastToSession(sessionId, {
          type: 'failed',
          error: err.message,
          summary: `Test selhal: ${err.message}`
        });
      }
    } catch (criticalErr) {
      console.error('Fatální chyba v asynchronním procesu na pozadí:', criticalErr);
      broadcastToSession(sessionId, {
        type: 'failed',
        error: criticalErr.message,
        summary: `Interní chyba serveru: ${criticalErr.message}`
      });
    } finally {
      // Ve `finally`, aby se tep zastavil i po pádu. Jinak by běh tepal
      // dál a tvářil se živý, přestože už nikdo neměří.
      prestanTepat(sessionId);
      browserSlots.release();
    }
  })();
});

// 1.5 Trigger Autonomous Test (CI/CD integration - Synchronous)
// Strojová autentizace pro CI/CD trigger — vyžaduje sdílený bearer secret.
// Fail-closed: pokud TRIGGER_TEST_SECRET není nastaven, endpoint je zakázán.
function requireTriggerSecret(req, res, next) {
  const secret = process.env.TRIGGER_TEST_SECRET;
  if (!secret) {
    return res.status(503).json({ error: 'Endpoint je zakázán: chybí TRIGGER_TEST_SECRET v konfiguraci serveru.' });
  }
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  // Přímé !== prosakuje délku i pozici prvního rozdílu (timing).
  // Správný vzor je v repu už použit ve slack-verify.js.
  if (!token || !safeEqual(token, secret)) {
    return res.status(401).json({ error: 'Neplatný nebo chybějící trigger token.' });
  }
  next();
}

app.post('/api/trigger-test', triggerLimiter, requireTriggerSecret, browserSlotGuard, async (req, res) => {
  const { url, goal, mode, headless, maxSteps, testLogin, testPassword } = req.body;
  if (!url) return res.status(400).json({ error: 'Chybí URL pro test.' });

  // SSRF ochrana: povol jen veřejné http(s) cíle (blokuj interní/metadata IP).
  let safeUrl;
  try {
    safeUrl = await assertPublicHttpUrl(url);
  } catch (err) {
    return res.status(400).json({ error: `Nepovolená cílová URL: ${err.message}` });
  }

  // Host se bere z konfigurace serveru, ne natvrdo. Dřív tu byl zadrátovaný
  // localhost:11434 bez ohledu na LLM_HOST i na allowlist.
  const ciMode = mode || 'smoke_test';
  const ciLlmError = llmUnavailableFor(ciMode);
  if (ciLlmError) {
    return res.status(503).json({ success: false, error: ciLlmError, llmConfigured: false });
  }

  const llmConfig = {
    ...sanitizeLlmConfig({}),
    // TENTO ENDPOINT BYL JEDINÝ BEZ STROPU.
    //
    // `MAX_AGENT_STEPS` se uplatňuje na čtyřech dalších místech
    // (spuštění testu, plánovač monitorů, založení i úprava monitoru).
    // Tady chybělo obojí — `parseInt(maxSteps) || 10` bez horní meze
    // a `headless` přebírané z těla requestu. Jeden požadavek
    // s `maxSteps: 100000` tedy držel slot i Chromium prakticky
    // libovolně dlouho, a `headless: false` by na serveru bez GUI
    // buď selhal, nebo otevřel okno, které nikdo nezavře.
    //
    // Endpoint je chráněný sdíleným tajemstvím, ne přihlášením — je
    // určený pro CI. O důvod víc mu nevěřit víc než ostatním.
    headless: vynutHeadless(headless),
    maxSteps: omezKroky(maxSteps),
    mode: ciMode,
    testLogin: testLogin || '',
    testPassword: testPassword || ''
  };

  try {
    // Vlastní nepredikovatelné ID i pro CI běh — artefakty pod společným
    // jménem by si mohl přisvojit kdokoli, kdo to jméno uhodne.
    const sessionId = `session_ci_${randomUUID()}`;
    const result = await runAutonomousTest(
      safeUrl,
      goal || 'Automatický CI/CD test',
      llmConfig,
      () => {},
      sessionId
    );
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- AURAAURAGUARD SYNTHETIC MONITORS & TELEMETRY ---

// Dřív tu bylo broadcastToAll(), které posílalo monitory a telemetrii VŠECH
// uživatelů každému připojenému klientovi. Teď se doručuje jen vlastníkovi.
function broadcastToUser(userId, data) {
  if (!userId) return;
  const payload = JSON.stringify(data);
  wsClients.forEach((clientsSet) => {
    clientsSet.forEach((ws) => {
      if (ws.readyState === 1 && ws.userId === userId) {
        ws.send(payload);
      }
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Plánovač monitorů.
//
/**
 * Jeden běh monitoru od začátku do konce.
 *
 * Vytažené ze `schedulerTick` schválně: dokud to bylo plovoucí
 * `(async () => {})()` uvnitř smyčky, nešlo to testovat — a byl v tom P0.
 *
 * TŘI ZÁSADY, KTERÉ TU MUSÍ PLATIT
 *   1. Výsledek měření se ukládá PRVNÍ. Smazaný monitor nesmí zahodit
 *      zjištění, které už vzniklo.
 *   2. Žádný zápis do databáze nesmí přerušit ty ostatní. Když padne
 *      první, běh by jinak zůstal v databázi jako „running" navždycky.
 *   3. Z téhle funkce nesmí nic vyletět. Volající má ještě `.catch()`,
 *      ale spoléhat na jedinou síť už se jednou nevyplatilo.
 *
 * `deps` je vstřikovatelné pro testy; výchozí hodnoty jsou skutečné.
 */
async function provedBehMonitoru({ monitor, sessionId, sessionData, llmConfig }, deps = {}) {
  const {
    spustTest = runAutonomousTest,
    saveSession = db.saveSession,
    updateMonitorIfExists = db.updateMonitorIfExists,
    oznam = oznamMonitory,
    zapisDoZaznamu = recordInLedger,
    tepStop = prestanTepat,
    uvolniZamek = db.uvolniZamekMonitoru,
    uvolniSlot = () => browserSlots.release(),
    broadcastKrok = broadcastToSession,
    pauza = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); }),
  } = deps;

  const zapis = async (co, akce) => {
    try {
      return await akce();
    } catch (err) {
      console.error(`${co} selhalo:`, err.message);
      return null;
    }
  };

  // Dva pokusy s krátkou pauzou. Víc ne: běh drží slot prohlížeče a další
  // monitory čekají.
  const zapisSOpakovanim = async (co, akce) => {
    for (let pokus = 1; pokus <= 2; pokus++) {
      try {
        return await akce();
      } catch (err) {
        console.error(`${co} selhalo (pokus ${pokus}/2):`, err.message);
        if (pokus === 1) await pauza(500);
      }
    }
    return null;
  };

  try {
    const result = await spustTest(
      monitor.url,
      monitor.goal,
      llmConfig,
      (progress) => {
        if (progress.step === 0) return;
        sessionData.steps.push(progress);
        // Bez .catch() končilo selhání zápisu jako unhandled rejection.
        saveSession(sessionId, sessionData)
          .catch((e) => console.error('Uložení kroku monitoru selhalo:', e.message));
        broadcastKrok(sessionId, { type: 'step', step: progress });
      },
      sessionId
    );

    // Týž převod jako /api/run-test a crawler — viz `run-result.js`.
    Object.assign(sessionData, zaznamBehu(result));
    sessionData.preConsent = result.preConsent || null;
    sessionData.cookieBanner = result.cookieBanner || null;
    zapisDoZaznamu(sessionData);
    // Opakovaný pokus, protože tenhle jeden zápis nese celý výsledek.
    //
    // Když selže, zůstane session v databázi jako `running`, zatímco
    // v neměnném záznamu už je položka o dokončeném běhu — a rozchod mezi
    // nimi je přesně to, co spis tiskne jako „Otisk souhlasí: Ne".
    // Přechodná chyba Firestore je nejčastější příčina, a ta druhý pokus
    // většinou přežije.
    await zapisSOpakovanim(
      `Uložení výsledku session ${sessionId}`,
      () => saveSession(sessionId, sessionData)
    );

    // `updateMonitorIfExists`, ne `updateMonitor`: uživatel mohl monitor
    // za běhu smazat a `docRef.update()` na smazaném dokumentu vyhodí.
    const zapsano = await zapis(
      `Zápis stavu monitoru ${monitor.id}`,
      () => updateMonitorIfExists(monitor.id, stavMonitoru(result))
    );
    if (zapsano === null) {
      console.warn(`[NexusSync Web Assurance] Monitor ${monitor.id} nebyl aktualizován (smazán nebo chyba zápisu); výsledek běhu je uložený u session ${sessionId}.`);
    }
  } catch (err) {
    console.error(`[NexusSync Web Assurance] Monitor ${monitor.name} selhal:`, err.message);
    sessionData.status = 'failed';
    // Do `bugs` NE — chyba plánovače není nález na sledovaném webu.
    sessionData.runErrors = [
      ...(sessionData.runErrors || []),
      `Chyba plánovače při měření: ${err.message}`,
    ];
    await zapis(`Dopsání session ${sessionId} po chybě`, () => saveSession(sessionId, sessionData));
    await zapis(
      `Zápis chybového stavu monitoru ${monitor.id}`,
      () => updateMonitorIfExists(monitor.id, { lastRunStatus: 'error' })
    );
  } finally {
    // Každý řádek `finally` má vlastní ochranu.
    //
    // Výjimka z `finally` přebije všechno a vyletí z funkce — a hlavně
    // PŘESKOČÍ zbytek bloku, takže by se neuvolnil slot prohlížeče.
    // Několik takových běhů monitoring zastaví úplně, a přitom nic
    // nehlásí. (Tohle našel až test téhle funkce: `oznamMonitory` v ostrém
    // provozu nevyhazuje, ale invariant nesmí stát na tom, že se volaný
    // kód chová slušně.)
    try {
      await oznam(monitor.userId);
    } catch (e) {
      console.error(`Rozeslání monitorů pro ${monitor.userId} selhalo:`, e.message);
    }
    try {
      tepStop(sessionId);
    } catch (e) {
      console.error(`Zastavení tepu ${sessionId} selhalo:`, e.message);
    }
    // Zámek běhu se uvolňuje tady, ne až vypršením platnosti: běh, který
    // trval deset sekund, nemá držet monitor půl hodiny. Vlastní try/catch
    // jako všechno ostatní ve `finally` — výjimka odtud by přeskočila
    // uvolnění slotu prohlížeče pod tím.
    //
    // Když tenhle zápis selže, zámek dožije sám. To je horší než uvolnit
    // ho hned, ale pořád konečné — proto stačí zalogovat a jít dál.
    try {
      await uvolniZamek(monitor.id);
    } catch (e) {
      console.error(`Uvolnění zámku monitoru ${monitor.id} selhalo:`, e.message);
    }
    // Uvolnění slotu jako POSLEDNÍ a vždy: bez něj se monitoring po
    // několika bězích zasekne na vyčerpaném limitu prohlížečů.
    try {
      uvolniSlot();
    } catch (e) {
      console.error('Uvolnění slotu prohlížeče selhalo:', e.message);
    }
  }
}

/**
 * Rozeslat uživateli aktuální seznam monitorů.
 *
 * Vlastní funkce, protože se to dělá na pěti místech a POKAŽDÉ to bylo
 * `await db.getMonitors(...)` bez ošetření. V obslužné cestě chyby uvnitř
 * plovoucího async volání znamenala výjimka odtud unhandledRejection,
 * tedy `shutdownWithError()` — server padl kvůli tomu, že se nepovedlo
 * poslat aktualizaci seznamu do UI.
 *
 * Neúspěch se hlásí do logu a jde se dál: neposlaná aktualizace seznamu
 * je kosmetická vada, spadlý server ne.
 */
async function oznamMonitory(userId) {
  try {
    const monitors = await db.getMonitors(userId);
    broadcastToUser(userId, { type: 'monitors_updated', monitors });
  } catch (err) {
    console.error(`Seznam monitorů pro ${userId} se nepodařilo rozeslat:`, err.message);
  }
}

// Dřív to byl setInterval s async callbackem: když jeden tik trval déle než
// 60 s (getAllActiveMonitors + N síťových updateMonitor), spustil se další
// paralelně. Teď se další tik plánuje až po dokončení předchozího.
//
// Pozn.: plánovač běží v každé instanci procesu. Souběh řeší rezervace
// slotu porovnej-a-zapiš ve Firestore transakci (`db.rezervujSlotMonitoru`)
// plus časově omezený zámek `bezimDo`, který drží po dobu běhu.
//
// Tenhle komentář tvrdil pravý opak ještě dlouho po tom, co transakce
// vznikla — odkazoval i na TODO, které už neexistovalo. Čtenář o sedmdesát
// řádků níž tak dostával jinou informaci než kód.
// ─────────────────────────────────────────────────────────────────────────────
const SCHEDULER_TICK_MS = 60000;
let schedulerTimer = null;

async function schedulerTick() {
  try {
    const activeMonitors = await db.getAllActiveMonitors();
    const now = Date.now();

    for (const monitor of activeMonitors) {
      const lastRun = monitor.lastRunTime || 0;

      // JEDINÉ rozhodovací místo, a schválně mimo tenhle soubor.
      //
      // Dřív tu byla tabulka intervalů a `if` uvnitř cyklu. Do takového
      // místa se zvenčí nedostane ani jest (spojovací vrstva), ani smoke
      // test (import `server.js` rozběhne server) — a přesně tam vznikla
      // vada naměřená v produkci: chybějící jazykový model se neposuzoval
      // vůbec, takže monitor každou minutu spadl a zapsal prázdný záznam
      // do spisu pro úřad.
      //
      // `posudSpusteniMonitoru` je čistá funkce, takže ji ověřuje jest
      // s mutacemi i smoke test nad nasazeným artefaktem.
      const rozhodnuti = posudSpusteniMonitoru({
        monitor,
        ted: now,
        chybiModel: llmUnavailableFor('ai'),
      });

      if (rozhodnuti.akce === 'vypnout') {
        // Vypnout, ne přeskočit: mlčící monitor bez vysvětlení je tichý
        // režim, kterému se vyhýbáme. `lastError` je vidět v UI.
        console.warn(`[NexusSync Web Assurance] Monitor ${monitor.id} deaktivován — ${rozhodnuti.duvod}`);
        await db.updateMonitorIfExists(monitor.id, {
          active: false,
          lastError: rozhodnuti.duvod,
        }).catch((e) => console.error(`Deaktivace monitoru ${monitor.id} selhala:`, e.message));
        continue;
      }

      if (rozhodnuti.akce === 'spustit') {
        // Cíl se ověřuje ZNOVU, těsně před spuštěním.
        //
        // `POST /api/monitors` sice `urlGuard` má, ale to je jen jedna ze
        // dvou cest, jak se do kolekce dostane záznam. Plánovač bere URL
        // z databáze a otevře ji vlastním prohlížečem — pokud se tam adresa
        // dostala jinudy, nebo se mezitím změnila, byla by tohle přímá cesta
        // na vnitřní síť (169.254.169.254, 127.0.0.1, 10.x).
        //
        // Monitor s nepřijatelným cílem se vypne. Nechat ho aktivní znamená
        // opakovat totéž každou minutu.
        try {
          await assertPublicHttpUrl(monitor.url);
        } catch (err) {
          console.warn(
            `[NexusSync Web Assurance] Monitor ${monitor.id} deaktivován — nepřijatelný cíl: ${err.message}`
          );
          // `IfExists`: snímek z `getAllActiveMonitors` může obsahovat
          // monitor, který uživatel právě smazal. Výjimka odtud padala do
          // vnějšího `catch` plánovače, takže se PŘESKOČILY všechny
          // ostatní monitory v tomtéž tiku.
          await db.updateMonitorIfExists(monitor.id, {
            active: false,
            lastError: `Cíl odmítnut při kontrole: ${err.message}`,
          }).catch((e) => console.error(`Deaktivace monitoru ${monitor.id} selhala:`, e.message));
          continue;
        }

        // Rezervace slotu POROVNEJ-A-ZAPIŠ, ne prostý zápis.
        //
        // Dřív tu stálo `updateMonitorIfExists(id, { lastRunTime: now })`:
        // zapsalo se vždycky, bez ohledu na to, co v dokumentu mezitím je.
        // Mezi `getAllActiveMonitors()` nahoře a tímhle řádkem ale uběhne
        // celý cyklus přes předchozí monitory včetně `assertPublicHttpUrl`,
        // což je síťový dotaz. V tom okně stačí druhá instance aplikace
        // (nebo restart, kdy se překryjí dva plánovače) a monitor se spustí
        // dvakrát: dva prohlížeče, dvě session, dva zápisy do řetězu auditů.
        // Pro dokument pro úřad je zdvojený záznam vada.
        //
        // `rezervujSlotMonitoru` dokument přečte uvnitř transakce a zapíše
        // jen tehdy, když `lastRunTime` pořád odpovídá snímku. Každý jiný
        // výsledek znamená „nespouštět" — ale loguje se jinak, protože
        // zdvojený tik a smazaný monitor jsou různé věci a v logu se musí
        // rozeznat.
        //
        // Selhání transakce NESMÍ položit tik: ostatní monitory za tímhle
        // v cyklu o svůj běh nepřijdou kvůli jednomu nedostupnému zápisu.
        // sessionId vzniká PŘED rezervací, protože se do ní zapisuje:
        // podle něj se pozná, že běh nikdy neskončil. Musí být
        // nepredikovatelné — je součástí názvu screenshotů.
        const sessionId = `session_monitor_${randomUUID()}`;

        let rezervace;
        try {
          rezervace = await db.rezervujSlotMonitoru(monitor.id, {
            ocekavanyLastRun: monitor.lastRunTime || 0,
            novyCas: now,
            // Zámek platí stejně dlouho, jako pojistka nechá běh držet slot
            // prohlížeče. Kratší zámek by pustil druhý běh k ještě živému
            // prvnímu; delší by po pádu procesu umlčel monitor na dobu,
            // kterou nic jiného v systému nevymáhá.
            zamekDo: now + BROWSER_SLOT_MAX_HOLD_MS,
            zamekSession: sessionId,
          });
        } catch (err) {
          console.error(`[NexusSync Web Assurance] Rezervace slotu monitoru ${monitor.id} selhala:`, err.message);
          continue;
        }

        if (rezervace.stav !== STAV_SLOTU.REZERVOVANO) {
          console.warn(
            `[NexusSync Web Assurance] Monitor ${monitor.id} se nespustí (${rezervace.stav}): ${rezervace.duvod}`
          );
          continue;
        }

        // Mezera v měření: předchozí rezervace po sobě nechala identifikátor
        // běhu, který nikdy neskončil — proces zemřel dřív, než stihl cokoli
        // změřit nebo o sobě něco zapsat.
        //
        // Zapisuje se to TEĎ, protože dřív to nešlo: mrtvý proces o sobě nic
        // neřekne a dokument si předchozí stav nepamatuje. Do spisu to patří,
        // aby mezi dvěma měřeními nebylo jen ticho, ze kterého čtenář nepozná,
        // jestli se neměřilo, nebo se měřilo a výsledek se ztratil.
        //
        // Selhání tohohle zápisu NESMÍ zabránit vlastnímu běhu — nezměřit
        // teď kvůli tomu, že se nepovedlo popsat, proč se nezměřilo minule,
        // by mezeru jen prodloužilo.
        if (rezervace.mezera) {
          try {
            await zapisMezeruVMereni(monitor, rezervace.mezera);
          } catch (err) {
            console.error(
              `[NexusSync Web Assurance] Zápis mezery v měření monitoru ${monitor.id} selhal:`, err.message
            );
          }
        }

        // Strop na souběžné běhy: bez něj znamená 50 aktivních monitorů
        // 50 současně spuštěných Chromium procesů.
        //
        // Slot se bere až těsně před spuštěním testu. Dřív se bral tady nahoře,
        // ale mezi tím byl `await db.saveSession(...)` mimo try/finally —
        // selhání zápisu (kvóta, síť) slot NIKDY neuvolnilo a po několika
        // takových chybách se plánovač i audity zablokovaly natrvalo.
        console.log(`[NexusSync Web Assurance] Spouštím monitor: ${monitor.name} (${monitor.url}) -> ${sessionId}`);

        const sessionData = {
          id: sessionId,
          userId: monitor.userId,
          artifactToken: randomUUID(),
          url: monitor.url,
          goal: monitor.goal,
          status: 'running',
          steps: [],
          bugs: [],
          summary: 'Syntetický monitoring na pozadí...',
          timestamp: new Date().toISOString(),
          isSynthetic: true,
          monitorId: monitor.id
        };
        try {
          await db.saveSession(sessionId, sessionData);
        } catch (err) {
          console.error(`[NexusSync Web Assurance] Nepodařilo se založit session monitoru ${monitor.name}:`, err.message);
          continue;
        }


        if (!browserSlots.tryAcquire()) {
          console.warn(`[NexusSync Web Assurance] Monitor ${monitor.name} odložen: vyčerpán limit souběžných prohlížečů.`);
          // Session je v databázi už jako `running` a další tik založí
          // NOVOU — tuhle proto musíme dopsat hned, jinak by tvrdila
          // „běží" navždycky a nikdo by ji neuklidil.
          await db.saveSession(sessionId, zaznamPrerusenehoBehu(sessionData, 'odlozeno'))
            .catch((err) => console.warn(`Odloženou session ${sessionId} se nepodařilo dopsat:`, err.message));
          // Rezervaci vrátíme, aby se monitor zkusil znovu v dalším tiku
          // a nečekal celý svůj interval.
          //
          // Stejným porovnej-a-zapiš, jen obráceně: očekáváme `now` (naši
          // rezervaci) a zapisujeme zpátky `lastRun`. Slepý zápis by tu
          // sice nejspíš prošel — nikdo jiný nemohl mezitím rezervovat,
          // protože CAS drží nás — ale to je argument, ne záruka. Guard
          // je levnější než spoléhat na úvahu, která přestane platit při
          // první změně okolo.
          //
          // Vypnutý monitor se tím zároveň nevzkřísí: `posudRezervaci`
          // vrátí `neaktivni` a nezapíše se nic.
          //
          // Výsledek se MUSÍ přečíst. Předchozí verze měla
          // `.catch(() => {})` a návratovou hodnotu zahazovala — když se
          // vrácení nepovedlo, zůstal `lastRunTime` na `now`, monitor byl
          // tiše mimo provoz celý interval a jediná stopa (odložená
          // session) tvrdila pouze „nebyl volný prohlížeč". Neúspěch
          // zápisu, který mění chování měření, se nesmí ztratit.
          //
          // Zámek se vrací na nulu: běh se nekonal, není co držet.
          try {
            const vraceni = await db.rezervujSlotMonitoru(monitor.id, {
              ocekavanyLastRun: now,
              novyCas: lastRun,
              zamekDo: 0,
              // Identifikátor se musí smazat SPOLU se zámkem. Kdyby zůstal,
              // příští rezervace by ohlásila mezeru v měření u běhu, který
              // se jen odložil kvůli vyčerpaným slotům — a do spisu pro
              // úřad by se zapsalo, že se neměřilo kvůli pádu procesu.
              zamekSession: null,
            });
            if (vraceni.stav !== STAV_SLOTU.REZERVOVANO) {
              console.warn(
                `[NexusSync Web Assurance] Rezervaci monitoru ${monitor.id} se nepodařilo vrátit ` +
                `(${vraceni.stav}): ${vraceni.duvod}. Monitor počká celý interval.`
              );
            }
          } catch (err) {
            console.error(
              `[NexusSync Web Assurance] Vrácení rezervace monitoru ${monitor.id} selhalo: ${err.message}. ` +
              'Monitor počká celý interval.'
            );
          }
          continue;
        }

        // Tep až PO získání slotu. Před ním by odložený monitor tepal
        // navěky a hlídač by ho nikdy neuklidil, protože by ho vlastní
        // tep držel „živý".
        zacniTepat(sessionId);

        const llmConfig = {
          // Host prochází allowlistem i tady — do DB se mohl dostat dřív,
          // než PATCH /api/monitors začal validovat.
          ...sanitizeLlmConfig({ provider: monitor.provider, model: monitor.model, host: monitor.host }),
          headless: true,
          maxSteps: omezKroky(monitor.maxSteps),
          mode: 'ai',
          trackExceptions: monitor.trackExceptions !== false,
          trackPromiseRejections: monitor.trackPromiseRejections !== false,
          trackLongTasks: monitor.trackLongTasks !== false,
          trackNetworkErrors: monitor.trackNetworkErrors !== false,
          slowApiThresholdMs: monitor.slowApiThresholdMs || 1500
        };

        // Tělo běhu je ve `provedBehMonitoru`, aby šlo testovat.
        //
        // Přesně tady byl P0: plovoucí `(async () => {})()` bez `.catch()`,
        // a v něm `db.updateMonitor()` na monitoru, který uživatel mohl
        // mezitím smazat. Výjimka doletěla do `unhandledRejection`, ten
        // volá `shutdownWithError()` a `process.exit(1)` — jeden uživatel
        // zabil rozdělané běhy všech ostatních. Netestovaná spojovací
        // vrstva, jako pokaždé.
        provedBehMonitoru({ monitor, sessionId, sessionData, llmConfig })
          .catch((err) => {
            // Poslední záchytná síť. Plánovač na pozadí nesmí mít právo
            // ukončit server, ať se stane cokoli.
            console.error(`[NexusSync Web Assurance] Neočekávaná chyba v běhu monitoru ${monitor.id}:`, err);
          });
      }
    }
  } catch (err) {
    console.error('Chyba plánovače na pozadí:', err.message);
  }
}

function scheduleNextTick() {
  schedulerTimer = setTimeout(async () => {
    await schedulerTick();
    scheduleNextTick();
  }, SCHEDULER_TICK_MS);
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
}

// ─────────────────────────────────────────────────────────────────────────────
// Ukotvení otisku řetězu (D6).
//
// Řetězení odhalí zásah doprostřed historie, ale ne useknutí konce — zbylý
// řetěz je po odstranění posledních položek dokonale konzistentní. Vyloučit
// to jde jedině tak, že otisk hlavy pravidelně opustí systém a provozovatel
// si kopii uschová.
//
// Kotva uložená vedle záznamu důkazem NENÍ: kdo smí zapisovat do řetězu,
// smí zapisovat i do ní. Slouží jen k porovnání. Proto se odesílá ven a při
// neúspěchu odeslání se to hlásí nahlas.
// ─────────────────────────────────────────────────────────────────────────────
const ANCHOR_INTERVAL_MS = Number(process.env.ANCHOR_INTERVAL_MS) || DEFAULT_ANCHOR_INTERVAL_MS;
let anchorTimer = null;

async function anchorTick() {
  try {
    // Kotva se ZAPÍŠE, pak teprve odesílá. Obráceně by se při pádu mezi
    // odesláním a zápisem ztratila lokální kopie, proti které se porovnává.
    const { anchor, message } = createAnchor({ note: 'automatické ukotvení' });

    // Do logu vždy. I když odeslání selže, zůstane otisk aspoň v logu
    // kontejneru, který se archivuje jinam než záznam sám.
    console.log(`[NexusSync Web Assurance] Ukotvení otisku: ${anchor.headHash} (${anchor.anchoredAt})`);

    const channel = process.env.ANCHOR_SLACK_CHANNEL || process.env.SLACK_CHANNEL;
    if (!channel) {
      console.warn(
        '[NexusSync Web Assurance] Kotva nikam neodešla (ANCHOR_SLACK_CHANNEL ani ' +
          'SLACK_CHANNEL nejsou nastavené). Uchovejte otisk z logu ručně ' +
          'a potvrďte to skriptem anchor-ledger.mjs --saved, jinak ukotvení ' +
          'nemá důkazní hodnotu.'
      );
      return;
    }

    const sent = await sendSlackNotification(
      channel,
      'Ukotvení otisku záznamu auditů',
      message,
      false,
      [],
      'compliance'
    );

    // Výsledek odeslání se ZAPISUJE. Bez toho hlásil spis „ukotveno"
    // i u kotvy, která systém nikdy neopustila — tedy u dvou souborů,
    // které ovládá tentýž zapisovatel.
    recordAnchorDelivery(anchor.anchoredAt, {
      channel,
      ok: sent === true,
      at: new Date().toISOString(),
      by: 'slack',
    });

    if (!sent) {
      console.warn(
        '[NexusSync Web Assurance] Kotvu se nepodařilo odeslat. Kopie uvnitř systému ' +
          'sama o sobě nic nedokazuje — zkontrolujte nastavení Slacku.'
      );
    }
  } catch (err) {
    console.error('Ukotvení otisku selhalo:', err.message);
  }
}

/**
 * Naplánuje další ukotvení podle STÁŘÍ poslední kotvy.
 *
 * Dřív se jen nastavil timeout na celý interval. Nasazení, které se
 * restartuje častěji než jednou za den — deploy, `up --build`, restart po
 * OOM — tak neukotvilo NIKDY a stav zůstal trvale „neukotveno". Časovač
 * začínal pokaždé znovu a nikdo se neptal, kdy naposledy kotva vznikla.
 */
function scheduleNextAnchor() {
  let delay = ANCHOR_INTERVAL_MS;
  try {
    const posledni = readAnchors()
      .filter((a) => !a.__malformed)
      .pop();
    if (posledni) {
      const uplynulo = Date.now() - Date.parse(posledni.anchoredAt);
      // Zbytek intervalu; když už uplynul, ukotvit brzy (ne hned, ať se
      // start aplikace nezdrží zápisem).
      delay = Number.isNaN(uplynulo)
        ? ANCHOR_INTERVAL_MS
        : Math.max(30_000, ANCHOR_INTERVAL_MS - uplynulo);
    } else {
      // Ještě nikdy se neukotvovalo — udělat to krátce po startu.
      delay = 30_000;
    }
  } catch (err) {
    console.warn('Nepodařilo se přečíst kotvy, plánuji celý interval:', err.message);
  }

  anchorTimer = setTimeout(async () => {
    await anchorTick();
    scheduleNextAnchor();
  }, delay);
  if (typeof anchorTimer.unref === 'function') anchorTimer.unref();
}

if (process.env.NODE_ENV !== 'test') {
  scheduleNextTick();
  scheduleNextAnchor();
}

// Bez tohohle se `schedulerTimer` jen přiřazoval a nikdy nerušil, takže
// aplikace neuměla korektně skončit (a v Dockeru navíc npm jako PID 1
// SIGTERM ani nepředával — viz Dockerfile).
let ukoncujeSe = false;

async function gracefulShutdown(signal) {
  // Opakovaný signál nesmí spustit vypínání podruhé — `shutdownWithError`
  // takovou pojistku má od začátku, tahle cesta ne.
  if (ukoncujeSe) return;
  ukoncujeSe = true;
  console.log(`Přijat ${signal}, ukončuji…`);

  // Pojistka se nastavuje JAKO PRVNÍ.
  //
  // Dřív stála až za zápisy, takže dokud běžely, neexistovala horní mez —
  // Firestore při výpadku retryuje desítky sekund. Docker mezitím po
  // deseti sekundách pošle SIGKILL a zápisy se ztratí právě v tom
  // scénáři, kvůli kterému tahle funkce vznikla.
  const pojistka = setTimeout(() => process.exit(1), 10_000);
  if (typeof pojistka.unref === 'function') pojistka.unref();

  if (schedulerTimer) clearTimeout(schedulerTimer);
  if (anchorTimer) clearTimeout(anchorTimer);
  if (hlidacTimer) clearInterval(hlidacTimer);

  // Rozdělané běhy dopsat DŘÍV, než proces skončí.
  //
  // Bez tohohle zůstal po každém nasazení záznam, který tvrdil „běží"
  // navždycky — `docker compose up -d --build` posílá SIGTERM a nikdo
  // těm běhům status nepřepsal. Za jedno odpoledne tak vznikly tři.
  //
  // Zapisuje se jen to, co drží TENHLE proces; cizí běhy (jiná instance)
  // se nechávají být — od toho je hlídač podle tepu.
  const nase = [...beziciBehy.keys()];
  for (const sessionId of nase) prestanTepat(sessionId);

  let dopsano = 0;
  const zapisy = nase.map(async (sessionId) => {
    const session = await db.getSession(sessionId).catch(() => null);
    // Mezitím mohl doběhnout — přepsat hotový běh na `failed` by byla
    // ztráta výsledku.
    if (session?.status !== 'running') return;
    // Běh už zapsaný v neměnném záznamu se nepřepisuje, viz
    // `doucistiZaseknuteBehy`. Rozhoduje záznam, ne příznak v databázi.
    if (jeVZaznamu(session, sessionId)) return;
    await db.saveSession(sessionId, zaznamPrerusenehoBehu(session, 'vypnuti'));
    dopsano++;
  });

  // Rozpočet na zápisy. Co se nestihne, doučistí hlídač po startu —
  // lepší než nechat proces viset do SIGKILL.
  await Promise.race([
    Promise.allSettled(zapisy),
    new Promise((r) => { const t = setTimeout(r, 5_000); if (t.unref) t.unref(); }),
  ]);
  // Hlásí se počet SKUTEČNÝCH zápisů, ne počet pokusů. Provozní log se
  // při vyšetřování čte jako důkaz, takže platí totéž pravidlo jako
  // pro dokument: netvrdit víc, než se stalo.
  if (dopsano > 0) console.log(`Dopsáno ${dopsano} přerušených běhů.`);

  wss.clients.forEach((ws) => ws.close(1001, 'Server se ukončuje'));
  server.close(() => process.exit(0));
}

/**
 * Hlídač zaseknutých běhů.
 *
 * Kryje smrti, po kterých vypnutí neproběhne: SIGKILL, OOM, výpadek
 * stroje. Při startu doučistí zombie po předchozím procesu, pak jede
 * periodicky.
 */
let hlidacTimer = null;

function spustHlidac() {
  // Při startu hned — tím se doučistí i to, co zbylo z minula.
  doucistiZaseknuteBehy('bez-tepu').catch((err) => {
    console.warn('Úvodní úklid zaseknutých běhů selhal:', err.message);
  });

  // Interval je poloviční proti prahu, aby se zombie neválel déle, než
  // je nutné, a zároveň se databáze nemlátila zbytečně.
  hlidacTimer = setInterval(() => {
    doucistiZaseknuteBehy('bez-tepu').catch((err) => {
      console.warn('Úklid zaseknutých běhů selhal:', err.message);
    });
  }, Math.round(HEARTBEAT_STALE_MS / 2));
  if (typeof hlidacTimer.unref === 'function') hlidacTimer.unref();
}

if (process.env.NODE_ENV !== 'test') {
  spustHlidac();
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

// REST Endpoints for Projects
app.get('/api/projects', authenticateToken, async (req, res) => {
  try {
    const list = await db.getProjects(req.user.userId);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/projects', authenticateToken, async (req, res) => {
  const { name, allowedOrigins } = req.body;
  if (!name) return res.status(400).json({ error: 'Chybí název projektu.' });

  try {
    const newProject = await db.createProject(req.user.userId, name, allowedOrigins || []);
    res.status(201).json(newProject);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/projects/:id', authenticateToken, async (req, res) => {
  try {
    const project = await db.getProjectByKey(req.params.id);
    if (!project) return res.status(404).json({ error: 'Projekt nenalezen.' });
    if (project.userId !== req.user.userId) return res.status(403).json({ error: 'Přístup odepřen.' });

    await db.deleteProject(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// REST Endpoints for Monitors
app.get('/api/monitors', authenticateToken, async (req, res) => {
  try {
    const list = await db.getMonitors(req.user.userId);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// urlGuard je tu podstatný: uloženou URL volá scheduler opakovaně, takže bez
// kontroly by šlo založit persistentní SSRF na interní adresu.
app.post('/api/monitors', authenticateToken, urlGuard(), async (req, res) => {
  const { name, goal, interval, provider, model, host, maxSteps, trackExceptions, trackPromiseRejections, trackLongTasks, trackNetworkErrors, slowApiThresholdMs } = req.body;
  if (!name) {
    return res.status(400).json({ error: 'Chybí název monitoru.' });
  }

  // Monitor běží vždycky v režimu `ai` (viz `schedulerTick`). Bez modelu
  // by se založil monitor, který se každou minutu pokusí o něco, co
  // nemůže vyjít. Odmítnout ho hned je pro uživatele srozumitelnější než
  // ho nechat založit a pak mu ho vypnout.
  const chybiModel = llmUnavailableFor('ai');
  if (chybiModel) {
    return res.status(400).json({ error: chybiModel });
  }

  try {
    const newMonitor = await db.createMonitor(req.user.userId, {
      name,
      url: req.safeUrl,
      goal: goal || 'Prohledej stránku a najdi jakékoliv chyby',
      interval: interval || '1h',
      ...sanitizeLlmConfig({ provider, model, host }),
      maxSteps: omezKroky(maxSteps),
      trackExceptions: trackExceptions !== false,
      trackPromiseRejections: trackPromiseRejections !== false,
      trackLongTasks: trackLongTasks !== false,
      trackNetworkErrors: trackNetworkErrors !== false,
      slowApiThresholdMs: parseInt(slowApiThresholdMs) || 1500
    });
    res.status(201).json(newMonitor);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/monitors/:id', authenticateToken, async (req, res) => {
  try {
    const monitor = await db.getMonitorById(req.params.id);
    if (!monitor) return res.status(404).json({ error: 'Monitor nenalezen.' });
    if (monitor.userId !== req.user.userId) return res.status(403).json({ error: 'Přístup odepřen.' });

    // Mass assignment: dřív šlo celé req.body rovnou do docRef.update(), takže
    // uživatel mohl přepsat userId (a ukrást cizí monitor) nebo lastRunTime.
    const patch = {};
    for (const key of MONITOR_PATCHABLE_FIELDS) {
      if (Object.hasOwn(req.body, key)) patch[key] = req.body[key];
    }
    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'Žádné povolené pole k úpravě.' });
    }

    // URL smí být jen veřejná — monitor ji periodicky volá ze serveru.
    if (patch.url) {
      try {
        patch.url = await assertPublicHttpUrl(patch.url);
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }
    }
    if (patch.host) patch.host = resolveLlmHost(patch.host);
    if (patch.maxSteps) patch.maxSteps = omezKroky(patch.maxSteps);

    // Mezi `getMonitorById` a zápisem je mezera, ve které monitor může
    // zmizet. `updateMonitor` by z toho udělal 500 s hrubým textem od
    // Firestore; správná odpověď je 404, stejná jako o pár řádků výš.
    const updated = await db.updateMonitorIfExists(req.params.id, patch);
    if (updated === null) return res.status(404).json({ error: 'Monitor nenalezen.' });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/monitors/:id', authenticateToken, async (req, res) => {
  try {
    const monitor = await db.getMonitorById(req.params.id);
    if (!monitor) return res.status(404).json({ error: 'Monitor nenalezen.' });
    if (monitor.userId !== req.user.userId) return res.status(403).json({ error: 'Přístup odepřen.' });

    await db.deleteMonitor(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// REST Endpoints for NexusSync Web Assurance Live Telemetry
app.get('/api/auraguard/events', authenticateToken, async (req, res) => {
  try {
    const list = await db.getAuraGuardEvents(req.user.userId);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint pro manuální spuštění AI bezpečnostní analýzy
app.post('/api/auraguard/analyze-security', authenticateToken, async (req, res) => {
  try {
    // Dřív se sem posílal celý obsah událostí od klienta bez ověření — endpoint
    // tak fungoval jako neomezená LLM proxy a otevíral prompt injection přes
    // events[].data.message, jejíž výstup se uživateli zobrazí jako bezpečnostní
    // doporučení. Teď přijímáme jen ID a data načítáme serverem.
    const { eventIds } = req.body;
    if (!Array.isArray(eventIds) || eventIds.length === 0) {
      return res.status(400).json({ error: 'Chybí seznam ID událostí (eventIds).' });
    }
    if (eventIds.length > MAX_ANALYZED_EVENTS) {
      return res.status(400).json({ error: `Najednou lze analyzovat nejvýše ${MAX_ANALYZED_EVENTS} událostí.` });
    }

    const owned = await db.getAuraGuardEvents(req.user.userId);
    const ownedById = new Map(owned.map((e) => [e.id, e]));
    const events = eventIds.map((id) => ownedById.get(id)).filter(Boolean);

    if (events.length === 0) {
      return res.status(404).json({
        error: 'Žádná z uvedených událostí nebyla nalezena mezi vašimi nedávnými událostmi.'
      });
    }

    // getAuraGuardEvents vrací jen posledních 500 událostí, takže starší ID
    // tiše propadnou. Bez téhle informace vypadá výsledek jako úplný.
    const missing = eventIds.filter((id) => !ownedById.has(id));

    const analysis = await analyzeSecurityVulnerabilities(events, { provider: 'ollama', model: 'llama3' });
    res.json({
      analysis,
      analyzedCount: events.length,
      skippedCount: missing.length,
      ...(missing.length > 0 && {
        note: `${missing.length} událostí nebylo nalezeno mezi posledními 500 — analýza je nezahrnuje.`
      })
    });
  } catch (err) {
    console.error('Error during security analysis:', err);
    res.status(500).json({ error: 'Bezpečnostní analýza selhala.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Audit endpointy — dřív 8 doslova identických handlerů (validace url → zavolat
// funkci → res.json). Kopírování bylo důvod, proč u všech osmi chyběla SSRF
// kontrola. Teď je registrace tabulková: jedno místo = jeden urlGuard.
// Cesty zůstávají stejné kvůli kompatibilitě s frontendem.
// ─────────────────────────────────────────────────────────────────────────────
async function auditCzechCheckout(url) {
  const result = await auditEuWebPage(url, 'cz-checkout-a11y');
  const check = result.checks.find(({ id }) => id === 'cz.checkout-a11y.axe');
  try {
    const accessibility = await auditAccessibility(url);
    if (!accessibility.success || accessibility.navigationError) return result;
    const { violations, incomplete } = accessibility;
    check.state = violations.length ? 'observed' : incomplete.length ? 'manual-review' : 'not-observed';
    check.evidence = [
      `Automatická kontrola na ${result.observedUrl}: ${violations.length} typů nálezů, ${incomplete.length} typů vyžaduje ruční ověření.`,
      ...violations.slice(0, 10).map(({ id, help }) => `${id} — ${help}`),
    ];
  } catch {
    // Stav nezměřeno zachová zbytek výsledku při selhání axe.
  }
  return result;
}

const URL_AUDITS = {
  ...Object.fromEntries(Object.keys(EU_WEB_AUDITS).map((slug) => [slug, slug === 'eu-geo-blocking'
    ? auditGeoBlocking : (url) => auditEuWebPage(url, slug)])),
  'cz-checkout-a11y': auditCzechCheckout,
  'analyze-accessibility': auditAccessibility,
  'analyze-nis2': auditNIS2AndPQC,
  'analyze-green-gdpr': auditGreenAndResidency,
  'analyze-cra': auditCRA_SBOM,
  'chaos-test': runChaosTest,
  'ai-act-audit': auditAIAct,
  'cookie-audit': auditStrictCookies,
  'cra-vuln-audit': auditCRAVulnerabilities,
};

/**
 * Volitelné parametry auditů. Tělo requestu se sem nepředává celé — jen to,
 * co je výslovně vyjmenované, aby nešlo protlačit do agenta cokoli.
 */
const AUDIT_OPTIONS = {
  // Seed umožní zopakovat konkrétní běh chaos testu. Bez toho by šlo
  // o jednorázový náhodný pokus, ne o doložitelný test.
  'chaos-test': (body) => (
    typeof body?.seed === 'string' && body.seed.length > 0 && body.seed.length <= 128
      ? { seed: body.seed }
      : {}
  ),
};

/**
 * Zapíše předpisovou kontrolu do neměnného záznamu (D5).
 *
 * PROČ TO TU JE
 * Compliance skeny běžely jako bezstavové endpointy: výsledek se poslal do
 * prohlížeče a tím to skončilo. Spis pak dokládal jen agentní běhy —
 * tedy průzkum aplikace jazykovým modelem — a o vlastních kontrolách NIS2,
 * CRA nebo čl. 50 neříkal nic. Zákazník přitom při kontrole odevzdává
 * právě je.
 *
 * CO SE UKLÁDÁ
 * Dílčí verdikty (tříhodnotově), odkazy na verze pravidel, cíl a čas.
 * Nikoli celý výsledek skenu: ten bývá desítky kilobajtů, mění se
 * s každou úpravou skeneru a do dlouhověkého záznamu nepatří. Otisk ale
 * počítá z toho, co se uložilo, takže je ověřitelný.
 *
 * Selhání zápisu NESMÍ shodit odpověď uživateli — sken proběhl a jeho
 * výsledek platí, jen ho nebude čím doložit. To se pozná ve spisu.
 */
async function recordComplianceScan({ slug, url, userId, result }) {
  const sessionId = `session_scan_${randomUUID()}`;

  // Sestavení JE uvnitř try.
  //
  // `rulesForAudit` vyhazuje u neznámého id pravidla, `verdictsForAudit`
  // čte cizí strukturu. Dokud to stálo mimo, překlep v registru shodil
  // hotový sken: uživatel dostal 500 a prohlížeč běžel desítky sekund
  // pro nic.
  let sessionData;
  try {
    sessionData = buildScanSession({ slug, url, userId, sessionId, result });
  } catch (err) {
    console.error(`Sestavení záznamu skenu ${slug} selhalo:`, err.message);
    return {
      id: sessionId,
      checks: [],
      verdict: null,
      ruleRefs: [],
      saved: false,
      ledger: { recorded: false, error: err.message },
    };
  }

  // Pořadí je záměrné: NEJDŘÍV session, potom neměnný záznam.
  //
  // Obráceně vznikala při výpadku databáze položka v řetězu bez protějšku.
  // Spis iteruje přes běhy, ne přes záznamy, takže se taková položka nikdy
  // neobjevila — důkaz se ztratil tiše. Klient navíc dostal „zaznamenáno"
  // a sessionId, které nikde neexistovalo.
  try {
    await db.saveSession(sessionId, sessionData);
  } catch (err) {
    console.error(`Uložení skenu ${slug} selhalo:`, err.message);
    sessionData.ledger = { recorded: false, error: `Běh se nepodařilo uložit: ${err.message}` };
    return { ...sessionData, saved: false };
  }

  recordInLedger(sessionData, sessionData.ruleRefs);

  // Otisk a stav zápisu doplní `recordInLedger` až teď, takže se session
  // musí uložit znovu. Selhání téhle aktualizace není ztráta důkazu —
  // záznam v řetězu už existuje.
  try {
    await db.saveSession(sessionId, sessionData);
  } catch (err) {
    console.error(`Doplnění otisku k skenu ${slug} selhalo:`, err.message);
  }

  return { ...sessionData, saved: true };
}

/** Sestaví běh předpisové kontroly. Oddělené, aby šlo testovat bez databáze. */
function buildScanSession({ slug, url, userId, sessionId, result }) {
  const verdicts = verdictsForAudit(slug, result);
  const sessionData = {
    id: sessionId,
    userId,
    url,
    // Odlišení od agentních běhů. Spis podle toho pozná, že verdikt se má
    // číst z `checks`, ne odvozovat z `bugs`.
    kind: 'compliance-scan',
    auditSlug: slug,
    goal: AUDIT_TITLES[slug] || slug,
    status: 'completed',
    timestamp: new Date().toISOString(),
    checks: verdicts,
    verdict: overallVerdict(verdicts),
    ruleRefs: rulesForAudit(slug),
    // Prázdná pole schválně: spis a UI je čtou u každého běhu a jejich
    // nepřítomnost by se musela ošetřovat na deseti místech.
    bugs: [],
    warnings: [],
    runErrors: [],
    steps: [],
  };
  return sessionData;
}

// Each regional probe resolves and pins its own target. Validating DNS here
// would prevent comparison when the hostname fails to resolve in Sweden.
function geoUrlGuard(req, res, next) {
  try {
    const raw = req.body?.url;
    if (typeof raw !== 'string' || raw.length > 2000) throw new Error();
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
    url.hash = '';
    if (url.href.length > 2000) throw new Error();
    req.safeUrl = url.href;
    next();
  } catch {
    res.status(400).json({ error: 'Zadejte platnou veřejnou HTTP nebo HTTPS adresu bez přihlašovacích údajů.' });
  }
}

for (const [slug, auditFn] of Object.entries(URL_AUDITS)) {
  const validateTarget = slug === 'eu-geo-blocking' ? geoUrlGuard : urlGuard();
  app.post(`/api/auraguard/${slug}`, authenticateToken, heavyLimiter, browserSlotGuard, validateTarget, async (req, res) => {
    const startedAt = Date.now();
    try {
      const options = AUDIT_OPTIONS[slug] ? AUDIT_OPTIONS[slug](req.body) : undefined;
      const result = await auditFn(req.safeUrl, options);

      // Zápis běží PO skenu a před odesláním, aby si klient mohl vzít
      // sessionId a doložit konkrétní běh.
      const session = await recordComplianceScan({
        slug,
        url: req.safeUrl,
        userId: req.user.userId,
        result,
      });

      // Klíč `record`, ne `evidence`: `analyze-cra` vrací vlastní pole
      // `evidence` (odkud SBOM pochází) a rozšíření odpovědi ho tiše
      // přepsalo — ztráta doložitelnosti právě v tom skenu, který ji
      // vypisuje nejpodrobněji.
      const outcome = result.navigationError ? 'inconclusive'
        : session.saved ? 'completed' : 'history-unavailable';
      recordPilotTelemetry('audit', slug, outcome, startedAt);
      res.json({
        ...result,
        record: {
          sessionId: session.id,
          saved: session.saved,
          recorded: session.ledger?.recorded === true,
          recordHash: session.ledger?.hash || null,
          ruleRefs: session.ruleRefs,
          checks: session.checks,
          verdict: session.verdict,
        },
      });
    } catch (err) {
      recordPilotTelemetry('audit', slug, 'failed', startedAt);
      console.error(`Audit ${slug} selhal:`, err);
      res.status(500).json({ error: `Audit ${slug} selhal.` });
    }
  });
}

app.post('/api/auraguard/auto-heal', authenticateToken, async (req, res) => {
  try {
    const { eventData, llmConfig } = req.body;
    if (!eventData) return res.status(400).json({ error: 'Chybí data události' });

    // llmConfig.host z těla requestu se ignoruje (SSRF) — viz sanitizeLlmConfig.
    const result = await generateAutoHealPatch(eventData, sanitizeLlmConfig(llmConfig));
    res.json({ patch: result.text || result.response || result });
  } catch (err) {
    console.error('Error during Auto-Heal:', err);
    res.status(500).json({ error: 'Auto-Heal selhal.' });
  }
});

/**
 * Odeslání reportu na Slack incoming webhook.
 *
 * Dřív to frontend posílal přímo z prohlížeče. Slack u incoming webhooků
 * neposílá CORS hlavičky, takže request VŽDY selhal — a catch blok pak
 * uživateli zobrazil "Report odeslán (Simulace)". Navíc byl webhook (tajemství)
 * vystavený v klientském kódu a v DevTools.
 */
app.post('/api/notify/slack', authenticateToken, async (req, res) => {
  const { webhookUrl, text } = req.body;
  if (!webhookUrl || !text) {
    return res.status(400).json({ error: 'Chybí webhookUrl nebo text.' });
  }

  let safeWebhook;
  try {
    safeWebhook = await assertPublicHttpUrl(webhookUrl);
    if (new URL(safeWebhook).hostname !== 'hooks.slack.com') {
      return res.status(400).json({ error: 'Povolené jsou pouze webhooky na hooks.slack.com.' });
    }
  } catch (err) {
    return res.status(400).json({ error: `Neplatná adresa webhooku: ${err.message}` });
  }

  try {
    // Tentýž vzorec jako v monitorech: ověřit adresu a pak ji nechat
    // přeložit znovu. Zneužít to tady by znamenalo ovládat DNS pro
    // `hooks.slack.com`, takže je to prakticky nedosažitelné — ale
    // nechat v repozitáři poslední výskyt vzorce, který se právě všude
    // jinde odstranil, je pozvánka k tomu zkopírovat ho zpátky.
    const slackRes = await fetchPripnute(await resolvePublicHttpTarget(safeWebhook), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeoutMs: 10000,
      body: JSON.stringify({ text: String(text).slice(0, 3000) }),
    });

    if (!slackRes.ok) {
      const detail = await slackRes.text().catch(() => '');
      console.error('Slack webhook odmítl zprávu:', slackRes.status, detail);
      return res.status(502).json({ error: `Slack zprávu odmítl (HTTP ${slackRes.status}).` });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Odeslání na Slack selhalo:', err);
    res.status(502).json({ error: 'Odeslání na Slack selhalo.' });
  }
});

app.get('/api/auraguard/grid-status', authenticateToken, (req, res) => {
  try {
    const status = getGridEnergyStatus();
    res.json(status);
  } catch (err) {
    console.error('Error getting grid status:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auraguard/monitor-page', authenticateToken, urlGuard((req) => req.body?.target?.url), async (req, res) => {
  try {
    const target = { ...req.body.target, url: req.safeUrl };
    const result = await checkPage(target);
    
    // Slack notifikace při výpadku
    if (!result.ok) {
      const channel = process.env.SLACK_CHANNEL || '#general';
      const blocks = [
        { type: 'section', text: { type: 'mrkdwn', text: `*Detail chyby:*\n${result.error || 'Neznámá chyba'}` } },
        { type: 'context', elements: [{ type: 'mrkdwn', text: `Odezva: ${result.durationMs ?? '?'}ms` }] },
        { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Zkontrolovat znovu', emoji: true }, style: 'primary', value: target.url, action_id: 'run_audit_again' }] }
      ];
      await sendSlackNotification(channel, 'NexusSync Web Assurance: VÝPADEK WEBU', `Stránka *${target.url}* neodpovídá správně!`, true, blocks, 'uptime');
    }
    
    await recordComplianceScan({ slug: 'monitor-page', url: req.safeUrl, userId: req.user.userId, result });
    res.json(result);
  } catch (error) {
    console.error('Monitor Page error:', error);
    res.status(500).json({ error: error.message || 'Monitor Page selhal' });
  }
});

app.post('/api/auraguard/monitor-form', authenticateToken, urlGuard((req) => req.body?.target?.url), async (req, res) => {
  try {
    const target = { ...req.body.target, url: req.safeUrl };
    const result = await checkForm(target);

    // Slack notifikace při chybě formuláře
    if (!result.ok) {
      const channel = process.env.SLACK_CHANNEL || '#general';
      const blocks = [
        { type: 'section', text: { type: 'mrkdwn', text: `*Detail chyby:*\n${result.error || 'Formulář nešel odeslat'}` } },
        { type: 'context', elements: [{ type: 'mrkdwn', text: `Odezva: ${result.durationMs ?? '?'}ms` }] }
      ];
      await sendSlackNotification(channel, 'NexusSync Web Assurance: CHYBA FORMULÁŘE', `Formulář na *${target.url}* selhal v odeslání.`, true, blocks, 'uptime');
    }
    
    await recordComplianceScan({ slug: 'monitor-form', url: req.safeUrl, userId: req.user.userId, result });
    res.json(result);
  } catch (error) {
    console.error('Monitor Form error:', error);
    res.status(500).json({ error: error.message || 'Monitor Form selhal' });
  }
});

// --- Slack Interactivity Endpoint ---
// Přijímá události typu "kliknutí na tlačítko" ze Slack zpráv
// Slack route zachytává RAW tělo (express.raw), aby šlo ověřit podpis.
app.post('/api/slack/events', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  try {
    // Když globální express.json tělo už zpracoval (Content-Type: application/json),
    // express.raw se přeskočí a req.body je objekt. Syrové tělo si proto bereme
    // z req.rawBody, které ukládá `verify` callback u express.json.
    const rawBody = Buffer.isBuffer(req.body) ? req.body : req.rawBody;
    if (!rawBody) {
      console.warn('[Slack] Chybí syrové tělo požadavku, nelze ověřit podpis.');
      return res.status(400).send('Chybí tělo požadavku');
    }

    // Ověření pravosti požadavku podle Slack podpisu (v0).
    const verdict = verifySlackRequest(rawBody, req.headers);
    if (!verdict.ok) {
      console.warn('[Slack] Odmítnut neověřený požadavek:', verdict.reason);
      return res.status(401).send('Neplatný podpis');
    }

    const payload = parseSlackPayload(rawBody);
    if (!payload) {
      return res.status(400).send('Chybí nebo neplatný payload');
    }

    // Rychlá odpověď Slacku, že jsme request přijali
    res.status(200).send();
    
    if (payload.type === 'block_actions') {
      const action = payload.actions[0];
      const channelId = payload.channel.id;
      
      console.log(`Slack uživatel ${payload.user.username} kliknul na tlačítko: ${action.action_id} s hodnotou: ${action.value}`);
      
      if (action.action_id === 'run_audit_again') {
        const urlToTest = action.value;
        // Zašleme potvrzení do vlákna (nebo do kanálu)
        await sendSlackNotification(
          channelId,
          'Test znovu spuštěn',
          `Spouštím nový on-demand test pro URL: ${urlToTest} na žádost uživatele @${payload.user.username}...`,
          false,
          [],
          'compliance' // Pro teď použijeme compliance jako fallback
        );
        // Zde by normálně následovalo asynchronní volání agent.js (runAutonomousTest nebo podobně)
        // ...
      } else if (action.action_id === 'ignore_alert') {
        await sendSlackNotification(
          channelId,
          'Upozornění ignorováno',
          `Uživatel @${payload.user.username} označil tento alert jako vyřešený.`,
          false,
          [],
          'compliance'
        );
      }
    }
  } catch (err) {
    console.error('Chyba při zpracování Slack události:', err);
    if (!res.headersSent) res.status(500).send('Interní chyba serveru');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Deduplikace nedávných eventů.
//
// Dřív to byla obyčejná Map, jejíž TTL se kontrolovalo jen při čtení —
// expirované položky se nikdy nemazaly. Signatura obsahuje message, filename
// i lineno, takže útočník na veřejném endpointu vygeneroval neomezeně
// unikátních klíčů → OOM. Teď LRU se stropem a periodickým úklidem.
//
// Stále per-proces: po restartu se okno ztratí a při víc instancích
// deduplikace nefunguje napříč. Pro víceinstanční nasazení nahradit Redisem.
// ─────────────────────────────────────────────────────────────────────────────
const CACHE_TTL_MS = 60 * 60 * 1000; // 60 minut
const CACHE_MAX_ENTRIES = parseInt(process.env.EVENT_CACHE_MAX_ENTRIES, 10) || 10000;

const recentEventsCache = new Map();

function cacheEvent(signature, entry) {
  // Map si drží pořadí vložení, takže nejstarší klíč je první.
  if (recentEventsCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = recentEventsCache.keys().next().value;
    recentEventsCache.delete(oldestKey);
  }
  recentEventsCache.set(signature, entry);
}

const eventCacheSweep = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of recentEventsCache) {
    if (now - entry.lastSeen >= CACHE_TTL_MS) recentEventsCache.delete(key);
  }
}, CACHE_TTL_MS / 4);
if (typeof eventCacheSweep.unref === 'function') eventCacheSweep.unref();

app.post('/api/auraguard/report', reportLimiter, reportProjectLimiter, async (req, res) => {
  const { project, type, data, timestamp } = req.body;
  if (!project) return res.status(400).json({ error: 'Chybí ID projektu.' });

  try {
    const proj = await db.getProjectByKey(project);
    if (!proj) return res.status(404).json({ error: 'Projekt nebyl nalezen nebo je neaktivní.' });
    if (!proj.active) return res.status(403).json({ error: 'Projekt je deaktivován.' });

    // Ověření povolených domén (Origin check).
    //
    // Dřív: `... && origin` — když útočník hlavičku Origin vůbec neposlal
    // (curl, server-to-server), kontrola se CELÁ přeskočila. A `startsWith`
    // propustil `https://example.com.evil.com` pro allowlist `https://example.com`.
    // Teď: chybějící Origin = odmítnutí, porovnává se normalizovaný origin.
    if (proj.allowedOrigins && proj.allowedOrigins.length > 0) {
      const originHeader = req.headers.origin || req.headers.referer;
      if (!originHeader) {
        return res.status(403).json({ error: 'Přístup zamítnut. Chybí hlavička Origin.' });
      }
      let requestOrigin;
      try {
        requestOrigin = new URL(originHeader).origin;
      } catch {
        return res.status(403).json({ error: 'Přístup zamítnut. Neplatná hlavička Origin.' });
      }
      const allowed = proj.allowedOrigins.some((o) => {
        try { return new URL(o).origin === requestOrigin; } catch { return false; }
      });
      if (!allowed) {
        return res.status(403).json({ error: 'Přístup zamítnut. Nepovolená doména odesílatele.' });
      }
    }

    // GDPR AI Sentinel (RegEx Layer) - Cenzura PII před uložením do DB
    const redactedData = redactEventData(data || {});

    // Eco-Mode Deduplikace: Kontrola, zda už stejná chyba neexistuje v cache
    const eventSignature = `${project}:${type}:${redactedData.message || ''}:${redactedData.filename || ''}:${redactedData.lineno || ''}`;
    
    if (recentEventsCache.has(eventSignature)) {
      const cachedEvent = recentEventsCache.get(eventSignature);
      if (Date.now() - cachedEvent.lastSeen < CACHE_TTL_MS) {
        // Pouze zvedneme počítadlo, neukládáme nový event
        cachedEvent.count += 1;
        cachedEvent.lastSeen = Date.now();
        
        // Dřív se tu notifikovalo přes `req.app.locals.wss`, které se nikde
        // nenastavovalo (a ws.projectId taky ne) — celá větev byla no-op.
        broadcastToUser(proj.userId, {
          type: 'event_deduplicated',
          data: { id: cachedEvent.id, count: cachedEvent.count, timestamp: new Date().toISOString() }
        });

        return res.status(200).json({ success: true, deduplicated: true, count: cachedEvent.count });
      }
    }

    const newEvent = await db.createAuraGuardEvent({
      project,
      type: type || 'error',
      data: redactedData,
      timestamp: timestamp || new Date().toISOString()
    });
    
    // Uložení do deduplikační cache
    cacheEvent(eventSignature, { id: newEvent.id, count: 1, lastSeen: Date.now() });

    // Telemetrie jde jen vlastníkovi projektu, ne všem připojeným klientům.
    broadcastToUser(proj.userId, { type: 'auraguard_live_event', event: newEvent });
    res.json({ success: true, eventId: newEvent.id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/auraguard/sdk.js', (req, res) => {
  // Bez PUBLIC_BASE_URL se dřív reflektovala hlavička Host — útočník s kontrolou
  // nad ní (nebo přes cache poisoning na CDN) přesměroval telemetrii zákazníků
  // na vlastní server. Fail-closed: bez konfigurace SDK negenerujeme.
  const reportBaseUrl = PUBLIC_BASE_URL
    || (process.env.NODE_ENV === 'production' ? null : `${req.protocol}://${req.get('host')}`);

  if (!reportBaseUrl) {
    return res.status(503)
      .type('text/plain')
      .send('// NexusSync Web Assurance SDK není nakonfigurováno: chybí PUBLIC_BASE_URL na serveru.');
  }

  res.setHeader('Content-Type', 'application/javascript');
  // Odpověď závisí na konfiguraci, ne na požadavku — ale ať ji CDN nemíchá.
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.send(`
(function() {
  const scriptTag = document.currentScript;
  const project = scriptTag ? scriptTag.getAttribute('data-project') : '';
  const trackErrors = scriptTag ? scriptTag.getAttribute('data-track-errors') !== 'false' : true;
  const trackPerf = scriptTag ? scriptTag.getAttribute('data-track-perf') !== 'false' : true;
  const slowThreshold = parseInt(scriptTag ? scriptTag.getAttribute('data-slow-api-threshold') : '1500') || 1500;
  const reportUrl = '${reportBaseUrl}/api/auraguard/report';

  if (!project) {
    console.error('[NexusSync Web Assurance] Chybí data-project atribut pro odesílání logů.');
    return;
  }

  // Reference na nativní fetch DŘÍV, než ho níž přepíšeme kvůli měření
  // latence. Bez toho posílal sendReport přes přepsanou verzi: report na
  // endpoint vrátí 4xx (nepovolená doména, neznámý projekt, rate limit),
  // wrapper z toho udělá další 'network_error' report, ten zase dostane 4xx
  // → nekonečná smyčka požadavků z prohlížeče zákazníka.
  const nativeFetch = window.fetch ? window.fetch.bind(window) : null;

  // Strop na počet reportů ze stránky. Chyba v requestAnimationFrame nebo
  // setInterval by jinak generovala tisíce reportů za sekundu.
  var reportCount = 0;
  var MAX_REPORTS_PER_PAGE = 25;
  var seenSignatures = {};
  var isSending = false;

  function sendReport(type, data) {
    // Ochrana proti rekurzi: výjimka uvnitř error listeneru by spustila
    // listener znovu.
    if (isSending) return;
    if (reportCount >= MAX_REPORTS_PER_PAGE) return;

    var signature = type + '|' + (data.message || '') + '|' + (data.filename || '') + '|' + (data.lineno || '');
    if (seenSignatures[signature]) return;
    seenSignatures[signature] = true;
    reportCount++;

    isSending = true;
    try {
      if (!nativeFetch) return;
      nativeFetch(reportUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: project, type: type, data: data, timestamp: new Date().toISOString() })
      }).catch(function() {});
    } catch (e) {
      // SDK nikdy nesmí rozbít web zákazníka
    } finally {
      isSending = false;
    }
  }

  if (trackErrors) {
    window.addEventListener('error', function(event) {
      if (!event.message) return;
      sendReport('error', {
        message: event.message,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno
      });
    });

    window.addEventListener('unhandledrejection', function(event) {
      const reason = event.reason ? (event.reason.message || String(event.reason)) : 'Neznámý důvod';
      sendReport('promise', { message: reason });
    });
  }

  if (trackPerf) {
    try {
      const observer = new PerformanceObserver(function(list) {
        const entries = list.getEntries();
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          if (entry.duration > 100) {
            sendReport('performance', {
              message: 'UI Thread blocked (Long Task)',
              duration: Math.round(entry.duration)
            });
          }
        }
      });
      observer.observe({ entryTypes: ['longtask'] });
    } catch (e) {}

    // Track slow fetch/xhr
    const originalFetch = window.fetch;
    if (originalFetch) {
      window.fetch = function(...args) {
        const start = Date.now();
        return originalFetch.apply(this, args).then(function(response) {
          // Vlastní telemetrický endpoint se nereportuje — jinak vzniká smyčka.
          if (response.url && response.url.indexOf(reportUrl) === 0) return response;
          const duration = Date.now() - start;
          if (duration > slowThreshold) {
            sendReport('network_slow', {
              url: response.url,
              duration: duration,
              status: response.status,
              method: 'FETCH'
            });
          }
          if (response.status >= 400) {
            sendReport('network_error', {
              url: response.url,
              status: response.status,
              method: 'FETCH'
            });
          }
          return response;
        });
      };
    }
  }
})();
  `);
});

// 2. Compare Pages (Prod vs Preview Diff)
app.post('/api/compare', authenticateToken, heavyLimiter, browserSlotGuard, async (req, res) => {
  const { url1, url2 } = req.body;

  if (!url1 || !url2) {
    return res.status(400).json({ error: 'Chybí URL1 nebo URL2 pro srovnání.' });
  }

  // SSRF ochrana pro obě cílové URL.
  let safeUrl1, safeUrl2;
  try {
    safeUrl1 = await assertPublicHttpUrl(url1);
    safeUrl2 = await assertPublicHttpUrl(url2);
  } catch (err) {
    return res.status(400).json({ error: `Nepovolená cílová URL: ${err.message}` });
  }

  try {
    const diffResult = await comparePages(safeUrl1, safeUrl2);
    res.json(diffResult);
  } catch (err) {
    res.status(500).json({ error: `Chyba při porovnávání stránek: ${err.message}` });
  }
});

// 3. Audit Translations
app.post('/api/audit-translations', authenticateToken, heavyLimiter, browserSlotGuard, async (req, res) => {
  const { url, translationSource, model, host, provider } = req.body;

  if (!url || !translationSource) {
    return res.status(400).json({ error: 'Chybí URL nebo specifikace zdroje překladů.' });
  }

  // SSRF ochrana pro auditovanou URL.
  let safeUrl;
  try {
    safeUrl = await assertPublicHttpUrl(url);
  } catch (err) {
    return res.status(400).json({ error: `Nepovolená cílová URL: ${err.message}` });
  }

  try {
    let dictionary = {};

    // Retrieve dictionary from custom source
    if (translationSource.type === 'file') {
      if (typeof translationSource.fileContent === 'string') {
        dictionary = JSON.parse(translationSource.fileContent);
      } else {
        dictionary = translationSource.fileContent || {};
      }
    } else {
      // Dynamic load from DB / API / Script
      dictionary = await fetchTranslations(translationSource);
    }

    // Audit překladů LLM potřebuje vždycky — bez něj nemá smysl ho spouštět.
    if (!isLlmConfigured()) {
      return res.status(503).json({
        success: false,
        error: 'Audit překladů vyžaduje jazykový model, který v téhle instalaci není nakonfigurovaný.',
        llmConfigured: false,
      });
    }

    const llmConfig = sanitizeLlmConfig({ provider, model, host });

    const auditResult = await auditTranslations(safeUrl, dictionary, llmConfig);
    res.json({
      success: true,
      dictionarySize: Object.keys(dictionary).length,
      ...auditResult
    });

  } catch (err) {
    res.status(500).json({ error: `Chyba při auditu překladů: ${err.message}` });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// WebSocket upgrade
//
// Dřív se kontrolovala jen PŘÍTOMNOST sessionId — ne token a ne vlastnictví.
// Se sessionId tvaru `session_${Date.now()}` stačilo ID uhodnout a člověk četl
// živě kroky, screenshoty a bugy cizích testů.
//
// Teď: povinný Firebase ID token a ověření, že session patří volajícímu.
// Klient posílá token v query (`?token=`) — WebSocket API v prohlížeči
// vlastní hlavičky nastavit neumí.
// ─────────────────────────────────────────────────────────────────────────────
server.on('upgrade', async (request, socket, head) => {
  // Node po emitu 'upgrade' odebere vlastní error listener a socket předá nám.
  // Bez tohohle posluchače stačí spojení resetnout během await verifyIdToken()
  // a socket vyhodí neošetřenou chybu → uncaughtException → (nově) exit.
  // Tedy triviální vzdálený DoS.
  const onSocketError = (err) => {
    console.warn('Chyba socketu při WS upgrade:', err.message);
    socket.destroy();
  };
  socket.on('error', onSocketError);

  const reject = (code, reason) => {
    if (!socket.destroyed && socket.writable) {
      socket.write(`HTTP/1.1 ${code} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
    socket.destroy();
  };

  try {
    const { pathname, searchParams } = new URL(request.url, `http://${request.headers.host}`);
    if (pathname !== '/ws') return socket.destroy();

    const sessionId = searchParams.get('sessionId');
    const token = searchParams.get('token');
    if (!sessionId || !token) return reject(401, 'Unauthorized');

    let userId;
    try {
      const decoded = await auth.verifyIdToken(token);
      // Allowlist platí i tady. Dřív se ověřoval jen podpis tokenu, takže
      // účet mimo seznam sice nedostal žádná data (broadcast filtruje podle
      // userId), ale spojení navázal a držel — tedy neomezený zdroj spojení
      // pro kohokoli, kdo si u Firebase založí účet.
      const access = isTokenEmailAllowed(decoded);
      if (!access.allowed) return reject(403, 'Forbidden');
      userId = decoded.uid;
    } catch {
      return reject(401, 'Unauthorized');
    }

    // `global_auraguard` je per-uživatelský kanál telemetrie, ne konkrétní běh.
    if (sessionId !== GLOBAL_WS_CHANNEL) {
      const session = await db.getSession(sessionId);
      // Neexistující session se odmítá. Klient se připojuje až poté, co mu
      // `/api/run-test` vrátí ID — v tu chvíli už dokument existuje.
      // Propouštět "zatím neexistuje" znamenalo, že si kdokoli držel spojení
      // na libovolné ID a čekal, až ho někdo obsadí.
      if (!session || session.userId !== userId) return reject(403, 'Forbidden');
    }

    // Socket je předán ws knihovně, která si dál chyby řeší sama.
    socket.removeListener('error', onSocketError);
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, sessionId, userId);
    });
  } catch (err) {
    console.error('Chyba WS upgrade:', err);
    socket.destroy();
  }
});

wss.on('connection', (ws, request, sessionId, userId) => {
  ws.userId = userId;

  // Bez posluchače by chyba socketu (reset spojení) vyletěla jako
  // neošetřená výjimka a shodila proces.
  ws.on('error', (err) => {
    console.warn('Chyba WebSocket spojení:', err.message);
  });

  if (!wsClients.has(sessionId)) {
    wsClients.set(sessionId, new Set());
  }
  wsClients.get(sessionId).add(ws);

  ws.on('close', () => {
    const clients = wsClients.get(sessionId);
    if (clients) {
      clients.delete(ws);
      if (clients.size === 0) {
        wsClients.delete(sessionId);
      }
    }
  });
});

// Fallback to static serving if frontend dist folder exists
const frontendDistPath = FRONTEND_DIST_DIR;
if (fs.existsSync(frontendDistPath)) {
  app.use(express.static(frontendDistPath));

  // Catch-all vrací index.html, aby fungovaly cesty SPA (/hub, /ukazka, …)
  // při přímém otevření i po obnovení stránky. Rozhodování je
  // v `spa-fallback.js` — viz tamní komentář, proč „200 s HTML" u chybějícího
  // souboru způsobí zmatek na úplně jiném místě.
  app.get('*', (req, res) => {
    const decision = resolveSpaFallback(req.path);
    if (!decision.serveIndex) {
      return res.status(decision.status).json({ error: decision.reason });
    }
    res.sendFile(path.join(frontendDistPath, 'index.html'));
  });
}

// Global Express error handling middleware
app.use((err, req, res, next) => {
  // Po částečně odeslané odpovědi už hlavičky měnit nejde.
  if (res.headersSent) return next(err);

  // Chyby body-parseru nesou vlastní status (400 u nevalidního JSON,
  // 413 u příliš velkého těla). Dřív se všechno přepsalo na 500, takže
  // klient nepoznal chybu ve svém požadavku od chyby serveru.
  const status = Number(err.status || err.statusCode) || 500;

  if (status >= 500) {
    // Detaily (Firestore/pg/mysql chyby) prozrazují názvy kolekcí, hostnames
    // a cesty — logujeme je serverově, klientovi dáme jen dohledávací ID.
    const errorId = randomUUID();
    console.error(`Express zachytil neošetřenou chybu routy [${errorId}]:`, err);
    const body = { error: 'Interní chyba serveru.', errorId };
    if (process.env.NODE_ENV !== 'production') body.details = err.message;
    return res.status(status).json(body);
  }

  res.status(status).json({ error: err.message || 'Neplatný požadavek.' });
});

// V produkci se s neomezeným přístupem nestartuje.
//
// `console.warn` při startu byl jediná pojistka — a v `docker compose logs`
// s rotací po 10 MB ho nikdo neuvidí. Nasazení, kde chybí ALLOWED_EMAILS,
// je přitom otevřený skener pro kohokoli na internetu. Výchozí stav musí být
// zavřený; kdo chce otevřený, řekne si o to výslovně.
if (
  process.env.NODE_ENV === 'production' &&
  !accessConfig().restricted &&
  process.env.ALLOW_ANY_EMAIL !== 'true'
) {
  console.error(
    'Server nelze spustit: přístup není omezený.\n' +
      '  Nastav ALLOWED_EMAILS nebo ALLOWED_EMAIL_DOMAINS v .env.\n' +
      '  Vědomě otevřená instalace vyžaduje ALLOW_ANY_EMAIL=true.'
  );
  process.exit(1);
}

if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, () => {
    console.log(`NexusSync Web Assurance server běží na http://localhost:${PORT}`);
    // Neomezený přístup se musí ozvat. Tichá otevřenost je horší než
    // hlučná — provozovatel jinak netuší, že si účet může založit kdokoli.
    accessWarnings().forEach((line) => console.warn(`  ${line}`));

    // Stárnoucí snímek IP rozsahů se musí ozvat TADY.
    //
    // `auraguard-ranges.timer` má `Persistent=true`, takže po chybě tiše
    // zkusí znovu za týden. Unita skončí nenulovým kódem, ale nikde není
    // `OnFailure=` ani napojení na hlášení — viditelný důsledek by přišel
    // až po 90 dnech, a i to jen jako CHYBĚJÍCÍ výsledek u rezidence.
    // Log kontejneru se archivuje jinam než záznam, takže je to správné
    // místo: je to stav NAŠÍ instalace, ne tvrzení o auditovaném webu.
    //
    // `hlidej…` a ne `zkontroluj…`: kontejner má `restart: unless-stopped`
    // a běží týdny. Jednorázová kontrola při startu by snímek svěží v tu
    // chvíli nechala přehoupnout se přes 30 i přes 90 dnů, aniž by padla
    // jediná řádka. Časovač je `unref`-nutý, takže ukončení serveru nedrží.
    hlidejStariSnimku();
  });
}

export { app };

// Vnitřnosti úklidu zaseknutých běhů se exportují kvůli testům.
//
// Kontrolní vlna ukázala, proč: VŠECHNY nálezy P0 ležely v zapojení,
// které se testovat nedalo, zatímco čistý modul `stale-runs.js` byl
// v pořádku. Testovat jen to, co se testovat dá, znamená testovat to,
// kde chyby nejsou.
// `schedulerTick` je tu proto, že rezervace slotu je rozhodnutí, které
// se nedá otestovat zvenčí jinak. Bez něj by platilo totéž co u minulých
// nálezů: vytažená funkce (`posudRezervaci`) otestovaná, volající kód ne.
// `browserSlots` je tu proto, že je to GLOBÁLNÍ STAV sdílený mezi testy.
// Běh monitoru je plovoucí promise, kterou test nemá jak dočkat; když
// nedoběhne, drží slot i do dalšího testu. Osmý test v řadě pak žádný
// slot nedostal a spadl na tvrzení o něčem úplně jiném — sám o sobě
// přitom procházel. Bez možnosti stav mezi testy vynulovat se to dá jen
// doufat, ne zaručit.
export const __test__ = { doucistiZaseknuteBehy, beziciBehy, zacniTepat, prestanTepat, provedBehMonitoru, oznamMonitory, schedulerTick, browserSlots };
