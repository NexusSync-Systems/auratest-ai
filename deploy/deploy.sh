#!/usr/bin/env bash
#
# Nasazení NexusSync Web Assurance na server. Idempotentní — dá se pouštět opakovaně.
#
#   ssh ubuntu@<ip>
#   cd ~/auratest-ai && bash deploy/deploy.sh
#
# Co dělá: ověří předpoklady, sestaví image, nastartuje a POČKÁ, až se
# aplikace ohlásí jako zdravá. Když se nerozjede, vypíše logy a skončí
# nenulovým kódem — mlčky „hotovo" u nefunkčního nasazení je horší než chyba.
#
set -euo pipefail
cd "$(dirname "$0")/.."

RED=$'\e[31m'; GREEN=$'\e[32m'; YELLOW=$'\e[33m'; RESET=$'\e[0m'
ok()   { echo "${GREEN}  ✔${RESET} $*"; }
warn() { echo "${YELLOW}  !${RESET} $*"; }
die()  { echo "${RED}  ✘${RESET} $*" >&2; exit 1; }

echo "▶ Kontrola předpokladů"

command -v docker >/dev/null || die "Docker není nainstalovaný."
docker compose version >/dev/null 2>&1 || die "Chybí plugin 'docker compose' (v2)."
ok "Docker je k dispozici"

# Bez tohohle běží každý docker příkaz přes sudo a compose si vyrobí
# root-owned soubory v bind mountech.
docker info >/dev/null 2>&1 || die "Uživatel nemá přístup k Docker daemonu. Spusť: sudo usermod -aG docker \$USER, pak se odhlas a přihlas."
ok "Uživatel má přístup k Docker daemonu"

[[ -f .env ]] || die "Chybí .env. Vyjdi z šablony: cp .env.example .env"
ok ".env existuje"

# Firebase Auth je jediný způsob přihlášení — bez klíče se nikdo nepřihlásí.
if [[ ! -f firebase-credentials.json ]]; then
    die "Chybí firebase-credentials.json. Bez něj neběží přihlášení ani ukládání výsledků."
fi
ok "firebase-credentials.json existuje"

# Omezení přístupu je podmínka nasazení, ne doporučení.
#
# Bez něj si účet založí kdokoli na internetu a spustí z tohoto serveru
# sken na libovolnou adresu. Server sám start odmítne, ale zjistit to až
# z restartující se kontejnerové smyčky je zbytečně pozdě.
if ! grep -qE "^(ALLOWED_EMAILS|ALLOWED_EMAIL_DOMAINS)=.+" .env; then
    if grep -qE "^ALLOW_ANY_EMAIL=true" .env; then
        warn "ALLOW_ANY_EMAIL=true — instalace je vědomě otevřená komukoli."
    else
        die "V .env chybí ALLOWED_EMAILS nebo ALLOWED_EMAIL_DOMAINS. Bez nich by účet mohl založit kdokoli."
    fi
fi
ok "Přístup je omezený"

# Servisní klíč Firebase má nad projektem plná práva. Po git clone nebo scp
# běžně vznikne s 0644, tedy čitelný pro každého uživatele stroje.
CRED_MODE="$(stat -c '%a' firebase-credentials.json 2>/dev/null || stat -f '%Lp' firebase-credentials.json)"
if [[ "$CRED_MODE" != "600" && "$CRED_MODE" != "400" ]]; then
    warn "firebase-credentials.json má práva ${CRED_MODE}, zužuji na 600."
    chmod 600 firebase-credentials.json
fi
ok "Práva servisního klíče: 600"

# Proměnné, bez kterých se aplikace chová špatně, ale nespadne — tedy ty,
# jejichž chybění se pozná až za provozu.
# Ukotvení bez odchozího kanálu skončí jen v logu kontejneru. To je lepší
# než nic (log se archivuje jinam než záznam), ale provozovatel o tom musí
# vědět — kopie uložená vedle záznamu důkazní hodnotu nemá.
if ! grep -qE "^(ANCHOR_SLACK_CHANNEL|SLACK_CHANNEL)=.+" .env; then
    warn "Kotva otisku nemá kam odcházet (ANCHOR_SLACK_CHANNEL ani SLACK_CHANNEL). Otisk zůstane jen v logu — uschovejte ho ručně, jinak nelze vyloučit useknutí konce řetězu."
