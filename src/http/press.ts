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
  pressSummary,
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
    short_message: text(600),
    last_error: text(500),
    sent_at: z.string().datetime({ offset: true }).nullish(),
  })
  .strict();

/** Contatos de imprensa de uma empresa. Registrado dentro de /api, que já checou o acesso. */
export function registerPressRoutes(api: FastifyInstance, deps: AppDeps): void {
  /** ?status=pendente&limit=30&com_email=1 é o que o agente do n8n usa para pegar o próximo lote. */
  api.get("/api/accounts/:accountId/press/contacts", async (req) => {
    const { accountId } = params.parse(req.params);
    const query = z
      .object({
        status: z.enum(PRESS_STATUSES).optional(),
        limit: z.coerce.number().int().min(1).max(1000).optional(),
        com_email: z.enum(["0", "1"]).optional(),
      })
      .parse(req.query);
    return listPressContacts(deps.db, accountId, { status: query.status, limit: query.limit, withEmail: query.com_email === "1" });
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
