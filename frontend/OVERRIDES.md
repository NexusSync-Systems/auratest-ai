# Proč jsou ve `frontend/package.json` overrides

Stejný vzor jako v kořenovém `package.json`: verze problémových tranzitivních
balíčků se drží přes `overrides`, protože je jejich rodiče samy nezvednou.

## `@grpc/grpc-js`: `^1.14.7`

[GHSA-m9gg-hp2v-232j](https://github.com/advisories/GHSA-m9gg-hp2v-232j) — high,
zranitelné `<1.13.6`: `getAuthContext` může za jistých konfigurací vrátit
neověřené certifikáty jako ověřené.

**Od firebase 13.5.x tenhle override nic nevynucuje.** Dřív tu stálo, že
`@firebase/firestore` deklaruje `~1.9.0` a žádná verze firebase to nemění
(ověřovalo se u 12.19.0, 13.0.0 a 13.2.0). To přestalo platit: firestore 4.21.0,
který přichází s firebase 13.5.1, deklaruje rovnou `~1.14.7`. Čistá instalace
samotného `firebase@13.5.x` bez jakéhokoli override nainstaluje 1.14.7 a audit
je i tak čistý.

Override tedy nově leží **uvnitř** deklarovaného rozsahu, ne čtyři minory nad
ním. Nechává se tu jako spodní mez pro případ, že by některá budoucí verze
firebase rozsah zase snížila — ne proto, že by bez něj něco nefungovalo.

Že je to bezpečné, stojí dál na měření, ne na odhadu:

- **Kód `@grpc/grpc-js` v sestaveném bundlu není.** Grep přes chunky
  v `dist/assets/` vrací nulu pro `@grpc/grpc-js`, `proto-loader`,
  `ChannelCredentials` i `makeClientConstructor`. Jediné, co na řetězec
  `grpc` sedí, je název volby `grpcFlowControlWindow` ve validaci nastavení
  firestore — tedy identifikátor, ne gRPC transport. (Do firebase 12 nesedělo
  ani to, proto tu dřív stálo prostě „vrací nulu".)
- Firestore má zvlášť vstup pro Node (`dist/index.node.cjs.js`) a pro prohlížeč
  (`dist/index.esm.js`); vite bere ten druhý a ten jede přes WebChannel.
- Celá sada frontendových testů prochází beze změny (315/315).

Jinými slovy: ten balíček se v téhle aplikaci nikdy nenačte. Override je tu
proto, aby `npm audit` nehlásil nález, se kterým nejde nic jiného udělat —
ne proto, že by se opravovala živá díra v tom, co se servíruje.

## `brace-expansion`: `^1.1.22` a `js-yaml`: `^4.3.2`

Obojí jen vývojové, přes `eslint-plugin-jsx-a11y` → `eslint` → `@eslint/eslintrc`.
Opravy jsou uvnitř téhož majoru (zranitelné `<1.1.21`, resp. `>=4.0.0 <4.3.2`),
takže nejde o skok přes major jako v kořeni, kde je `brace-expansion` na 2.x.

CI je audituje s `--omit=dev`, takže tyhle dva job neblokují. Jsou tu proto,
že oprava nic nestála a `npm audit` ve `frontend/` je díky nim čistý i bez
přepínačů.
