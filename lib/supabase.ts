import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { normalizeCode } from "./normalize";
import type { OrderLocation } from "../types/lookup";

const envSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SUPABASE_ORDER_TRACKING_OUTPUT_TABLE: z.string().trim().min(1).default("order_tracking_output"),
  SUPABASE_ORDER_TRACKING_NEW_WARD_TABLE: z.string().trim().min(1).default("order_tracking_new_ward"),
  SUPABASE_WARD_UPLOADS_TABLE: z.string().trim().min(1).default("ward_uploads"),
  SUPABASE_PICKUP_ASSIGNMENTS_TABLE: z.string().trim().min(1).default("pickup_assignments"),
  SUPABASE_CACHE_TTL_MS: z.coerce.number().int().positive().optional(),
});

type CachedOrder = {
  expiresAt: number;
  order: OrderLocation | null;
};

let cachedOrder: CachedOrder | null = null;

function getSupabaseConfig() {
  const parsed = envSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_ORDER_TRACKING_OUTPUT_TABLE: process.env.SUPABASE_ORDER_TRACKING_OUTPUT_TABLE,
    SUPABASE_ORDER_TRACKING_NEW_WARD_TABLE: process.env.SUPABASE_ORDER_TRACKING_NEW_WARD_TABLE,
    SUPABASE_WARD_UPLOADS_TABLE: process.env.SUPABASE_WARD_UPLOADS_TABLE,
    SUPABASE_PICKUP_ASSIGNMENTS_TABLE: process.env.SUPABASE_PICKUP_ASSIGNMENTS_TABLE,
    SUPABASE_CACHE_TTL_MS: process.env.SUPABASE_CACHE_TTL_MS,
  });

  if (!parsed.success) {
    const missingFields = parsed.error.issues
      .map((issue) => issue.path.join("."))
      .filter(Boolean)
      .join(", ");

    throw new Error(
      `Thiếu hoặc sai biến môi trường Supabase: ${missingFields}. Kiểm tra Environment Variables trên Vercel hoặc .env.local.`
    );
  }

  return {
    ...parsed.data,
    SUPABASE_CACHE_TTL_MS: parsed.data.SUPABASE_CACHE_TTL_MS ?? 10000,
  };
}

export function getSupabaseServerClient(): SupabaseClient {
  const config = getSupabaseConfig();

  return createClient(config.NEXT_PUBLIC_SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

function mapSupabaseRowToOrderLocation(row: Record<string, unknown> | null | undefined): OrderLocation | null {
  if (!row) {
    return null;
  }

  const code = normalizeCode(String(row.order_id ?? row.code ?? ""));

  if (!code) {
    return null;
  }

  return {
    code,
    zone: typeof row.coverage_zone === "string" ? row.coverage_zone : typeof row.zone === "string" ? row.zone : "",
    district: typeof row.recipient_district === "string" ? row.recipient_district : typeof row.district === "string" ? row.district : "",
    ward: typeof row.recipient_ward === "string" ? row.recipient_ward : typeof row.ward === "string" ? row.ward : "",
    city: typeof row.recipient_city === "string" ? row.recipient_city : typeof row.city === "string" ? row.city : "",
    area: typeof row.order_type === "string" ? row.order_type : typeof row.area === "string" ? row.area : "",
    note:
      typeof row.recipient_address === "string"
        ? row.recipient_address
        : typeof row.note === "string"
          ? row.note
          : typeof row.status === "string"
            ? row.status
            : "",
  };
}

export async function upsertOrderLocation(order: OrderLocation): Promise<OrderLocation> {
  const config = getSupabaseConfig();
  const normalizedOrder: OrderLocation = {
    code: normalizeCode(order.code),
    zone: order.zone ?? "",
    district: order.district ?? "",
    ward: order.ward ?? "",
    city: order.city ?? "",
    area: order.area ?? "",
    note: order.note ?? order.area ?? "",
  };

  const { error } = await getSupabaseServerClient()
    .from(config.SUPABASE_ORDER_TRACKING_OUTPUT_TABLE)
    .upsert(
      [
        {
          order_id: normalizedOrder.code,
          coverage_zone: normalizedOrder.zone,
          recipient_city: normalizedOrder.city,
          recipient_district: normalizedOrder.district,
          recipient_ward: normalizedOrder.ward,
          recipient_address: normalizedOrder.note,
          status: "active",
          order_type: normalizedOrder.area,
        },
      ],
      { onConflict: "order_id", ignoreDuplicates: false }
    );

  if (error) {
    throw new Error(`Không thể lưu dữ liệu vào Supabase: ${error.message}`);
  }

  cachedOrder = {
    expiresAt: Date.now() + config.SUPABASE_CACHE_TTL_MS,
    order: normalizedOrder,
  };

  return normalizedOrder;
}

async function findByTable(tableName: string, orderId: string): Promise<OrderLocation | null> {
  const { data, error } = await getSupabaseServerClient()
    .from(tableName)
    .select(
      "order_id, coverage_zone, recipient_city, recipient_district, recipient_ward, recipient_address, status, order_type"
    )
    .eq("order_id", orderId)
    .maybeSingle();

  if (error) {
    throw new Error(`Không thể truy vấn ${tableName}: ${error.message}`);
  }

  return mapSupabaseRowToOrderLocation(data);
}

export async function findOrderByCode(code: string): Promise<OrderLocation | null> {
  const normalizedCode = normalizeCode(code);

  if (!normalizedCode) {
    return null;
  }

  const config = getSupabaseConfig();
  const now = Date.now();

  if (cachedOrder && cachedOrder.expiresAt > now && cachedOrder.order?.code === normalizedCode) {
    return cachedOrder.order;
  }

  const tablesToSearch = [
    config.SUPABASE_ORDER_TRACKING_OUTPUT_TABLE,
    config.SUPABASE_ORDER_TRACKING_NEW_WARD_TABLE,
  ];

  for (const tableName of tablesToSearch) {
    const order = await findByTable(tableName, normalizedCode);
    if (order) {
      cachedOrder = {
        expiresAt: now + config.SUPABASE_CACHE_TTL_MS,
        order,
      };
      return order;
    }
  }

  cachedOrder = {
    expiresAt: now + config.SUPABASE_CACHE_TTL_MS,
    order: null,
  };

  return null;
}
