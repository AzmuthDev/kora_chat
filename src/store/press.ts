/**
 * Assessoria de imprensa: contatos para receber o release e o andamento de cada envio.
 * O painel cadastra e acompanha; o agente do n8n lê os pendentes e grava o que fez.
 */
import { randomUUID } from "node:crypto";
import type { Queryable } from "../db/index.js";
import { parseJson } from "../db/json.js";

export const PRESS_TYPES = ["jornalista", "portal", "radio", "revista", "podcast", "banda", "outro"] as const;
export const PRESS_STATUSES = ["pendente", "rascunho", "enviado", "links_prontos", "respondeu", "descartado", "erro"] as const;
export type PressStatus = (typeof PRESS_STATUSES)[number];

/** Status que contam como "o release saiu": gravam sent_at quando ninguém informou a data. */
const SENT_STATUSES: readonly PressStatus[] = ["enviado"];
/** Status em que nada saiu ainda: apagam sent_at quando ninguém informou a data. */
const UNSENT_STATUSES: readonly PressStatus[] = ["pendente", "rascunho"];

export type PressContactInput = {
  name: string;
  outlet?: string | null;
  type?: (typeof PRESS_TYPES)[number];
  email?: string | null;
  whatsapp?: string | null;
  x_handle?: string | null;
  hook?: string | null;
  source_url?: string | null;
  notes?: string | null;
};

export type PressContactPatch = Partial<PressContactInput> & {
  status?: PressStatus;
  subject?: string | null;
  body?: string | null;
  short_message?: string | null;
  last_error?: string | null;
  sent_at?: string | null;
};

const COLUMNS = `id, name, outlet, type, email, whatsapp, x_handle, hook, source_url, notes, status,
  subject, body, short_message, last_error, sent_at, created_at, updated_at`;

const blank = (v: string | null | undefined) => (v == null || v.trim() === "" ? null : v.trim());

/** Deixa e-mail, WhatsApp e @ no formato que o banco guarda. */
function normalize<T extends Partial<PressContactInput>>(c: T): T {
  const out = { ...c };
  if ("email" in c) out.email = blank(c.email)?.toLowerCase() ?? null;
  if ("whatsapp" in c) out.whatsapp = blank(c.whatsapp)?.replace(/\D/g, "") || null;
  if ("x_handle" in c) out.x_handle = blank(c.x_handle)?.replace(/^@/, "") ?? null;
  for (const k of ["outlet", "hook", "source_url", "notes"] as const) if (k in c) out[k] = blank(c[k]);
  return out;
}

export async function listPressContacts(
  q: Queryable,
  accountId: string,
  opts: { status?: PressStatus | PressStatus[]; limit?: number; withEmail?: boolean } = {},
) {
  const where = ["account_id = $1"];
  const params: unknown[] = [accountId];
  const statuses = opts.status === undefined ? [] : Array.isArray(opts.status) ? opts.status : [opts.status];
  if (statuses.length) {
    const marks = statuses.map((s) => {
      params.push(s);
      return `$${params.length}`;
    });
    where.push(`status IN (${marks.join(", ")})`);
  }
  if (opts.withEmail) where.push("email IS NOT NULL");
  const limit = Math.min(Math.max(opts.limit ?? 500, 1), 1000);
  // Pendentes saem na ordem em que entraram, para o agente pegar os mais antigos primeiro.
  const { rows } = await q.query(
    `SELECT ${COLUMNS} FROM press_contacts WHERE ${where.join(" AND ")} ORDER BY created_at, id LIMIT ${limit}`,
    params,
  );
  return rows;
}

export async function pressSummary(q: Queryable, accountId: string): Promise<Record<string, number>> {
  const { rows } = await q.query<{ status: string; n: number | string }>(
    "SELECT status, COUNT(*) AS n FROM press_contacts WHERE account_id = $1 GROUP BY status",
    [accountId],
  );
  const counts: Record<string, number> = Object.fromEntries(PRESS_STATUSES.map((s) => [s, 0]));
  for (const r of rows) counts[r.status] = Number(r.n);
  // Enviados hoje (fuso do servidor): base do limite diário do agente.
  const today = await q.query<{ n: number | string }>(
    // Só e-mails que de fato saíram contam para o limite diário (rascunhos e mensagens de WhatsApp/X, não).
    "SELECT COUNT(*) AS n FROM press_contacts WHERE account_id = $1 AND status = 'enviado' AND sent_at >= CURDATE()",
    [accountId],
  );
  counts.enviados_hoje = Number(today.rows[0]?.n ?? 0);
  return counts;
}

