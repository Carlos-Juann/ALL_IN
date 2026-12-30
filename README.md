# ALL IN

Extensión para Waterfox (y Firefox) que muestra en una sola pestaña los recibidos de todas tus cuentas Gmail, con un color por cuenta, como «Todos los recibidos» de la app móvil de Gmail.

- Lista unificada, con la foto y el color de cada cuenta.
- Buscador en todas las cuentas a la vez.
- Marcar como leído y archivar por lote.
- Aro de color en el icono cuando hay correos sin leer.

## Instalar

Descarga el último `.xpi` de [`dist/`](dist/) e instálalo desde `about:addons` → engranaje → **Instalar complemento desde archivo**. Antes, en `about:config`, pon `xpinstall.signatures.required` en `false`.

Desde la versión 0.261224.3, Waterfox busca solo las versiones nuevas en [`updates.json`](updates.json).

## Publicar una versión

```
python3 build.py 0.aammdd[.N]
git add -A && git commit -m "Versión 0.aammdd" && git push
```

La extensión lee tus correos directamente desde Google en tu navegador. Este repositorio no contiene ningún dato de tus cuentas, y el ID de cliente de Google se guarda solo en tu navegador.

## Pruebas

Cada push y cada pull request ejecuta la CI (GitHub Actions): revisa la sintaxis, corre las pruebas de `tests/` y pasa `web-ext lint` sobre la extensión. Para correrlas en local: `node --test tests/*.test.js`.

Los cambios se hacen en una rama y llegan a `main` con un pull request cuando la CI está en verde. Publicar en `main` es lo que actualiza Waterfox.
