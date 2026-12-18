import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "./app.js";
import {
  createPressContacts,
  deletePressContact,
  DuplicateEmailError,
  getPressContact,
  listPressContacts,
  PRESS_STATUSES,
  PRESS_TYPES,
  getPressSettings,
  claimPressRun,
  finishPressRun,
  requestPressRun,
  pressSummary,
  savePressSettings,
  updatePressContact,
} from "../store/press.js";

const params = z.object({ accountId: z.string().uuid() });
const idParams = params.extend({ id: z.string().uuid() });

const text = (max: number) => z.string().max(max).nullish();
const contact = z.object({
  name: z.string().trim().min(1).max(160),
  outlet: text(160),
  type: z.enum(PRESS_TYPES).default("portal"),
  email: z.union([z.string().trim().email().max(255), z.literal(""), z.null()]).optional(),
  whatsapp: text(30),
  x_handle: text(60),
  hook: text(500),
  source_url: text(500),
  notes: text(5000),
});

const patch = contact
  .partial()
  .extend({
    // Sem default aqui: no PATCH, tipo ausente fica como está (o default do cadastro trocava para "portal").
    type: z.enum(PRESS_TYPES).optional(),
    status: z.enum(PRESS_STATUSES).optional(),
    subject: text(200),
    body: text(10000),
    short_message: text(600),
    last_error: text(500),
    sent_at: z.string().datetime({ offset: true }).nullish(),
  })
  .strict();

const settings = z.object({
  nome_portal: z.string().trim().max(120),
  site: z.union([z.string().trim().url().max(300), z.literal("")]),
  remetente: z.string().trim().max(120),
  email_remetente: z.union([z.string().trim().email().max(200), z.literal("")]).default(""),
  assinatura: z.string().max(1000),
  assunto_padrao: z.string().trim().max(200),
  release: z.string().max(8000),
  modo: z.enum(["rascunho", "enviar"]),
  inicio_envios: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use aaaa-mm-dd"), z.literal("")]),
  limite_inicial: z.coerce.number().int().min(0).max(2000),
  aumento_semanal: z.coerce.number().int().min(0).max(500),
  limite_maximo: z.coerce.number().int().min(0).max(2000),
  lote_sem_email: z.coerce.number().int().min(0).max(500),
  espera_segundos: z.coerce.number().int().min(10).max(3600),
  modelo: z.enum(["claude-haiku-5.5", "claude-sonnet-5.5"]),
  // O formulário manda "true"/"false" (select); a API também aceita booleano.
  envio_automatico: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).default(false),
  horario_envio: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM").default("09:00"),
  dias_envio: z
    .array(z.coerce.number().int().min(0).max(6))
    .max(7)
    .transform((d) => [...new Set(d)].sort((a, b) => a - b))
    .default([1, 2, 3, 4, 5]),
});

/** Contatos de imprensa de uma empresa. Registrado dentro de /api, que já checou o acesso. */
export function registerPressRoutes(api: FastifyInstance, deps: AppDeps): void {
  /** ?status=pendente&limit=30&com_email=1 é o que o agente do n8n usa para pegar o próximo lote.
   *  status aceita vários separados por vírgula (ex.: rascunho,pendente no modo enviar). */
  api.get("/api/accounts/:accountId/press/contacts", async (req) => {
    const { accountId } = params.parse(req.params);
    const query = z
      .object({
        status: z
          .string()
          .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean))
          .pipe(z.array(z.enum(PRESS_STATUSES)))
          .optional(),
        limit: z.coerce.number().int().min(1).max(1000).optional(),
        com_email: z.enum(["0", "1"]).optional(),
      })
      .parse(req.query);
    return listPressContacts(deps.db, accountId, { status: query.status, limit: query.limit, withEmail: query.com_email === "1" });
  });

  /** Mensagem e ritmo da campanha. O agente do n8n lê isto no começo de cada execução. */
  api.get("/api/accounts/:accountId/press/settings", async (req) => {
    const { accountId } = params.parse(req.params);
    return getPressSettings(deps.db, accountId);
  });

  api.put("/api/accounts/:accountId/press/settings", async (req) => {
    const { accountId } = params.parse(req.params);
    const body = settings.parse(req.body);
    return savePressSettings(deps.db, accountId, body);
  });

  /** Botão "Rodar agora" do painel. */
  api.post("/api/accounts/:accountId/press/run", async (req) => {
    const { accountId } = params.parse(req.params);
    return requestPressRun(deps.db, accountId);
  });

  /** O agente do n8n consulta isto a cada poucos minutos: { executar, motivo }. */
  api.post("/api/accounts/:accountId/press/run/claim", async (req) => {
    const { accountId } = params.parse(req.params);
    return deps.db.tx((q) => claimPressRun(q, accountId));
  });

  /** O agente avisa que terminou ({ error } se parou no meio). */
  api.post("/api/accounts/:accountId/press/run/finish", async (req) => {
    const { accountId } = params.parse(req.params);
    const body = z.object({ error: z.string().max(2000).nullish() }).parse(req.body ?? {});
    return finishPressRun(deps.db, accountId, body.error ?? null);
  });

  api.get("/api/accounts/:accountId/press/summary", async (req) => {
    const { accountId } = params.parse(req.params);
    return pressSummary(deps.db, accountId);
  });

  /** Um contato ou vários ({ contacts: [...] }, até 1000). E-mail repetido é pulado. */
  api.post("/api/accounts/:accountId/press/contacts", async (req, reply) => {
    const { accountId } = params.parse(req.params);
    const body = z.union([z.object({ contacts: z.array(contact).min(1).max(1000) }), contact]).parse(req.body);
    const items = "contacts" in body ? body.contacts : [body];
    const result = await deps.db.tx((q) => createPressContacts(q, accountId, items));
    return reply.code(201).send(result);
  });

  api.patch("/api/accounts/:accountId/press/contacts/:id", async (req, reply) => {
    const { accountId, id } = idParams.parse(req.params);
    const body = patch.parse(req.body ?? {});
    if (!(await getPressContact(deps.db, accountId, id))) return reply.code(404).send({ error: "contato não encontrado" });
    try {
      return await updatePressContact(deps.db, accountId, id, body);
    } catch (err) {
      if (err instanceof DuplicateEmailError) return reply.code(409).send({ error: err.message });
      throw err;
    }
  });

  api.delete("/api/accounts/:accountId/press/contacts/:id", async (req, reply) => {
    const { accountId, id } = idParams.parse(req.params);
    if (!(await deletePressContact(deps.db, accountId, id))) return reply.code(404).send({ error: "contato não encontrado" });
    return { ok: true };
  });
}
