const encoder = new TextEncoder();
const decoder = new TextDecoder();

function json(data, status, extra) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }, extra || {})
  });
}

function toBase64Url(bytes) {
  let binary = "";
  const array = new Uint8Array(bytes);
  for (let i = 0; i < array.length; i++) binary += String.fromCharCode(array[i]);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function fromBase64Url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function signature(payload, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return toBase64Url(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
}

async function createSession(role, env) {
  const payload = toBase64Url(encoder.encode(JSON.stringify({
    role: role,
    expires: Date.now() + 8 * 60 * 60 * 1000
  })));
  return payload + "." + await signature(payload, env.SESSION_SECRET);
}

async function readSession(request, env) {
  try {
    if (!env.SESSION_SECRET) return null;
    const cookieHeader = request.headers.get("Cookie") || "";
    const match = cookieHeader.match(/(?:^|;\s*)anjoman_session=([^;]+)/);
    if (!match) return null;
    const parts = match[1].split(".");
    if (parts.length !== 2) return null;

    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(env.SESSION_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64Url(parts[1]),
      encoder.encode(parts[0])
    );
    if (!valid) return null;

    const session = JSON.parse(decoder.decode(fromBase64Url(parts[0])));
    if (!["admin", "visitor"].includes(session.role) || session.expires < Date.now()) return null;
    return session;
  } catch (_) {
    return null;
  }
}

function equalSecret(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function cookieHeader(token) {
  return "anjoman_session=" + token + "; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800";
}

function clearCookieHeader() {
  return "anjoman_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0";
}

function isSameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch (_) {
    return false;
  }
}

const defaultSite = {
  title: "انجمن نجوم دبیرستان شهید بهشتی ۲",
  subtitle: "سفری از زمین تا بی‌نهایت جهان",
  homeTitle: "به دنیای شگفت‌انگیز نجوم خوش آمدید!",
  homeText: "اینجا پنجره‌ای به سوی سیاره‌ها، ستاره‌ها و کهکشان‌های دوردست است. با هم آسمان را بهتر می‌شناسیم.",
  customSections: []
};

async function requireSession(request, env) {
  const session = await readSession(request, env);
  if (!session) return { response: json({ error: "برای دیدن این بخش، ابتدا وارد سایت شوید." }, 401) };
  return { session: session };
}

async function getSite(env) {
  const saved = await env.FILES_KV.get("site:content", "json");
  if (!saved || typeof saved !== "object") return defaultSite;
  return Object.assign({}, defaultSite, saved);
}

async function listFiles(env) {
  const listed = await env.FILES_KV.list({ prefix: "meta:", limit: 200 });
  const result = await Promise.all(listed.keys.map(function (key) {
    return env.FILES_KV.get(key.name, "json");
  }));
  return result.filter(Boolean).sort(function (a, b) {
    return String(b.createdAt).localeCompare(String(a.createdAt));
  });
}

function safeFilename(name) {
  return String(name || "file").replace(/[\\/\r\n]/g, "_").slice(0, 180);
}

function fileExtension(name) {
  const clean = String(name || "").toLowerCase().split(/[?#]/)[0];
  const dot = clean.lastIndexOf(".");
  return dot >= 0 ? clean.slice(dot) : "";
}

function normalizeUploadMime(kind, mime, name) {
  const value = String(mime || "").toLowerCase().split(";")[0].trim();
  const ext = fileExtension(name);
  const byExtension = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".pdf": "application/pdf",
    ".txt": "text/plain",
    ".zip": "application/zip",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".epub": "application/epub+zip",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".mp4": "video/mp4",
    ".webm": "video/webm"
  };

  if (!value || ["application/octet-stream", "binary/octet-stream", "application/x-zip-compressed"].includes(value)) {
    return byExtension[ext] || value || "application/octet-stream";
  }
  return value === "application/x-zip-compressed" ? "application/zip" : value;
}

function allowedUpload(kind, mime, size, name) {
  const limits = {
    logo: 5 * 1024 * 1024,
    gallery: 8 * 1024 * 1024,
    photogallery: 8 * 1024 * 1024,
    library: 24 * 1024 * 1024,
    music: 15 * 1024 * 1024,
    cosmicframe: 18 * 1024 * 1024
  };
  const rules = {
    logo: {
      extensions: [".jpg", ".jpeg", ".png", ".webp"],
      types: ["image/jpeg", "image/png", "image/webp"]
    },
    gallery: {
      extensions: [".jpg", ".jpeg", ".png", ".webp", ".gif"],
      types: ["image/jpeg", "image/png", "image/webp", "image/gif"]
    },
    photogallery: {
      extensions: [".jpg", ".jpeg", ".png", ".webp", ".gif"],
      types: ["image/jpeg", "image/png", "image/webp", "image/gif"]
    },
    library: {
      extensions: [".pdf", ".txt", ".zip", ".docx", ".pptx", ".xlsx", ".epub"],
      types: [
        "application/pdf",
        "text/plain",
        "application/zip",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/epub+zip"
      ]
    },
    music: {
      extensions: [".mp3", ".ogg", ".wav", ".m4a", ".aac"],
      types: ["audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/aac"]
    },
    cosmicframe: {
      extensions: [".mp4", ".webm"],
      types: ["video/mp4", "video/webm"]
    }
  };

  const rule = rules[kind];
  const extension = fileExtension(name);
  return Boolean(
    rule &&
    size > 0 &&
    size <= limits[kind] &&
    rule.extensions.includes(extension) &&
    rule.types.includes(mime)
  );
}

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/health" && method === "GET") {
    return json({
      ok: true,
      storageReady: Boolean(env.FILES_KV),
      adminPasswordReady: Boolean(env.ADMIN_PASSWORD),
      sessionSecretReady: Boolean(env.SESSION_SECRET),
      loginReady: Boolean(env.ADMIN_PASSWORD && env.SESSION_SECRET)
    });
  }

  if (path === "/api/me" && method === "GET") {
    const session = await readSession(request, env);
    return json({ loggedIn: Boolean(session), role: session ? session.role : null });
  }

  if (path === "/api/login" && method === "POST") {
    if (!isSameOrigin(request)) return json({ error: "درخواست از مبدأ نامعتبر پذیرفته نشد." }, 403);
    if (!env.FILES_KV) return json({ error: "فضای ذخیره‌سازی هنوز به سایت وصل نشده است." }, 503);
    if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) {
      return json({ error: "گذرواژهٔ مدیر یا کلید نشست هنوز در تنظیمات محرمانهٔ کلاودفلر ثبت نشده است." }, 503);
    }

    let body;
    try {
      body = await request.json();
    } catch (_) {
      return json({ error: "درخواست ورود نامعتبر است." }, 400);
    }

    const role = body.role;
    const password = String(body.password || "");
    if (role !== "admin" || !password || password.length > 200) {
      return json({ error: "نوع ورود یا گذرواژه معتبر نیست." }, 400);
    }

    // Keep login independent from KV so a slow storage lookup cannot stall authentication.
    const expected = env.ADMIN_PASSWORD;
    if (!equalSecret(password, expected)) {
      return json({ error: "گذرواژه درست نیست. دوباره تلاش کنید." }, 401);
    }

    const token = await createSession(role, env);
    return json({ ok: true, role: role }, 200, { "set-cookie": cookieHeader(token) });
  }

  if (path === "/api/logout" && method === "POST") {
    if (!isSameOrigin(request)) return json({ error: "درخواست از مبدأ نامعتبر پذیرفته نشد." }, 403);
    return json({ ok: true }, 200, { "set-cookie": clearCookieHeader() });
  }

  // Public read access: visitors can browse without an account.
  if (!env.FILES_KV && (path === "/api/content" || path === "/api/files" || path.indexOf("/api/files/") === 0)) {
    return json({ error: "فضای ذخیره‌سازی هنوز به سایت وصل نشده است." }, 503);
  }

  if (path.indexOf("/api/files/") === 0 && method === "GET") {
    const id = path.slice("/api/files/".length);
    if (!/^[a-f0-9-]{36}$/i.test(id)) return json({ error: "شناسهٔ فایل نامعتبر است." }, 400);
    const meta = await env.FILES_KV.get("meta:" + id, "json");
    if (!meta) return json({ error: "فایل پیدا نشد." }, 404);
    const data = await env.FILES_KV.get("file:" + id, "arrayBuffer");
    if (!data) return json({ error: "محتوای فایل پیدا نشد." }, 404);
    const inline = ["logo", "gallery", "music", "cosmicframe"].includes(meta.kind) ||
      (meta.kind === "library" && ["application/pdf", "text/plain"].includes(meta.type));
    const disposition = url.searchParams.get("download") === "1" || !inline ? "attachment" : "inline";
    return new Response(data, {
      headers: {
        "content-type": meta.type || "application/octet-stream",
        "content-length": String(meta.size),
        "content-disposition": disposition + "; filename*=UTF-8''" + encodeURIComponent(meta.name || meta.title || "file"),
        "x-content-type-options": "nosniff",
        "cache-control": "public, max-age=3600"
      }
    });
  }

  if (path === "/api/content" && method === "GET") {
    if (!env.FILES_KV) return json({ error: "فضای ذخیره‌سازی هنوز به سایت وصل نشده است." }, 503);
    return json(await getSite(env));
  }

  if (path === "/api/files" && method === "GET") {
    if (!env.FILES_KV) return json({ error: "فضای ذخیره‌سازی هنوز به سایت وصل نشده است." }, 503);
    return json(await listFiles(env));
  }

  const auth = await requireSession(request, env);
  if (auth.response) return auth.response;

  if (!env.FILES_KV) return json({ error: "اتصال فضای ذخیره‌سازی انجام نشده است." }, 503);

  if (path === "/api/content" && method === "POST") {
    if (!isSameOrigin(request)) return json({ error: "درخواست از مبدأ نامعتبر پذیرفته نشد." }, 403);
    if (auth.session.role !== "admin") return json({ error: "فقط مدیر می‌تواند مطالب سایت را تغییر دهد." }, 403);

    let body;
    try {
      const raw = await request.text();
      if (raw.length > 70000) return json({ error: "حجم متن ارسالی بیش از حد مجاز است." }, 413);
      body = JSON.parse(raw);
    } catch (_) {
      return json({ error: "متن ارسالی معتبر نیست." }, 400);
    }

    const source = body && typeof body === "object" ? body : {};
    const customSections = Array.isArray(source.customSections) ? source.customSections.slice(0, 20).map(function (item, index) {
      return {
        id: String(item.id || ("section-" + index)).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40),
        title: String(item.title || "بخش تازه").slice(0, 100),
        body: String(item.body || "").slice(0, 4000)
      };
    }) : [];

    const clean = {
      title: String(source.title || defaultSite.title).slice(0, 100),
      subtitle: String(source.subtitle || defaultSite.subtitle).slice(0, 180),
      homeTitle: String(source.homeTitle || defaultSite.homeTitle).slice(0, 140),
      homeText: String(source.homeText || defaultSite.homeText).slice(0, 3000),
      customSections: customSections
    };

    await env.FILES_KV.put("site:content", JSON.stringify(clean));
    return json({ ok: true, site: clean });
  }

  if (path === "/api/upload" && method === "POST") {
    if (!isSameOrigin(request)) return json({ error: "درخواست از مبدأ نامعتبر پذیرفته نشد." }, 403);
    if (auth.session.role !== "admin") return json({ error: "فقط مدیر اجازهٔ بارگذاری فایل دارد." }, 403);

    let form;
    try {
      form = await request.formData();
    } catch (_) {
      return json({ error: "فایل ارسالی قابل خواندن نیست." }, 400);
    }

    const file = form.get("file");
    const kind = String(form.get("kind") || "");
    if (!file || typeof file.arrayBuffer !== "function") return json({ error: "ابتدا یک فایل انتخاب کنید." }, 400);

    const mime = normalizeUploadMime(kind, file.type, file.name);
    if (!allowedUpload(kind, mime, file.size, file.name)) {
      return json({ error: "نوع یا حجم فایل برای این بخش مجاز نیست. سقف حجم بسته به بخش بین ۵ تا ۱۸ مگابایت است." }, 415);
    }

    const id = crypto.randomUUID();
    const meta = {
      id: id,
      kind: kind,
      title: String(form.get("title") || file.name || "فایل").slice(0, 180),
      description: String(form.get("description") || "").slice(0, 1000),
      name: safeFilename(file.name),
      type: mime,
      size: file.size,
      createdAt: new Date().toISOString()
    };

    // Use a bounded ArrayBuffer for KV compatibility with multipart File uploads.
    try {
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength !== file.size) {
        return json({ error: "دریافت فایل کامل نشد. دوباره بارگذاری کنید." }, 400);
      }
      await env.FILES_KV.put("file:" + id, bytes);
      try {
        await env.FILES_KV.put("meta:" + id, JSON.stringify(meta));
      } catch (error) {
        await env.FILES_KV.delete("file:" + id).catch(function () {});
        throw error;
      }
    } catch (error) {
      return json({ error: "ذخیرهٔ فایل در فضای کتابخانه انجام نشد. چند لحظه بعد دوباره تلاش کنید." }, 503);
    }
    return json({ ok: true, file: meta });
  }

  if (path.indexOf("/api/files/") === 0 && method === "DELETE") {
    if (!isSameOrigin(request)) return json({ error: "درخواست از مبدأ نامعتبر پذیرفته نشد." }, 403);
    if (auth.session.role !== "admin") return json({ error: "فقط مدیر اجازهٔ حذف فایل دارد." }, 403);
    const id = path.slice("/api/files/".length);
    if (!/^[a-f0-9-]{36}$/i.test(id)) return json({ error: "شناسهٔ فایل نامعتبر است." }, 400);
    await env.FILES_KV.delete("file:" + id);
    await env.FILES_KV.delete("meta:" + id);
    return json({ ok: true });
  }

  return json({ error: "مسیر موردنظر پیدا نشد." }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.indexOf("/api/") === 0) return await handleApi(request, env, url);
      if (!env.ASSETS) return new Response("اتصال فایل‌های سایت هنوز تنظیم نشده است.", { status: 503 });
      const assetResponse = await env.ASSETS.fetch(request);
      const contentType = assetResponse.headers.get("content-type") || "";
      if (contentType.includes("text/html") || url.pathname.endsWith(".js") || url.pathname.endsWith(".css")) {
        const headers = new Headers(assetResponse.headers);
        headers.set("cache-control", "no-store, no-cache, must-revalidate");
        headers.set("pragma", "no-cache");
        return new Response(assetResponse.body, {
          status: assetResponse.status,
          statusText: assetResponse.statusText,
          headers: headers
        });
      }
      return assetResponse;
    } catch (error) {
      return json({
        error: "خطای داخلی سامانه رخ داد. تنظیمات Worker و فضای ذخیره‌سازی را بررسی کنید."
      }, 500);
    }
  }
};