/** Cadastra vários de uma vez. E-mail que já existe na empresa é ignorado (conta em `skipped`). */
export async function createPressContacts(q: Queryable, accountId: string, items: PressContactInput[]) {
  let created = 0;
  const ids: string[] = [];
  for (const raw of items) {
    const c = normalize(raw);
    const id = randomUUID();
    const res = await q.query(
      `INSERT IGNORE INTO press_contacts (id, account_id, name, outlet, type, email, whatsapp, x_handle, hook, source_url, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, accountId, c.name.trim(), c.outlet ?? null, c.type ?? "portal", c.email ?? null, c.whatsapp ?? null,
        c.x_handle ?? null, c.hook ?? null, c.source_url ?? null, c.notes ?? null],
    );
    const affected = res.affectedRows;
    if (affected > 0) {
      created++;
      ids.push(id);
    }
  }
  return { created, skipped: items.length - created, ids };
}

export async function getPressContact(q: Queryable, accountId: string, id: string) {
  const { rows } = await q.query(`SELECT ${COLUMNS} FROM press_contacts WHERE account_id = $1 AND id = $2`, [accountId, id]);
  return rows[0] ?? null;
}

export class DuplicateEmailError extends Error {}

export async function updatePressContact(q: Queryable, accountId: string, id: string, patch: PressContactPatch) {
  const p = normalize(patch);
  if (p.status && SENT_STATUSES.includes(p.status) && p.sent_at === undefined) p.sent_at = new Date().toISOString();
  if (p.status && UNSENT_STATUSES.includes(p.status) && p.sent_at === undefined) p.sent_at = null;
  const fields = Object.entries(p).filter(([, v]) => v !== undefined);
  if (!fields.length) return getPressContact(q, accountId, id);
  const sets = fields.map(([k], i) => `${k} = $${i + 3}`);
  const values = fields.map(([k, v]) => (k === "sent_at" && v ? new Date(v as string) : typeof v === "string" ? v.trim() : v));
  try {
    await q.query(`UPDATE press_contacts SET ${sets.join(", ")} WHERE account_id = $1 AND id = $2`, [accountId, id, ...values]);
  } catch (err) {
    if ((err as { code?: string }).code === "ER_DUP_ENTRY") throw new DuplicateEmailError("Já existe um contato com esse e-mail.");
    throw err;
  }
  return getPressContact(q, accountId, id);
}

export async function deletePressContact(q: Queryable, accountId: string, id: string): Promise<boolean> {
  const res = await q.query("DELETE FROM press_contacts WHERE account_id = $1 AND id = $2", [accountId, id]);
  return (res.affectedRows) > 0;
}

// ---------------------------------------------------------------- mensagem e ritmo da campanha

export type PressSettings = {
  nome_portal: string;
  site: string;
  remetente: string;
  email_remetente: string;
  assinatura: string;
  assunto_padrao: string;
  release: string;
  modo: "rascunho" | "enviar";
  inicio_envios: string;
  limite_inicial: number;
  aumento_semanal: number;
  limite_maximo: number;
  lote_sem_email: number;
  espera_segundos: number;
  modelo: string;
  /** Liga a execução diária do agente no horário abaixo. */
  envio_automatico: boolean;
  /** "HH:MM", horário de Brasília. */
  horario_envio: string;
  /** Dias da semana em que roda sozinho: 0 = domingo ... 6 = sábado. */
  dias_envio: number[];
};

/** Valores de quem ainda não configurou nada: modo rascunho e aquecimento lento, para não cair no spam. */
export const DEFAULT_PRESS_SETTINGS: PressSettings = {
  nome_portal: "",
  site: "",
  remetente: "",
  email_remetente: "",
  assinatura: "",
  assunto_padrao: "",
  release: "",
  modo: "rascunho",
  inicio_envios: "",
  limite_inicial: 30,
  aumento_semanal: 20,
  limite_maximo: 150,
  lote_sem_email: 30,
  espera_segundos: 90,
  modelo: "claude-haiku-5.5",
  envio_automatico: false,
  horario_envio: "09:00",
  dias_envio: [1, 2, 3, 4, 5],
};

/** Quando o agente rodou e se tem alguma execução pedida ou em andamento. */
export type PressRunState = {
  run_requested_at: string | null;
  run_started_at: string | null;
  run_finished_at: string | null;
  run_error: string | null;
  em_andamento: boolean;
};

/** Execução sem aviso de fim há mais que isto é dada como perdida (o n8n caiu no meio). */
const RUN_STALE_MS = 3 * 60 * 60 * 1000;
/** Brasil não tem horário de verão desde 2019: Brasília é sempre UTC-3. */
const BRASILIA_OFFSET = "-03:00";

type SettingsRow = {
  settings: unknown;
  updated_at: string;
  run_requested_at: Date | string | null;
  run_started_at: Date | string | null;
  run_finished_at: Date | string | null;
  run_error: string | null;
};

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

function runState(row: SettingsRow | undefined, now = new Date()): PressRunState {
  const started = row?.run_started_at ? new Date(row.run_started_at) : null;
  const finished = row?.run_finished_at ? new Date(row.run_finished_at) : null;
  const running = !!started && (!finished || finished < started) && now.getTime() - started.getTime() < RUN_STALE_MS;
  return {
    run_requested_at: iso(row?.run_requested_at),
    run_started_at: iso(started),
    run_finished_at: iso(finished),
    run_error: row?.run_error ?? null,
    em_andamento: running,
  };
}

export async function getPressSettings(q: Queryable, accountId: string): Promise<PressSettings & PressRunState & { updated_at: string | null }> {
  const { rows } = await q.query<SettingsRow>(
    "SELECT settings, updated_at, run_requested_at, run_started_at, run_finished_at, run_error FROM press_settings WHERE account_id = $1",
    [accountId],
  );
  const saved = rows[0] ? (parseJson<Partial<PressSettings>>(rows[0].settings) ?? {}) : {};
  return { ...DEFAULT_PRESS_SETTINGS, ...saved, ...runState(rows[0]), updated_at: rows[0]?.updated_at ?? null };
}

/** Dia da semana em Brasília (0 = domingo). */
export function weekdayInBrasilia(now = new Date()): number {
  return new Date(now.getTime() - 3 * 60 * 60 * 1000).getUTCDay();
}

/** Horário de hoje (em Brasília) em que a execução automática deve começar. */
export function scheduledRunToday(horario: string, now = new Date()): Date | null {
  if (!/^\d{2}:\d{2}$/.test(horario)) return null;
  const today = new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return new Date(`${today}T${horario}:00${BRASILIA_OFFSET}`);
}

async function ensureSettingsRow(q: Queryable, accountId: string) {
  await q.query("INSERT IGNORE INTO press_settings (account_id, settings) VALUES ($1, '{}')", [accountId]);
}

/** Botão "Rodar agora" do painel: o agente pega o pedido na próxima consulta. */
export async function requestPressRun(q: Queryable, accountId: string) {
  await ensureSettingsRow(q, accountId);
  await q.query("UPDATE press_settings SET run_requested_at = $2 WHERE account_id = $1", [accountId, new Date()]);
  return getPressSettings(q, accountId);
}

export type PressRunClaim = { executar: boolean; motivo: string };

/** O agente do n8n pergunta, de tempos em tempos, se deve rodar agora. Se sim, a execução já fica
 *  marcada como em andamento, para a próxima consulta não começar outra por cima (envio duplicado). */
export async function claimPressRun(q: Queryable, accountId: string, now = new Date()): Promise<PressRunClaim> {
  await ensureSettingsRow(q, accountId);
  const { rows } = await q.query<SettingsRow>(
    "SELECT settings, updated_at, run_requested_at, run_started_at, run_finished_at, run_error FROM press_settings WHERE account_id = $1 FOR UPDATE",
    [accountId],
  );
  const row = rows[0];
  const state = runState(row, now);
  if (state.em_andamento) return { executar: false, motivo: "já tem uma execução em andamento" };

  const cfg = { ...DEFAULT_PRESS_SETTINGS, ...(parseJson<Partial<PressSettings>>(row?.settings) ?? {}) };
  const lastStart = row?.run_started_at ? new Date(row.run_started_at) : null;
  const requested = row?.run_requested_at ? new Date(row.run_requested_at) : null;
  let motivo = "";
  if (requested && (!lastStart || requested > lastStart)) motivo = "pedido no painel";
  else if (cfg.envio_automatico && (cfg.dias_envio ?? DEFAULT_PRESS_SETTINGS.dias_envio).includes(weekdayInBrasilia(now))) {
    const at = scheduledRunToday(cfg.horario_envio, now);
    if (at && now >= at && (!lastStart || lastStart < at)) motivo = `horário automático (${cfg.horario_envio})`;
  }
  if (!motivo) return { executar: false, motivo: "nada para rodar agora" };

  await q.query(
    "UPDATE press_settings SET run_started_at = $2, run_requested_at = NULL, run_error = NULL WHERE account_id = $1",
    [accountId, now],
  );
  return { executar: true, motivo };
}

/** Fim da execução, com o erro se ela parou no meio. */
export async function finishPressRun(q: Queryable, accountId: string, error: string | null) {
  await ensureSettingsRow(q, accountId);
  await q.query("UPDATE press_settings SET run_finished_at = $2, run_error = $3 WHERE account_id = $1", [
    accountId,
    new Date(),
    error ? error.slice(0, 500) : null,
  ]);
  return getPressSettings(q, accountId);
}

export async function savePressSettings(q: Queryable, accountId: string, settings: PressSettings) {
  // Só a mensagem e o ritmo: o estado das execuções fica nas colunas run_*.
  await q.query(
    `INSERT INTO press_settings (account_id, settings) VALUES ($1, $2)
     ON DUPLICATE KEY UPDATE settings = VALUES(settings)`,
    [accountId, JSON.stringify(settings)],
  );
  return getPressSettings(q, accountId);
}
