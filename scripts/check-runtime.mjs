#!/usr/bin/env node
/**
 * Kontrola běhového prostředí — umí tenhle stroj vůbec to, co nástroj tvrdí?
 *
 * PROČ TO EXISTUJE
 * TLS sondy nezávisí na verzi Node, ale na verzi OpenSSL, se kterou je Node
 * sestavený. Ta se mezi buildy liší a slabé sady šifer z novějších buildů
 * mizí úplně — `@SECLEVEL=0` je nevrátí, protože nejsou zkompilované.
 *
 * Když sonda nemůže vzniknout, `tls.connect` vyhodí výjimku ještě před
 * navázáním spojení a výsledek skončí jako `null`. Sken tím tiše ztratí
 * jednu kontrolu. Nikde se to neprojeví: testy jsou zelené, protože
 * klasifikační funkce se testují dosazenými hodnotami, a report jen napíše
 * „neprůkazné". Rozdíl mezi „server je v pořádku" a „nezměřili jsme to"
 * je přitom celý smysl tohohle nástroje.
 *
 * Skript proto vypíše, co prostředí skutečně umí, aby to bylo vidět
 * v logu CI vedle výsledku testů — ne až v produkci na zákaznickém webu.
 *
 * DRUHÁ VĚC, KTEROU HLÍDÁ: NATIVNÍ BINÁRKA SQLITE3
 * Stejný druh tiché závady umí způsobit i nesoulad mezi nativní binárkou
 * a glibc v base image. Protože `Dockerfile` tenhle skript pouští při
 * sestavení, je to nejlevnější místo, kde takový image zastavit.
 *
 * ROZDÍL MEZI SELHÁNÍM A UPOZORNĚNÍM
 * Skript končí nenulově jen tehdy, když prostředí nesplňuje POŽADAVEK,
 * který má kód napsaný v hlavičce (OpenSSL 3.5+). Nedostupná jednotlivá
 * sonda je zatím upozornění, protože kód s ní ještě neumí naložit poctivě
 * — vrací `null` bez rozlišení, jestli za to může prostředí, nebo cíl.
 * Až se to opraví, patří sem tvrdý test: nedostupná sonda musí být
 * v reportu označená jako neměřitelná, ne jako neprůkazný výsledek měření.
 */
import tls from 'tls';
import { createRequire } from 'module';
import { CIPHER_PROBES, PQC_GROUP } from '../tls-audit.js';

/** Hlavička `tls-audit.js` požaduje OpenSSL 3.5+ kvůli hybridní PQC skupině. */
const MIN_OPENSSL = [3, 5];

