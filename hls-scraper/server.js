import express from "express";
import * as cheerio from "cheerio";
import dns from "node:dns/promises";
import net from "node:net";

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "20kb" }));

const PORT = Number(process.env.PORT || 3000);
const API_KEY = process.env.API_KEY || "";
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS || "")
  .split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 12000;

function isPrivateIp(ip) {
  const version = net.isIP(ip);
  if (version === 4) {
    const p = ip.split(".").map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) || p[0] >= 224;
  }
  if (version === 6) {
    const s = ip.toLowerCase();
    return s === "::1" || s === "::" || s.startsWith("fc") ||
      s.startsWith("fd") || s.startsWith("fe80:") || s.startsWith("::ffff:127.");
  }
  return true;
}

async function validatePublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error("URL no válida."); }
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Solo se permiten URLs HTTP o HTTPS.");
  if (u.username || u.password) throw new Error("No se permiten credenciales dentro de la URL.");
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local"))
    throw new Error("Host local no permitido.");

  if (ALLOWED_HOSTS.length && !ALLOWED_HOSTS.some(h => host === h || host.endsWith("." + h)))
    throw new Error("El dominio no está en ALLOWED_HOSTS.");

  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map(x => x.address);
  if (!ips.length || ips.some(isPrivateIp)) throw new Error("El destino no parece ser una dirección pública.");
  return u;
}

async function fetchPage(rawUrl) {
  let current = rawUrl;
  for (let hop = 0; hop <= 4; hop++) {
    const u = await validatePublicUrl(current);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let response;
    try {
      response = await fetch(u, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; PublicHLSChecker/1.0)",
          "accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8"
        }
      });
    } finally {
      clearTimeout(timer);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) throw new Error("Redirección sin destino.");
      current = new URL(location, u).toString();
      continue;
    }
    if (!response.ok) throw new Error("La página respondió HTTP " + response.status + ".");
    const type = response.headers.get("content-type") || "";
    if (!/text\/html|application\/xhtml\+xml|text\/plain|application\/json/i.test(type))
      throw new Error("El enlace no parece ser una página HTML o texto.");
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > MAX_HTML_BYTES) throw new Error("La página supera el tamaño permitido.");
    const body = await response.text();
    if (Buffer.byteLength(body, "utf8") > MAX_HTML_BYTES) throw new Error("La página supera el tamaño permitido.");
    return { body, finalUrl: u.toString() };
  }
  throw new Error("Demasiadas redirecciones.");
}

function extractCandidates(html, baseUrl) {
  const found = new Set();
  const add = value => {
    if (!value || typeof value !== "string") return;
    let s = value.trim().replaceAll("\\/", "/").replaceAll("&amp;", "&");
    s = s.replace(/^['"`]+|['"`;,]+$/g, "");
    if (!/\.m3u8(?:$|[?#])/i.test(s)) return;
    try {
      const u = new URL(s, baseUrl);
      if (["http:", "https:"].includes(u.protocol)) found.add(u.toString());
    } catch {}
  };

  const $ = cheerio.load(html);
  $("source[src], video[src], a[href], iframe[src]").each((_, el) => {
    add($(el).attr("src"));
    add($(el).attr("href"));
  });

  const patterns = [
    /https?:\\?\/\\?\/[^\s"'<>\\]+?\.m3u8(?:\?[^\s"'<>\\]*)?/gi,
    /(?:src|file|source|hls|url|manifest)\s*[:=]\s*['"`]([^'"`]+\.m3u8(?:\?[^'"`]*)?)['"`]/gi,
    /['"`]([^'"`\s]+\.m3u8(?:\?[^'"`]*)?)['"`]/gi
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(html)) !== null) add(match[1] || match[0]);
  }
  return [...found].slice(0, 20);
}

app.get("/health", (_req, res) => res.json({ ok: true, service: "hls-scraper" }));

app.post("/api/extract", async (req, res) => {
  try {
    if (API_KEY && req.get("x-api-key") !== API_KEY)
      return res.status(401).json({ ok: false, error: "API key incorrecta." });

    const pageUrl = req.body?.url;
    if (typeof pageUrl !== "string" || pageUrl.length > 2048)
      return res.status(400).json({ ok: false, error: "Envía una URL válida en el campo url." });

    const { body, finalUrl } = await fetchPage(pageUrl);
    const candidates = extractCandidates(body, finalUrl);
    const safeCandidates = [];
    for (const candidate of candidates) {
      try { await validatePublicUrl(candidate); safeCandidates.push(candidate); }
      catch {}
    }

    return res.json({
      ok: true,
      page: finalUrl,
      found: safeCandidates.length > 0,
      count: safeCandidates.length,
      streams: safeCandidates,
      message: safeCandidates.length
        ? "Se encontraron enlaces HLS visibles en la página."
        : "No se encontró un .m3u8 público en el HTML recibido. Puede requerir JavaScript, autorización o un reproductor del proveedor."
    });
  } catch (error) {
    const message = error?.name === "AbortError" ? "Tiempo de espera agotado." : (error?.message || "Error al analizar la página.");
    res.status(400).json({ ok: false, error: message });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("HLS Scraper escuchando en puerto " + PORT);
});