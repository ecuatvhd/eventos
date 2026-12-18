# HLS Scraper

Servicio Node.js que busca enlaces HLS (.m3u8) que estén visibles en el HTML de páginas públicas y autorizadas.

> No convierte una página PHP en vídeo, no descifra DRM, no inicia sesión ni evita protecciones. Si el proveedor no expone un manifiesto HLS accesible, la API informará que no encontró uno.

## Ejecutar localmente

```bash
cd hls-scraper
npm install
cp .env.example .env
npm start
```

Servidor: `http://localhost:3000`

## Probar

```bash
curl -X POST http://localhost:3000/api/extract \
  -H "Content-Type: application/json" \
  -d '{"url":"https://ejemplo.com/pagina-publica"}'
```

Si configuraste `API_KEY`, agrega el encabezado `x-api-key`.

## Desplegar

Este repositorio guarda el código; GitHub Pages no ejecuta Node.js. Para activar la API, despliega este servicio en Render u otro host Node.js. En Render puedes conectar este repositorio y configurar el directorio raíz como `hls-scraper`; el archivo `render.yaml` contiene la configuración.

Después del despliegue, la API será:

`https://TU-SERVICIO.onrender.com/api/extract`

Petición JSON: `{"url":"URL_DE_LA_PAGINA" }`

Respuesta de ejemplo:

```json
{
  "ok": true,
  "found": true,
  "count": 1,
  "streams": ["https://cdn-ejemplo.net/directo/index.m3u8"]
}
```

Configura `ALLOWED_HOSTS` con los dominios de los proveedores que tienes autorización para consultar. No publiques una clave API en el JavaScript de tu página web.
