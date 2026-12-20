const enc = new TextEncoder();

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers
    }
  });

function encode(data) {
  let s = "";
  for (const b of data) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decode(data) {
  const s = atob(data.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}

async function makeToken(role, secret) {
  const payload = encode(enc.encode(JSON.stringify({
    role,
    exp: Date.now() + 8 * 60 * 60 * 1000
  })));

  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false, ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC", key, enc.encode(payload)
  );

  return payload + "." + encode(new Uint8Array(signature));
}

async function getSession(request, env) {
  try {
    const cookies = request.headers.get("Cookie") || "";
    const match = cookies.match(/anjoman_session=([^;]+)/);
    if (!match || !env.SESSION_SECRET) return null;

    const parts = match[1].split(".");
    if (parts.length !== 2) return null;

    const key = await crypto.subtle.importKey(
      "raw", enc.encode(env.SESSION_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false, ["verify"]
    );

    const valid = await crypto.subtle.verify(
      "HMAC", key, decode(parts[1]), enc.encode(parts[0])
    );

    if (!valid) return null;

    const session = JSON.parse(new TextDecoder().decode(decode(parts[0])));

    if (session.exp < Date.now()) return null;

    return session;
  } catch {
    return null;
  }
}

function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;

  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

function adminOnly(session) {
  return session?.role === "admin";
}

function cookie(token) {
  return `anjoman_session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800`;
}

const inlineTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "audio/mpeg",
  "audio/ogg",
  "audio/mp4"
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/api/health") {
        return json({ ok: true, message: "سامانه انجمن نجوم آماده است." });
      }

      if (path === "/api/login" && request.method === "POST") {
        if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) {
          return json({ error: "تنظیمات ورود مدیر هنوز انجام نشده است." }, 503);
        }

        const body = await request.json();
        let role = null;

        if (same(body.password, env.ADMIN_PASSWORD)) {
          role = "admin";
        } else if (
          env.VISITOR_PASSWORD &&
          same(body.password, env.VISITOR_PASSWORD)
        ) {
          role = "visitor";
        }

        if (!role) {
          return json({ error: "گذرواژه صحیح نیست." }, 401);
        }

        const token = await makeToken(role, env.SESSION_SECRET);

        return json(
          { ok: true, role },
          200,
          { "Set-Cookie": cookie(token) }
        );
      }

      if (path === "/api/logout" && request.method === "POST") {
        return json(
          { ok: true },
          200,
          { "Set-Cookie": "anjoman_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0" }
        );
      }

      const session = await getSession(request, env);

      if (path === "/api/me") {
        return json({
          loggedIn: !!session,
          role: session?.role || null
        });
      }

      if (env.VISITOR_PASSWORD && !session && path !== "/login.html") {
        if (path.startsWith("/api/")) {
          return json({ error: "ابتدا وا
            رد سایت شوید." }, 401);
        }

        if (!env.ASSETS) {
          return json({ error: "اتصال فایل‌های سایت تنظیم نشده است." }, 500);
        }

        return env.ASSETS.fetch(
          new Request(new URL("/login.html", request.url), request)
        );
      }

      if (path === "/admin.html" && !adminOnly(session)) {
        return new Response("دسترسی فقط برای مدیر مجاز است.", {
          status: 403
        });
      }

      if (path === "/api/content" && request.method === "GET") {
        if (!env.FILES_KV) {
          return json({ error: "فضای ذخیره‌سازی متصل نیست." }, 500);
        }

        const content = await env.FILES_KV.get("site:content");

        return json(content ? JSON.parse(content) : {
          title: "انجمن نجوم دبیرستان شهید بهشتی ۲",
          description: "سفری از زمین تا بی‌نهایت جهان",
          sections: []
        });
      }

      if (path === "/api/content" && request.method === "POST") {
        if (!adminOnly(session)) {
          return json({ error: "فقط مدیر اجازهٔ تغییر مطالب را دارد." }, 403);
        }

        const text = await request.text();

        if (text.length > 500000) {
          return json({ error: "حجم محتوا بیش از حد مجاز است." }, 413);
        }

        const content = JSON.parse(text);

        await env.FILES_KV.put("site:content", JSON.stringify(content));

        return json({ ok: true, message: "مطالب ذخیره شدند." });
      }

      if (path === "/api/files" && request.method === "GET") {
        const result = await env.FILES_KV.list({
          prefix: "meta:",
          limit: 1000
        });

        const files = await Promise.all(
          result.keys.map(key => env.FILES_KV.get(key.name, "json"))
        );

        return json(files.filter(Boolean));
      }

      if (path === "/api/upload" && request.method === "POST") {
        if (!adminOnly(session)) {
          return json({ error: "فقط مدیر اجازهٔ بارگذاری دارد." }, 403);
        }

        const form = await request.formData();
        const file = form.get("file");

        if (!file || typeof file.arrayBuffer !== "function") {
          return json({ error: "فایلی انتخاب نشده است." }, 400);
        }

        if (file.size > 18 * 1024 * 1024) {
          return json({ error: "حداکثر حجم هر فایل ۱۸ مگابایت است." }, 413);
        }

        const id = crypto.randomUUID();
        const type = file.type || "application/octet-stream";
        const name = String(file.name || "file")
          .replace(/[\\/\r\n]/g, "_");

        const metadata = {
          id,
          name,
          type,
          size: file.size,
          createdAt: new Date().toISOString()
        };

        await env.FILES_KV.put(
          "file:" + id,
          await file.arrayBuffer()
        );

        await env.FILES_KV.put(
          "meta:" + id,
          JSON.stringify(metadata)
        );

        return json({
          ok: true,
          file: metadata,
          url: "/api/files/" + id
        });
      }

      if (path.startsWith("/api/files/")) {
        const id = path.slice("/api/files/".length);

        if (!/^[a-f0-9-]{36}$/i.test(id)) {
          return json({ error: "شناسهٔ فایل نامعتبر است." }, 400);
        }

        const meta = await env.FILES_KV.get("meta:" + id, "json");

        if (!meta) {
          return json({ error: "فایل پیدا نشد." }, 404);
        }

        if (request.method === "GET") {
          const data = await env.FILES_KV.get(
            "file:" + id,
            "arrayBuffer"
          );

          if (!data) {
            return json({ error: "محتوای فایل موجود نیست." }, 404);
          }

          const disposition = inlineTypes.has(meta.type)
            ? "inline"
            : "attachment";

          return new Response(data, {
            headers: {
              "Content-Type": meta.type,
              "Content-Length": String(meta.size),
              "Content-Disposition":
                `${disposition}; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
              "X-Content-Type-Options": "nosniff"
            }
          });
          }

        if (request.method === "DELETE") {
          if (!adminOnly(session)) {
            return json({ error: "فقط مدیر اجازهٔ حذف دارد." }, 403);
          }

          await env.FILES_KV.delete("file:" + id);
          await env.FILES_KV.delete("meta:" + id);

          return json({ ok: true });
        }
      }

      if (!env.ASSETS) {
        return json({ error: "فایل‌های ثابت سایت متصل نشده‌اند." }, 500);
      }

      return env.ASSETS.fetch(request);

    } catch (error) {
      return json({
        error: "خطای داخلی سامانه.",
        details: String(error.message || error)
      }, 500);
    }
  }
}; 
