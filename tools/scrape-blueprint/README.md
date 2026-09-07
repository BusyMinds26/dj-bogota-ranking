# scrape-blueprint

Scraper de landing pages que produce un blueprint replicable: outline de secciones, copy
íntegro, CTAs con estilos, formularios, media, tipografías, paleta, variables CSS,
scripts de tracking, assets descargados y capturas desktop/mobile.

## Uso (en tu máquina)

```bash
cd tools/scrape-blueprint
npm run setup          # instala playwright + chromium (una sola vez)
npm run scrape -- "https://www.monetise.com/offer-live?utm_source=YouTube&utm_medium=YouTube-SHS-Episodes&utm_campaign=YouTube-Organic&utm_content=YouTube-SHS-Episode02-QR&utm_term=YouTube-viewers&el=YouTube-SHS-Episode02-QR"
```

Salida en `tools/scrape-blueprint/output/<host>-<ruta>/`:

| Archivo | Qué es |
|---|---|
| `blueprint.md` | Blueprint legible: meta, tokens de diseño, secciones en orden con copy, CTAs, imágenes, formularios |
| `blueprint.json` | Lo mismo en JSON, para generar la réplica por código |
| `raw.html` | DOM completo ya renderizado (después del scroll, con lazy-load cargado) |
| `requests.json` | Todas las peticiones de red: scripts, píxeles, fuentes, imágenes |
| `assets/` | Imágenes, fuentes y CSS descargados |
| `desktop.png` / `mobile.png` | Capturas de página completa a 1440px y 390px |

Opcional: segundo argumento para elegir carpeta de salida. Variable `CHROMIUM_PATH`
para usar un Chromium ya instalado.

## Por qué no se ejecutó desde la sesión remota

El entorno remoto de Claude Code aplica una política de egress que bloquea
`monetise.com` (y también Wayback Machine, archive.ph y proxies de lectura).
El scraper se probó contra el `index.html` de este repo servido en local y funciona.
Para que corra desde una sesión remota hay que permitir el dominio en la
configuración de red del entorno: https://code.claude.com/docs/en/claude-code-on-the-web