fi

for var in ALLOWED_ORIGINS PUBLIC_BASE_URL; do
    if ! grep -qE "^${var}=.+" .env; then
        warn "${var} není v .env vyplněné — CORS a odkazy na artefakty nebudou fungovat správně."
    fi
done

# Architektura: image se musí shodovat se strojem.
ARCH="$(uname -m)"
case "$ARCH" in
    aarch64|arm64) PLATFORM="linux/arm64" ;;
    x86_64|amd64)  PLATFORM="linux/amd64" ;;
    *) die "Neznámá architektura: $ARCH" ;;
esac
ok "Architektura: $ARCH → $PLATFORM"

# Chromium potřebuje víc paměti, než se na první pohled zdá. Compose má
# mem_limit 2g; pod 4 GB RAM celkem to bude na hraně.
TOTAL_MB="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)"
if (( TOTAL_MB > 0 && TOTAL_MB < 4096 )); then
    warn "Stroj má jen ${TOTAL_MB} MB RAM. Playwright si na jeden běh vezme ~1–2 GB — čekej zabité kontejnery."
else
    ok "Paměť: ${TOTAL_MB} MB"
fi

# Volné místo.
#
# Tohle varování dřív posílalo rovnou na `cleanup-artifacts.sh` a znělo,
# jako by artefakty byly příčina. Nejsou. Naměřeno 2026-09-18 při 78 %
# zaplnění: artefakty 15 MB, build cache Dockeru 19,75 GB. Úklid artefaktů
# uvolnil 15 MB, `docker builder prune` 11 GB — disk spadl na 37 %.
#
# Každé sestavení image přidá vrstvy do build cache a ta se sama neuklízí.
# Při deseti nasazeních denně je to hlavní spotřebitel, a doporučení, které
# to neřekne, pošle člověka uklízet megabajty proti gigabajtovému problému.
#
# Varování proto ukáže SKUTEČNÉ rozdělení, ne domněnku. Když `docker system
# df` selže, řekne se to — dohadovat se nebude.
FREE_GB="$(df -BG --output=avail . 2>/dev/null | tail -1 | tr -dc '0-9' || echo 0)"
if (( FREE_GB > 0 && FREE_GB < 10 )); then
    warn "Volno jen ${FREE_GB} GB."
    if DF_OUT="$(docker system df 2>/dev/null)"; then
        echo "$DF_OUT" | sed 's/^/      /'
        echo "      Obvyklý viník je Build Cache — roste s každým sestavením"
        echo "      a sama se neuklízí. Uvolní ji:"
        echo "        docker builder prune -f       # jen nepoužívaná cache"
        echo "      Artefakty (screenshoty, videa) bývají řádově menší:"
        echo "        bash deploy/cleanup-artifacts.sh"
    else
        echo "      \`docker system df\` se nepodařilo spustit, takže co místo"
        echo "      zabírá, tenhle skript neví. Zkus:"
        echo "        docker system df && bash deploy/cleanup-artifacts.sh"
    fi
else
    ok "Volné místo: ${FREE_GB} GB"
fi

# Adresáře pro artefakty musí existovat a patřit uživateli z kontejneru.
#
# Kontejner běží jako `pwuser` (UID 1000), ne jako root — viz Dockerfile.
# Když adresáře předem neexistují, Docker je při bind mountu založí jako
# root:root a aplikace do nich nezapíše. Projeví se to až za běhu jako
# „EACCES: permission denied" u screenshotů a videí, tedy dávno po tom, co
# nasazení nahlásí úspěch.
echo
echo "▶ Adresáře pro artefakty a záznam auditů"
CONTAINER_UID=1000
for d in screenshots videos generated-scripts ledger; do
    mkdir -p "$d"
    OWNER="$(stat -c '%u' "$d" 2>/dev/null || echo '?')"
    if [[ "$OWNER" != "$CONTAINER_UID" ]]; then
        if sudo chown -R "${CONTAINER_UID}:${CONTAINER_UID}" "$d" 2>/dev/null; then
            ok "$d — vlastník opraven na UID ${CONTAINER_UID}"
        else
            warn "$d patří UID ${OWNER}, kontejner běží jako ${CONTAINER_UID}. Sprav ručně:
       sudo chown -R ${CONTAINER_UID}:${CONTAINER_UID} $d"
        fi
    else
        ok "$d"
    fi
