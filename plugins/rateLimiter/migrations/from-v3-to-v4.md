# rateLimiter · da v3 a v4 — si dichiara quanti proxy ci sono davanti

## Cosa cambia

Una chiave nuova in `custom`:

```json5
custom: {
  // ...
  trustedProxyCount: 1,
}
```

Conta solo con `trustProxy: true`.

## Perché

Ogni proxy aggiunge **in fondo** a `X-Forwarded-For` l'indirizzo da cui ha ricevuto la
richiesta. Il visitatore è quindi l'ultimo valore con un proxy, il penultimo con due. Il
plugin leggeva il **primo**, che può averlo scritto il visitatore stesso: cambiandolo a
ogni tentativo si provavano password senza limite, e si poteva far bloccare l'indirizzo di
un altro.

## Perché NON serve uno script

È una pura aggiunta: il boot la fa da sé e lascia intatti gli altri valori.

## Che cosa controllare

- **Un proxy solo**, che scrive `X-Forwarded-For` come nella guida: niente da fare.
- **Due proxy in fila** (per esempio un CDN davanti al tuo nginx): `trustedProxyCount: 2`.
  Con 1 tutti i visitatori avrebbero l'indirizzo del primo proxy.
- **Un proxy davanti e `trustProxy` spento**: accendilo, vedi
  [`docs/https.it.md`](../../../docs/https.it.md) → *Dopo aver messo il proxy*.

## Verifica

```bash
grep trustedProxyCount data/rateLimiter/pluginConfig.json5
```
