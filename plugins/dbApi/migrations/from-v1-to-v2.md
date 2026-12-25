<!-- ital8doc v1-1 · tipo: guide · lang: it · rev: 1 · ref -->
# dbApi — da `schemaVersion` 1 a 2

## Che cosa cambia

Nel `pluginConfig.json5` vivo compare il blocco `custom`, con i valori di default:
motore `sqlite`, journal `WAL`. Nient'altro.

## Perché

Fino alla `0.0.1-beta.12` il plugin era un segnaposto senza impostazioni. La
riscrittura (v3.68.0) ne ha introdotte, e sono tutte **aggiunte**: le fa il merge
additivo, senza uno script. Ciò che andava invece **tolto** lo toglie lo step
successivo → [`from-v2-to-v3.md`](./from-v2-to-v3.md).

## Come si applica

Automatica, insieme allo step successivo:

```bash
npm run cli -- migrate dbApi
```

## È ripetibile?

Sì: le chiavi già presenti non vengono toccate.