done

echo
echo "▶ Sestavení image (${PLATFORM})"
# Verze nasazení se zapéká do image, aby šlo v UI poznat, co je vlastně
# nasazené. Bez toho se po nasazení nedalo rozhodnout, jestli chybějící
# část UI je nenasazený commit, nebo chyba v kódu.
#
# `git rev-parse` mimo repozitář selže — pak zůstane prázdno a aplikace
# poctivě napíše „verze neznámá" místo vymyšleného čísla.
GIT_COMMIT="$(git rev-parse HEAD 2>/dev/null || echo '')"
BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export GIT_COMMIT BUILD_TIME
if [[ -n "$GIT_COMMIT" ]]; then
    ok "Verze: ${GIT_COMMIT:0:7} (${BUILD_TIME})"
else
    warn "Commit se nepodarilo zjistit - aplikace ohlasi verze neznama."
fi

# --platform explicitně: kdyby se stavělo na jiné architektuře, vznikl by
# image, který na cíli poběží leda přes emulaci, případně vůbec.
DOCKER_DEFAULT_PLATFORM="$PLATFORM" docker compose build --pull
ok "Image sestaven"

echo
echo "▶ Start"
docker compose up -d
ok "Kontejner spuštěn"

echo
echo "▶ Čekání na zdravý stav (max 120 s)"
# Healthcheck v Dockerfile má start-period 20 s, takže hned po startu je stav
# "starting". Čeká se na "healthy", ne jen na běžící proces — kontejner může
# běžet a aplikace přitom být rozbitá.
CONTAINER="$(docker compose ps -q auratest-ai)"
[[ -n "$CONTAINER" ]] || die "Kontejner se nenastartoval. Podívej se na: docker compose logs"

for i in $(seq 1 40); do
    STATUS="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo unknown)"
    case "$STATUS" in
        healthy)
            ok "Aplikace je zdravá"
            break
            ;;
        unhealthy)
            echo
            echo "${RED}Aplikace se rozjela, ale healthcheck selhal. Posledních 40 řádků logu:${RESET}"
            docker compose logs --tail 40
            die "Nasazení selhalo."
            ;;
    esac
    sleep 3
    [[ $i -eq 40 ]] && { docker compose logs --tail 40; die "Aplikace se do 120 s neohlásila jako zdravá."; }
done

echo
echo "▶ Ověření konfigurace za běhu"

# Co instalace umí — hlavně jestli sedí očekávání ohledně LLM.
CAPS="$(docker compose exec -T auratest-ai node -e "
fetch('http://127.0.0.1:3001/api/capabilities')
  .then(r => r.json())
  .then(d => console.log(JSON.stringify(d)))
  .catch(e => { console.error(e.message); process.exit(1); })
" 2>/dev/null || echo '{}')"

if [[ "$CAPS" == *'"llmConfigured":false'* ]]; then
    ok "LLM vypnuté — dostupné jsou režimy monkey a smoke_test + všechny compliance skenery"
elif [[ "$CAPS" == *'"llmConfigured":true'* ]]; then
    ok "LLM nakonfigurované — dostupné jsou i AI režimy"
else
    warn "Endpoint /api/capabilities neodpověděl podle očekávání: ${CAPS}"
fi