/** `3.5.7` → [3, 5, 7]; `3.0.13+quic` → [3, 0, 13]. */
function parseOpenSsl(raw) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(raw || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function novejsiNeboStejne(a, b) {
  for (let i = 0; i < b.length; i++) {
    if ((a[i] ?? 0) > b[i]) return true;
    if ((a[i] ?? 0) < b[i]) return false;
  }
  return true;
}

/**
 * Jde sonda na tomhle buildu vůbec vytvořit?
 *
 * Kontext se sestavuje bez sítě, takže se tím netestuje cizí server —
 * jen to, jestli náš klient umí sadu vůbec nabídnout.
 */
function sondaDostupna(ciphers) {
  try {
    tls.createSecureContext({ ciphers, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.code || err.message };
  }
}

/**
 * Načte se na tomhle stroji nativní binárka sqlite3 a umí vykonat SQL?
 *
 * PROČ TO PATŘÍ SEM
 * Prebuildy sqlite3 6.x pro Linux se staví na ubuntu-24.04 a požadují
 * GLIBC_2.38. Na starší distribuci (jammy má 2.35) `npm ci` doběhne
 * s kódem 0, protože prebuild se vybírá podle platformy a architektury,
 * NE podle verze glibc. Spadne až `require`, hláškou
 * `version 'GLIBC_2.38' not found`.
 *
 * Tenhle repozitář si tím prošel: jedna změna zvedla sqlite3 na 6,
 * druhá nechala base image na `-jammy`, a výsledný image se sestavil
 * bez jediné chyby. Testy ani CI to chytit nemohly — běží na hostiteli,
 * kde je glibc novější než v image.
 *
 * ROZLIŠENÍ, KTERÉ TU MUSÍ BÝT
 * Chybějící balíček není vada prostředí, jen se skript pustil bez
 * `npm ci` — to je upozornění. Nenačtená nebo nefunkční binárka vada
 * prostředí JE a musí skončit nenulově, jinak se vadný image nasadí.
 */
async function sqlite3Funguje() {
  let sqlite3;
  try {
    sqlite3 = createRequire(import.meta.url)('sqlite3');
  } catch (err) {
    const zprava = String(err?.message || err).split('\n')[0];
    const chybi = err?.code === 'MODULE_NOT_FOUND' && /sqlite3/.test(zprava);
    return { stav: chybi ? 'chybi' : 'vada', detail: zprava };
  }

  if (typeof sqlite3?.Database !== 'function') {
    return { stav: 'vada', detail: 'modul se načetl, ale sqlite3.Database chybí' };
  }

  // Načtení binárky je hlavní past, ale samo o sobě nedokazuje, že umí
  // vykonat dotaz. Databáze je v paměti, takže se nic nezapisuje na disk
  // ani do ledgeru.
  return await new Promise((resolve) => {
    const db = new sqlite3.Database(':memory:');
    db.run('CREATE TABLE kontrola (a INTEGER)', (err) => {
      db.close();
      resolve(
        err
          ? { stav: 'vada', detail: String(err.message || err).split('\n')[0] }
          : { stav: 'ok', detail: sqlite3.VERSION || 'verze neuvedena' }
      );
    });
  });
}

const openssl = process.versions.openssl;
const verze = parseOpenSsl(openssl);

console.log(`Node:    ${process.version}`);
console.log(`OpenSSL: ${openssl}`);
console.log('');

let selhani = 0;

if (!verze) {
  console.error(`CHYBA: verzi OpenSSL „${openssl}" se nepodařilo přečíst.`);
  selhani++;
} else if (!novejsiNeboStejne(verze, MIN_OPENSSL)) {
  console.error(
    `CHYBA: tls-audit.js vyžaduje OpenSSL ${MIN_OPENSSL.join('.')}+, ` +
      `tohle prostředí má ${openssl}.`
  );
  console.error(
    'Sondy na sady šifer a hybridní post-kvantovou výměnu klíčů by na něm ' +
      'vracely neprůkazné výsledky, aniž by bylo poznat, že za to může ' +
      'prostředí a ne měřený web.'
  );
  selhani++;
}

const sqlite = await sqlite3Funguje();
if (sqlite.stav === 'ok') {
  console.log(`sqlite3: nativní binárka se načetla a vykonala dotaz (SQLite ${sqlite.detail})`);
} else if (sqlite.stav === 'chybi') {
  console.log(`sqlite3: UPOZORNĚNÍ — balíček není nainstalovaný (${sqlite.detail}).`);
  console.log('         Spusť `npm ci`. Kontrola binárky tím zůstala neprovedená.');
} else {
  console.error(`CHYBA: nativní binárka sqlite3 nefunguje — ${sqlite.detail}`);
  console.error(
    'Nejčastější příčina je base image se starší glibc, než na jaké je ' +
      'prebuild postavený. Řešení je sladit tag image s požadavkem ' +
      'sqlite3, ne balíček odinstalovat.'
  );
  selhani++;
}
console.log('');

console.log('Sondy na sady šifer:');
const mrtve = [];
for (const probe of CIPHER_PROBES) {
  const stav = sondaDostupna(probe.ciphers);
  if (stav.ok) {
    console.log(`  dostupná   ${probe.key}`);
  } else {
    console.log(`  NEDOSTUPNÁ ${probe.key} — ${stav.reason}`);
    mrtve.push(probe.key);
  }
}

console.log('');
const pqc = (() => {
  try {
    tls.createSecureContext({ groups: PQC_GROUP });
    return true;
  } catch {
    return false;
  }
})();
console.log(`Skupina ${PQC_GROUP}: ${pqc ? 'dostupná' : 'NEDOSTUPNÁ'}`);

if (mrtve.length > 0) {
  console.log('');
  console.log('─'.repeat(64));
  console.log(`UPOZORNĚNÍ: ${mrtve.length} z ${CIPHER_PROBES.length} sond na tomhle`);
  console.log(`buildu nelze sestavit: ${mrtve.join(', ')}.`);
  console.log('');
  console.log('Sken je nenabídne, takže u nich nikdy nevznikne měření —');
  console.log('ani kladné, ani záporné.');
  console.log('');
  console.log('Report je uvádí jako NEZMĚŘITELNÉ naším prostředím a do');
  console.log('verdiktu je nepočítá, takže kladný výsledek může stát na');
  console.log('zbývajících sondách. Kolik jich bylo, u výsledku uvádí.');
  console.log('');
  console.log('Není to tedy vada, jen omezení rozsahu měření. Kdyby přestala');
  console.log('být dostupná i některá další sonda, stálo by za to zvážit');
  console.log('build OpenSSL, který slabé sady ještě obsahuje.');
  console.log('─'.repeat(64));
}

process.exit(selhani > 0 ? 1 : 0);
