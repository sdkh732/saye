// Supabase Edge Function: events-api
// Verifies Telegram WebApp initData HMAC-SHA256 and enforces admin-only writes.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-telegram-init-data, x-session-token",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
};

const CAT_COLORS: Record<string, string> = {
  event: "#3b82f6",
  meeting: "#8b5cf6",
  occasion: "#10b981",
  urgent: "#ef4444",
  notice: "#f59e0b",
  birthday: "#b5506e",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

async function hmacSha256(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const keyBytes = typeof key === "string" ? enc.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(data));
  return new Uint8Array(sig);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

interface TgUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}

async function verifyTelegramInitData(initData: string, botToken: string): Promise<TgUser | null> {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");

  const entries: string[] = [];
  for (const [k, v] of params.entries()) entries.push(`${k}=${v}`);
  entries.sort();
  const dataCheckString = entries.join("\n");

  const secretKey = await hmacSha256("WebAppData", botToken);
  const computed = toHex(await hmacSha256(secretKey, dataCheckString));
  if (!timingSafeEqual(computed, hash.toLowerCase())) return null;

  // Reject stale initData (> 24h)
  const authDate = Number(params.get("auth_date") || "0");
  if (!authDate || Math.floor(Date.now() / 1000) - authDate > 86400) return null;

  const userStr = params.get("user");
  if (!userStr) return null;
  try {
    return JSON.parse(userStr) as TgUser;
  } catch {
    return null;
  }
}

const VALID_MOODS = new Set(["happy", "calm", "inspired", "tired"]);

function escapeHtml(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function cleanSourceLink(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (/^https?:\/\/\S+$/i.test(s)) return s.slice(0, 400);
  return null;
}

async function notifyAdminsPending(db: ReturnType<typeof createClient>, botToken: string, ev: Record<string, unknown>) {
  if (!botToken) return;
  const { data: admins } = await db.from("admins").select("telegram_id");
  if (!admins || !admins.length) return;
  const linkLine = ev.source_link ? `\n🔗 <a href="${escapeHtml(String(ev.source_link))}">پیام مرتبط</a>` : "";
  const descLine = ev.description ? `\n📝 ${escapeHtml(String(ev.description))}` : "";
  const byLine = ev.submitted_by_name ? `\n👤 ارسال‌کننده: ${escapeHtml(String(ev.submitted_by_name))}` : "";
  const text =
    `📩 <b>درخواست رویداد جدید (#${ev.id})</b>\n\n` +
    `<b>${escapeHtml(String(ev.title))}</b>\n` +
    `📆 تاریخ: <code>${escapeHtml(String(ev.event_date))}</code>` +
    (ev.event_time ? ` — 🕒 ${String(ev.event_time).slice(0, 5)}` : "") +
    (ev.category === "birthday" ? `\n🎂 تولد (سالانه)` : "") +
    descLine + linkLine + byLine;

  const markup = {
    inline_keyboard: [[
      { text: "✅ تایید و انتشار", callback_data: `approve:${ev.id}` },
      { text: "❌ رد", callback_data: `reject:${ev.id}` },
    ]],
  };

  await Promise.allSettled(admins.map((a) =>
    fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: a.telegram_id,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        reply_markup: markup,
      }),
    })
  ));
}

function randomHex(bytesLen = 16): string {
  const arr = new Uint8Array(bytesLen);
  crypto.getRandomValues(arr);
  return toHex(arr);
}

function formatIdentity(u: TgUser): string {
  const base = [u.first_name, u.last_name].filter(Boolean).join(" ").trim() || "کاربر تلگرام";
  return u.username ? `${base} (@${u.username})` : `${base} (ID: ${u.id})`;
}