# ── Caddyfile ────────────────────────────────────────────────────────────
#
# Caddy čte z /etc/caddy/Caddyfile, ne z repozitáře. Dokud se to nekontrolovalo,
# platilo: `git pull && deploy.sh` změnu v `deploy/Caddyfile` NENASADIL a
# nikdo se to nedozvěděl. Změna hlaviček nebo filtru logu tak zůstala ležet
# v gitu, zatímco server jel dál po staru.
#
# Skript to nekopíruje sám — je v něm zástupná doména, takže by přepis
# shodil web. Jen upozorní, když se obsah liší.
CADDY_LIVE=/etc/caddy/Caddyfile
if [[ -f "$CADDY_LIVE" ]]; then
    # POROVNÁNÍ MUSÍ JÍT UMLČET SPRÁVNÝM NASAZENÍM.
    #
    # Dřív se filtroval jen řádek začínající `auraguard.`, tedy samotný blok
    # webu. Jenže `auraguard.example.com` je v předloze i v KOMENTÁŘI na
    # řádku 9, uvnitř ukázkového `sed` příkazu — a instalační `sed` přepíše
    # i ten. Po správném nasazení se tak soubory navždy lišily o ten
    # komentář a varování hlásilo rozdíl pořád. Varování, které nejde
    # umlčet, se přestane číst; příště se v něm ztratí skutečná změna.
    #
    # Normalizuje se proto CELÝ hostname, ať je kdekoli na řádku. Ověřeno
    # oběma směry: po `sed` na jinou doménu kontrola projde, a změna
    # kterékoli direktivy se pořád nahlásí.
    NORM='s/auraguard\.[A-Za-z0-9.-]+/DOMENA/g'
    if ! diff -q \
        <(sed -E "$NORM" deploy/Caddyfile) \
        <(sed -E "$NORM" "$CADDY_LIVE") >/dev/null 2>&1; then
        warn "deploy/Caddyfile se liší od nasazeného /etc/caddy/Caddyfile."
        # Doména se ČTE z nasazeného souboru, nehádá se.
        #
        # Předchozí znění slibovalo, že „doménu si sed doplní podle .env" —
        # jenže žádná doména v .env není a v příkazu se tiskl zástupný
        # `VASE.DOMENA`. Slib, který skript neplní.
        LIVE_DOMAIN="$(grep -oE '^auraguard\.[A-Za-z0-9.-]+' "$CADDY_LIVE" | head -1 || true)"
        echo "        sudo cp deploy/Caddyfile $CADDY_LIVE"
        if [[ -n "$LIVE_DOMAIN" ]]; then
            echo "        sudo sed -i 's/auraguard.example.com/${LIVE_DOMAIN}/' $CADDY_LIVE"
        else
            echo "      (doménu se z nasazeného souboru vyčíst nepodařilo — doplň ji)"
            echo "        sudo sed -i 's/auraguard.example.com/VASE.DOMENA/' $CADDY_LIVE"
        fi
        echo "        sudo caddy validate --config $CADDY_LIVE && sudo systemctl reload caddy"
    else
        ok "Caddyfile odpovídá nasazenému"
    fi
fi

echo
echo "${GREEN}✔ Nasazeno.${RESET}"
echo
echo "Zbývá ověřit naostro (v sandboxu to nešlo — chybí DNS i prohlížeč):"
echo "  docker compose exec auratest-ai npx playwright install --dry-run"
echo "      → které prohlížeče jsou na téhle architektuře reálně k dispozici"
echo "  docker compose exec auratest-ai node scripts/smoke-test.mjs https://www.cloudflare.com"
echo "      → PQC sonda proti serveru, který hybridní skupinu umí"
echo
echo "  docker compose exec auratest-ai node scripts/verify-ledger.mjs"
echo "      → neporušenost záznamu auditů (D1–D3)"
echo "  docker compose exec auratest-ai node scripts/verify-case-file.mjs"
echo "      → vytiskne se spis do PDF (Chromium chybí v CI, jde ověřit jen tady)"
echo "  docker compose exec auratest-ai node scripts/anchor-ledger.mjs"
echo "      → ukotví otisk řetězu; VÝSTUP USCHOVEJTE MIMO TENTO SERVER"
echo
echo "Logy:    docker compose logs -f"
echo "Restart: docker compose restart"
