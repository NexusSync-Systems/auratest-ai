# Verze musí odpovídat `playwright` v package.json — image nese předinstalované
# binárky prohlížečů pro svou verzi. Při nesouladu (image 1.44 vs balíček 1.60)
# končí běh chybou "Executable doesn't exist".
#
# PROČ `noble` A NE `jammy`
# `sqlite3` 6 se instaluje přes `prebuild-install -r napi || node-gyp rebuild`,
# tedy nejdřív stáhne hotovou binárku a teprve při neúspěchu kompiluje.
# Hotové binárky 6.0.x se staví na Ubuntu 24.04 a vyžadují GLIBC_2.38
# (a GLIBCXX_3.4.31). Ubuntu 22.04 má glibc 2.35, takže se binárka nenačte
# a běh skončí na `version 'GLIBC_2.38' not found`.
#
# Zrádné je, že `npm ci` přitom skončí nulou — prebuild se vybírá podle
# platformy a architektury, ne podle verze glibc. Chyba se proto neprojeví
# při sestavení image, ale až ve chvíli, kdy si aplikace o sqlite3 řekne.
# Noble je Ubuntu 24.04 (glibc 2.39), kde binárka sedí.
#
# Tohle hlídá `tests/playwright-verze.test.js`: dokud je sqlite3 na 6 a výš,
# nesmí tag končit na starší distribuci.
FROM mcr.microsoft.com/playwright:v1.66.1-noble AS builder

WORKDIR /app

# `npm ci` místo `npm install`: reprodukovatelný build podle lockfile.
COPY package.json package-lock.json* ./
RUN npm ci

COPY frontend/package.json frontend/package-lock.json* ./frontend/
RUN cd frontend && npm ci

COPY . .

# Konfigurace Firebase se do frontendu zapéká PŘI BUILDU (Vite nahrazuje
# `import.meta.env.*` konstantami). Bez těchhle ARG sáhne build po fallback
# hodnotách zadrátovaných ve frontend/src/lib/firebase.js, takže se nasazení
# mlčky připne na jeden konkrétní projekt a změna proměnné za běhu se nikde
# neprojeví.
#
# Nejde o tajemství — web config Firebase je veřejný z principu a chrání ho
# Firestore rules, ne utajení. Jde o to, aby bylo z konfigurace vidět, k jakému
# projektu se instalace váže.
ARG VITE_GOOGLE_SIGN_IN
ARG VITE_FIREBASE_PROJECT_ID
ARG VITE_FIREBASE_API_KEY
ARG VITE_FIREBASE_AUTH_DOMAIN
ARG VITE_FIREBASE_APP_ID
ARG VITE_FIREBASE_STORAGE_BUCKET
ARG VITE_FIREBASE_MESSAGING_SENDER_ID

# Z čeho je tahle instalace postavená.
#
# Po nasazení jinak nejde poznat, jestli to, co je vidět v prohlížeči,
# odpovídá repozitáři — a podle toho se rozhoduje, jestli nasadit znovu.
# Frontend si hodnoty zapéká při buildu, server je čte za běhu z ENV;
# rozdíl mezi nimi znamená, že prohlížeč drží starý bundle.
#
# Bez `--build-arg` zůstanou prázdné a aplikace poctivě napíše
# „verze neznámá" místo vymyšleného čísla.
ARG GIT_COMMIT
ARG BUILD_TIME
ENV VITE_GIT_COMMIT=$GIT_COMMIT
ENV VITE_BUILD_TIME=$BUILD_TIME

RUN cd frontend && npm run build

# ─────────────────────────────────────────────────────────────────────────────
# Runtime: bez devDependencies (jest, eslint, vitest, supertest, concurrently)
# a bez zdrojů frontendu.
# ─────────────────────────────────────────────────────────────────────────────
FROM mcr.microsoft.com/playwright:v1.66.1-noble

WORKDIR /app

ENV NODE_ENV=production

# Tytéž hodnoty i pro běžící server, aby šlo porovnat s frontendem.
ARG GIT_COMMIT
ARG BUILD_TIME
ENV GIT_COMMIT=$GIT_COMMIT
ENV BUILD_TIME=$BUILD_TIME

COPY --chown=ubuntu:ubuntu package.json package-lock.json* ./
RUN npm ci --omit=dev

# Aplikační kód a hotový build frontendu
COPY --chown=ubuntu:ubuntu --from=builder /app/frontend/dist ./frontend/dist
COPY --chown=ubuntu:ubuntu --from=builder /app/public ./public
COPY --chown=ubuntu:ubuntu --from=builder /app/bin ./bin
COPY --chown=ubuntu:ubuntu --from=builder /app/*.js ./
# Provozní skripty běží PROTI NASAZENÉ instalaci, takže musí být uvnitř
# image — jinak jsou příkazy v deploy/README.md slib, který skončí
# „Cannot find module".
#
# Kopíruje se vzor `*.mjs`, ne vyjmenované soubory. Původně tu stál jen
# `smoke-test.mjs` a při přidání `export-sample-report.mjs` se na to
# zapomnělo; chyba se ukázala až na serveru. Nový provozní skript se teď
# přibere sám.
#
# Celý adresář ne: jsou v něm i vývojové `commit-*.sh`, které v produkčním
# image nemají co dělat.
#
# Tohle jsou jediné způsoby, jak po nasazení ověřit věci, které jednotkové
# testy ověřit nedokážou: PQC sondu proti skutečnému serveru a SBOM
# z živých bundlů.
COPY --chown=ubuntu:ubuntu --from=builder /app/scripts/*.mjs ./scripts/

# Snímek IP rozsahů poskytovatelů cloudu.
#
# Bez něj sken spadne zpět na geolokační databázi, která u cloudových
# adres často neurčí nic — a rezidence u zákazníka na Azure nebo AWS
# vyjde trvale neprůkazně. `COPY` se nesmí rozbít, když soubor chybí,
# proto se kopíruje celý adresář; prázdný adresář je legitimní stav
# čerstvě naklonovaného repozitáře.
COPY --chown=ubuntu:ubuntu --from=builder /app/data ./data

# Verzi Node si tenhle image nediktuje sám — přebírá ji z base image
# Playwrightu (`ARG NODE_VERSION=24`). Při povýšení Playwrightu se tedy může
# tiše změnit i verze OpenSSL, na které stojí TLS sondy: slabé sady šifer
# z novějších buildů mizí a hybridní post-kvantová skupina ve starších
# neexistuje.
#
# Bez téhle kontroly by se to projevilo až tím, že by skeny u zákazníků
# začaly vracet „neprůkazné" bez zjevné příčiny. Radši ať spadne build.
RUN node scripts/check-runtime.mjs

# Bind mounty existujících instalací včetně klíče Firebase vlastní UID 1000.
# Obraz Playwright Noble ho přiřazuje uživateli ubuntu.
RUN chown ubuntu:ubuntu /app \
    && install -d -o ubuntu -g ubuntu screenshots videos generated-scripts ledger

ENV HOME=/home/ubuntu
USER ubuntu

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/api/auraguard/sdk.js').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# `node` přímo, ne přes npm: npm jako PID 1 nepředává SIGTERM, takže
# kontejner se nikdy neukončí korektně.
CMD ["node", "server.js"]