async function resolveUser(
  req: Request,
  db: ReturnType<typeof createClient>,
  botToken: string,
): Promise<TgUser | null> {
  const initData = req.headers.get("X-Telegram-Init-Data") || "";
  if (initData) {
    const tgUser = await verifyTelegramInitData(initData, botToken);
    if (tgUser) return tgUser;
  }
  const sessionToken = (req.headers.get("X-Session-Token") || "").trim();
  if (sessionToken && sessionToken.length >= 24) {
    const { data: sess } = await db
      .from("login_sessions")
      .select("telegram_id, username, display_name, status")
      .eq("session_token", sessionToken)
      .eq("status", "verified")
      .maybeSingle();
    if (sess && sess.telegram_id) {
      return {
        id: Number(sess.telegram_id),
        username: sess.username ?? undefined,
        first_name: sess.display_name ?? "کاربر",
      };
    }
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN") || "";
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "";
  const db = createClient(supabaseUrl, serviceKey);

  // ---------- BOT LOGIN STEP 1: START ONE-TIME LOGIN TOKEN ----------
  if (req.method === "POST" && action === "auth_start") {
    const token = randomHex(12);
    const { error } = await db.from("login_sessions").insert({ token, status: "pending" });
    if (error) return json({ error: error.message }, 500);
    return json({
      token,
      botUrl: `https://t.me/Stalendar_bot?start=login_${token}`,
    }, 201);
  }

  // ---------- BOT LOGIN STEP 2: POLL FOR VERIFICATION ----------
  if (req.method === "GET" && action === "auth_check") {
    const token = (url.searchParams.get("token") || "").trim();
    if (!token || token.length < 16) return json({ error: "Invalid token" }, 400);
    const { data: sess } = await db
      .from("login_sessions")
      .select("token, status, session_token, telegram_id, username, display_name, created_at")
      .eq("token", token)
      .maybeSingle();
    if (!sess) return json({ status: "not_found" }, 404);
    if (sess.status !== "verified" || !sess.session_token) {
      return json({ status: sess.status });
    }
    const { data: admin } = await db
      .from("admins")
      .select("role")
      .eq("telegram_id", sess.telegram_id)
      .maybeSingle();
    return json({
      status: "verified",
      sessionToken: sess.session_token,
      user: {
        id: Number(sess.telegram_id),
        username: sess.username ?? "",
        first_name: sess.display_name ?? "کاربر",
      },
      isAdmin: Boolean(admin),
      role: admin?.role ?? null,
    });
  }

  // ---------- REQUIRE VERIFIED TELEGRAM IDENTITY FOR ALL INTERACTIVE ACTIONS ----------
  const user = await resolveUser(req, db, botToken);
  if (!user) {
    return json({ error: "Unauthorized: Telegram login required" }, 401);
  }

  // ---------- PUBLIC (LOGGED-IN) COLLECTIVE MOOD VOTE ----------
  if (req.method === "POST" && action === "mood") {
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    const eventDate = String(body.event_date ?? "").trim();
    const mood = String(body.mood ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return json({ error: "Invalid event_date" }, 400);
    if (!VALID_MOODS.has(mood)) return json({ error: "Invalid mood" }, 400);

    // Strictly keyed to verified Telegram user ID
    const voterId = `tg:${user.id}`;
    const { error: upErr } = await db
      .from("day_moods")
      .upsert({ event_date: eventDate, voter_id: voterId, mood, updated_at: new Date().toISOString() });
    if (upErr) return json({ error: upErr.message }, 500);

    const { data: rows } = await db.from("day_moods").select("mood").eq("event_date", eventDate);
    const counts: Record<string, number> = { happy: 0, calm: 0, inspired: 0, tired: 0 };
    for (const r of rows || []) {
      if (counts[r.mood] !== undefined) counts[r.mood]++;
    }
    return json({ ok: true, counts, total: (rows || []).length, mood });
  }

  // ---------- LOGGED-IN EVENT / BIRTHDAY REQUEST (pending until admin approves) ----------
  if (req.method === "POST" && action === "submit") {
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }

    const title = String(body.title ?? "").trim().slice(0, 140);
    const eventDate = String(body.event_date ?? "").trim();
    const rawTime = body.event_time ? String(body.event_time).trim() : null;
    const category = CAT_COLORS[String(body.category ?? "event")] ? String(body.category) : "event";
    const description = body.description ? String(body.description).trim().slice(0, 1000) : null;
    const sourceLink = cleanSourceLink(body.source_link);
    const isYearly = category === "birthday" ? true : Boolean(body.is_yearly);

    if (!title) return json({ error: "title is required" }, 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return json({ error: "event_date must be YYYY-MM-DD" }, 400);
    if (rawTime && !/^\d{2}:\d{2}(:\d{2})?$/.test(rawTime)) return json({ error: "invalid event_time" }, 400);

    const identity = formatIdentity(user);

    const { data, error } = await db
      .from("events")
      .insert({
        title,
        description,
        event_date: eventDate,
        event_time: rawTime ? (rawTime.length === 5 ? `${rawTime}:00` : rawTime) : null,
        category,
        color: CAT_COLORS[category],
        is_yearly: isYearly,
        status: "pending",
        source_link: sourceLink,
        submitted_by_tg_id: user.id,
        submitted_by_name: identity,
      })
      .select()
      .single();

    if (error || !data) return json({ error: error?.message || "Insert failed" }, 500);
    await notifyAdminsPending(db, botToken, data);
    return json({ ok: true, id: data.id, status: "pending" }, 201);
  }

  // ---------- LOGGED-IN USER: SUBMIT TINY SKETCH FOR ADMIN APPROVAL ----------
  if (req.method === "POST" && action === "sketch_submit") {
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    const eventDate = String(body.event_date ?? "").trim();
    const imageData = String(body.image_data ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return json({ error: "Invalid event_date" }, 400);
    const m = imageData.match(/^data:(image\/(?:webp|png|jpeg));base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return json({ error: "Invalid image data" }, 400);
    // Keep strictly lightweight (max ~50KB decoded)
    if (m[2].length > 70_000) return json({ error: "Sketch too large (keep under ~50KB)" }, 413);

    const identity = formatIdentity(user);
    const { data: sub, error } = await db
      .from("sketch_submissions")
      .insert({
        event_date: eventDate,
        image_data: imageData,
        status: "pending",
        submitted_by_tg_id: user.id,
        submitted_by_name: identity,
      })
      .select("id, event_date")
      .single();
    if (error || !sub) return json({ error: error?.message || "Insert failed" }, 500);

    // Send actual sketch image to all admins via Telegram sendPhoto
    const binStr = atob(m[2]);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    const sizeKb = (bytes.length / 1024).toFixed(1);
    const ext = m[1].split("/")[1] || "webp";
    const { data: admins } = await db.from("admins").select("telegram_id");
    if (botToken && admins && admins.length) {
      const caption =
        `🎨 <b>درخواست نقاشی روز (#${sub.id})</b>\n\n` +
        `📆 تاریخ: <code>${escapeHtml(eventDate)}</code>\n` +
        `📦 حجم: <code>${sizeKb} KB</code>\n` +
        `👤 ارسال‌کننده: ${escapeHtml(identity)}`;
      const markup = JSON.stringify({
        inline_keyboard: [[
          { text: "✅ تایید و انتشار", callback_data: `sk_approve:${sub.id}` },
          { text: "❌ رد", callback_data: `sk_reject:${sub.id}` },
        ]],
      });
      await Promise.allSettled(admins.map((a) => {
        const fd = new FormData();
        fd.append("chat_id", String(a.telegram_id));
        fd.append("caption", caption);
        fd.append("parse_mode", "HTML");
        fd.append("reply_markup", markup);
        fd.append("photo", new Blob([bytes], { type: m[1] }), `sketch-${sub.id}.${ext}`);
        return fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, { method: "POST", body: fd });
      }));
    }

    return json({ ok: true, id: sub.id, size_kb: Number(sizeKb), status: "pending" }, 201);
  }

  const { data: admin } = await db
    .from("admins")
    .select("telegram_id, role, display_name")
    .eq("telegram_id", user.id)
    .maybeSingle();

  // Check current user identity & admin status
  if (req.method === "GET" && action === "me") {
    return json({
      isAdmin: Boolean(admin),
      role: admin?.role ?? null,
      user: {
        id: user.id,
        username: user.username ?? "",
        first_name: user.first_name ?? "",
      },
    });
  }

  // All write endpoints require admin role
  if (!admin) {
    return json({ error: "Forbidden: admin access required" }, 403);
  }

  const displayName = admin.display_name || user.first_name || user.username || "Admin";

  // ---------- ADMIN: SAVE OFFICIAL SHARED DAY SKETCH ----------
  if (req.method === "POST" && action === "sketch") {
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    const eventDate = String(body.event_date ?? "").trim();
    const imageData = String(body.image_data ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return json({ error: "Invalid event_date" }, 400);
    if (!imageData.startsWith("data:image/")) return json({ error: "Invalid image data" }, 400);
    if (imageData.length > 150_000) return json({ error: "Sketch too large (max ~110KB)" }, 413);

    const { error } = await db.from("day_sketches").upsert({
      event_date: eventDate,
      image_data: imageData,
      updated_by_tg_id: user.id,
      updated_by_name: displayName,
      updated_at: new Date().toISOString(),
    });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, event_date: eventDate });
  }

  // ---------- ADMIN: DELETE OFFICIAL SHARED DAY SKETCH ----------
  if (req.method === "DELETE" && action === "sketch") {
    const eventDate = (url.searchParams.get("date") || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return json({ error: "Invalid date" }, 400);
    const { error } = await db.from("day_sketches").delete().eq("event_date", eventDate);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // ---------- ADMIN: CREATE EVENT / BIRTHDAY ----------
  if (req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }

    const title = String(body.title ?? "").trim().slice(0, 140);
    const eventDate = String(body.event_date ?? "").trim();
    const rawTime = body.event_time ? String(body.event_time).trim() : null;
    const category = CAT_COLORS[String(body.category ?? "event")] ? String(body.category) : "event";
    const description = body.description ? String(body.description).trim().slice(0, 1000) : null;
    const sourceLink = cleanSourceLink(body.source_link);
    const isYearly = category === "birthday" ? true : Boolean(body.is_yearly);

    if (!title) return json({ error: "title is required" }, 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return json({ error: "event_date must be YYYY-MM-DD" }, 400);
    if (rawTime && !/^\d{2}:\d{2}(:\d{2})?$/.test(rawTime)) return json({ error: "invalid event_time" }, 400);

    const { data, error } = await db
      .from("events")
      .insert({
        title,
        description,
        event_date: eventDate,
        event_time: rawTime ? (rawTime.length === 5 ? `${rawTime}:00` : rawTime) : null,
        category,
        color: CAT_COLORS[category],
        is_yearly: isYearly,
        status: "approved",
        source_link: sourceLink,
        created_by_tg_id: user.id,
        created_by_name: displayName,
      })
      .select()
      .single();

    if (error) return json({ error: error.message }, 500);
    return json({ event: data }, 201);
  }

  if (req.method === "DELETE") {
    const id = Number(url.searchParams.get("id") || "0");
    if (!id) return json({ error: "id query param is required" }, 400);
    const { error } = await db.from("events").delete().eq("id", id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  return json({ error: "Method not allowed" }, 405);
});
