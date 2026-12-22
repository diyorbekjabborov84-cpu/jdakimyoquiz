// JDA Admin PWA Service Worker — xavfsiz, faqat statik ikonkalarni keshlaydi; API va auth hech qachon keshlanmaydi.
const CACHE_NAME = "jda-admin-static-v1";
const STATIC_ASSETS = [
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // API, auth va login so'rovlari har doim to'g'ridan-to'g'ri tarmoqdan o'tadi
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/login")) {
    return;
  }

  // Statik ilova ikonkalari uchun cache-first
  if (url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req))
    );
    return;
  }

  // Sahifa navigatsiyasi: tarmoqdan olish, internet uzilgan bo'lsa tushunarli oflayn xabar ko'rsatish
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(
        () =>
          new Response(
            `<!doctype html><html lang="uz"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Internet aloqasi yo'q — JDA Admin</title><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f5f7fb;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center}.card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px 24px;max-width:360px;box-shadow:0 10px 25px rgba(15,23,42,.08)}button{margin-top:16px;background:#4f46e5;color:#fff;border:0;border-radius:10px;padding:11px 20px;font-weight:600;font-size:15px;cursor:pointer}</style></head><body><div class="card"><h2 style="margin:0 0 8px">Internet aloqasi yo‘q</h2><p style="margin:0;color:#475569;font-size:14px">JDA Admin panelini ochish uchun internetni yoqib, qayta urinib ko‘ring.</p><button onclick="location.reload()">Qayta yuklash</button></div></body></html>`,
            { headers: { "Content-Type": "text/html; charset=utf-8" }, status: 503 }
          )
      )
    );
  }
});
