// ─── Scalp admin: /admin/scalp + /api/scalp-* (ไม่มี auth เหมือน /admin) ───

import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { supabase } from "../supabase.js";
import { reloadScalpEngine, scalpStatus } from "./engine.js";
import {
  SCALP_DEFAULTS,
  SCALP_FIELDS,
  scalpSettingsSchema,
  validateScalpSettings,
  type ScalpSettings,
} from "./settings.js";
import { SCALP_PRESETS } from "./presets.js";

const SCALP_HTML = new URL("../../public/scalp.html", import.meta.url);

export async function scalpRoutes(fastify: FastifyInstance) {
  fastify.get("/admin/scalp", async (_req, reply) => {
    const html = await readFile(SCALP_HTML, "utf8");
    return reply.type("text/html; charset=utf-8").send(html);
  });

  fastify.get<{ Params: { strategy: string } }>("/api/scalp-settings/:strategy", async (req) => {
    const { data, error } = await supabase
      .from("scalp_settings")
      .select("*")
      .eq("strategy_name", req.params.strategy)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return {
      settings: data ? { ...SCALP_DEFAULTS, ...data } : { strategy_name: req.params.strategy, ...SCALP_DEFAULTS },
      defaults: SCALP_DEFAULTS,
      fields: SCALP_FIELDS,
      presets: SCALP_PRESETS,
      exists: !!data,
    };
  });

  fastify.put<{ Params: { strategy: string }; Body: ScalpSettings }>(
    "/api/scalp-settings/:strategy",
    { schema: { body: scalpSettingsSchema } },
    async (req, reply) => {
      const strategy = req.params.strategy;
      const body = { ...req.body, news_times: req.body.news_times.map((t) => t.trim()).filter(Boolean) };

      const invalid = validateScalpSettings(body);
      if (invalid) return reply.code(400).send({ ok: false, error: invalid });

      const { data: strat } = await supabase.from("strategies").select("name").eq("name", strategy).maybeSingle();
      if (!strat) return reply.code(400).send({ ok: false, error: `ไม่พบ strategy "${strategy}" ในตาราง strategies` });

      const { data, error } = await supabase
        .from("scalp_settings")
        .upsert({ strategy_name: strategy, ...body, updated_at: new Date().toISOString() }, { onConflict: "strategy_name" })
        .select()
        .single();
      if (error) return reply.code(400).send({ ok: false, error: error.message });

      await reloadScalpEngine(strategy);
      return { ok: true, settings: data };
    }
  );

  fastify.get("/api/scalp/status", async () => scalpStatus());
}
