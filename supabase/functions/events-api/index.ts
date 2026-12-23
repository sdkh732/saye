// Supabase Edge Function: events-api
// Verifies Telegram WebApp initData HMAC-SHA256 and enforces admin-only writes.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-telegram-init-data",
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN") || "";

  const initData = req.headers.get("X-Telegram-Init-Data") || "";
  const user = await verifyTelegramInitData(initData, botToken);
  if (!user) {
    return json({ error: "Unauthorized: invalid Telegram initData" }, 401);
  }

  const db = createClient(supabaseUrl, serviceKey);
  const { data: admin } = await db
    .from("admins")
    .select("telegram_id, role, display_name")
    .eq("telegram_id", user.id)
    .maybeSingle();

  const url = new URL(req.url);

  // Check admin status
  if (req.method === "GET" && url.searchParams.get("action") === "me") {
    return json({
      isAdmin: Boolean(admin),
      role: admin?.role ?? null,
      user: { id: user.id, first_name: user.first_name ?? "" },
    });
  }

  // All write endpoints require admin role
  if (!admin) {
    return json({ error: "Forbidden: admin access required" }, 403);
  }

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
    const isYearly = category === "birthday" ? true : Boolean(body.is_yearly);

    if (!title) return json({ error: "title is required" }, 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return json({ error: "event_date must be YYYY-MM-DD" }, 400);
    if (rawTime && !/^\d{2}:\d{2}(:\d{2})?$/.test(rawTime)) return json({ error: "invalid event_time" }, 400);

    const displayName = admin.display_name || user.first_name || user.username || "Admin";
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
