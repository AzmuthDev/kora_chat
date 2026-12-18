import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auth, setup, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeEach(async () => {
  env = await setup();
});
afterEach(async () => {
  await env?.close();
});

const base = () => `/api/accounts/${env.accountId}/press`;

async function create(payload: Record<string, unknown>) {
  return env.app.inject({ method: "POST", url: `${base()}/contacts`, headers: auth(), payload });
}

describe("contatos de imprensa", () => {
  it("cadastra em lote, normaliza e pula e-mail repetido", async () => {
    const res = await create({
      contacts: [
        { name: "Ana", outlet: "Roque Reverso", type: "jornalista", email: " Ana@Exemplo.com ", whatsapp: "+55 (31) 90000-0000", x_handle: "@ana" },
        { name: "Whiplash", type: "portal", email: "redacao@whiplash.exemplo" },
        { name: "Ana de novo", email: "ana@exemplo.com" },
        { name: "Banda sem e-mail", type: "banda", whatsapp: "5531911112222" },
      ],
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ created: 3, skipped: 1 });

    const list = (await env.app.inject({ url: `${base()}/contacts`, headers: auth() })).json();
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ name: "Ana", email: "ana@exemplo.com", whatsapp: "5531900000000", x_handle: "ana", status: "pendente" });
  });

  it("o agente pega os pendentes com e-mail e grava o envio", async () => {
    await create({ contacts: [{ name: "A", email: "a@x.com", type: "revista" }, { name: "B" }, { name: "C", email: "c@x.com" }] });
    const pend = (await env.app.inject({ url: `${base()}/contacts?status=pendente&com_email=1&limit=1`, headers: auth() })).json();
    expect(pend.map((c: { name: string }) => c.name)).toEqual(["A"]);

    const upd = await env.app.inject({
      method: "PATCH",
      url: `${base()}/contacts/${pend[0].id}`,
      headers: auth(),
      payload: { status: "rascunho", subject: "Fã-clube do Rush lança portal", short_message: "Oi! Olha o portal" },
    });
    expect(upd.statusCode, upd.body).toBe(200);
    expect(upd.json()).toMatchObject({ status: "rascunho", subject: "Fã-clube do Rush lança portal", type: "revista" });
    // Rascunho ainda não saiu: não tem data de envio.
    expect(upd.json().sent_at).toBeNull();

    const sent = await env.app.inject({ method: "PATCH", url: `${base()}/contacts/${pend[0].id}`, headers: auth(), payload: { status: "enviado" } });
    expect(sent.json().sent_at).toBeTruthy();
    await env.app.inject({ method: "PATCH", url: `${base()}/contacts/${pend[0].id}`, headers: auth(), payload: { status: "rascunho" } });

    const summary = (await env.app.inject({ url: `${base()}/summary`, headers: auth() })).json();
    // Rascunho não conta no limite diário: só e-mail que saiu.
    expect(summary).toMatchObject({ pendente: 2, rascunho: 1, enviados_hoje: 0 });
  });

  it("guarda o texto do e-mail para revisar e o modo enviar pega rascunhos e pendentes", async () => {
    await create({ contacts: [{ name: "A", email: "a@x.com" }, { name: "B", email: "b@x.com" }, { name: "C", email: "c@x.com" }] });
    const all = (await env.app.inject({ url: `${base()}/contacts`, headers: auth() })).json();
    const a = all.find((c: { name: string }) => c.name === "A");
    const b = all.find((c: { name: string }) => c.name === "B");

    const draft = await env.app.inject({
      method: "PATCH",
      url: `${base()}/contacts/${a.id}`,
      headers: auth(),
      payload: { status: "rascunho", subject: "Assunto", body: "Olá, equipe A!\n\nTexto do release." },
    });
    expect(draft.json()).toMatchObject({ status: "rascunho", body: "Olá, equipe A!\n\nTexto do release." });
    await env.app.inject({ method: "PATCH", url: `${base()}/contacts/${b.id}`, headers: auth(), payload: { status: "descartado" } });

    const lote = (await env.app.inject({ url: `${base()}/contacts?status=rascunho,pendente`, headers: auth() })).json();
    expect(lote.map((c: { name: string }) => c.name).sort()).toEqual(["A", "C"]);
    expect((await env.app.inject({ url: `${base()}/contacts?status=rascunho,voando`, headers: auth() })).statusCode).toBe(400);

    await env.app.inject({ method: "PATCH", url: `${base()}/contacts/${a.id}`, headers: auth(), payload: { status: "enviado" } });
    const summary = (await env.app.inject({ url: `${base()}/summary`, headers: auth() })).json();
    expect(summary).toMatchObject({ enviado: 1, enviados_hoje: 1 });
  });

  it("recusa status inválido, e-mail duplicado na edição e campo desconhecido", async () => {
    const { ids } = (await create({ contacts: [{ name: "A", email: "a@x.com" }, { name: "B", email: "b@x.com" }] })).json();
    const url = `${base()}/contacts/${ids[1]}`;
    expect((await env.app.inject({ method: "PATCH", url, headers: auth(), payload: { status: "voando" } })).statusCode).toBe(400);
    expect((await env.app.inject({ method: "PATCH", url, headers: auth(), payload: { account_id: "x" } })).statusCode).toBe(400);
    expect((await env.app.inject({ method: "PATCH", url, headers: auth(), payload: { email: "a@x.com" } })).statusCode).toBe(409);
  });

  it("apaga e não enxerga contato de outra empresa", async () => {
    const { ids } = (await create({ name: "A", email: "a@x.com" })).json();
    const other = (await env.app.inject({ method: "POST", url: "/api/accounts", headers: auth(), payload: { name: "Outra" } })).json();
    const foreign = await env.app.inject({ method: "DELETE", url: `/api/accounts/${other.id}/press/contacts/${ids[0]}`, headers: auth() });
    expect(foreign.statusCode).toBe(404);
    const del = await env.app.inject({ method: "DELETE", url: `${base()}/contacts/${ids[0]}`, headers: auth() });
    expect(del.statusCode).toBe(200);
    expect((await env.app.inject({ url: `${base()}/contacts`, headers: auth() })).json()).toHaveLength(0);
  });
});

describe("mensagem da campanha", () => {
  const settings = {
    nome_portal: "Portal Rush Brasil",
    site: "https://portalrushbrasil.com.br",
    remetente: "Tanios",
    email_remetente: "yyz@portal.exemplo",
    assinatura: "Tanios\nPortal Rush Brasil",
    assunto_padrao: "Fã-clube do Rush lança experiência em 3D",
    release: "O portal está no ar há 16 anos.",
    modo: "rascunho",
    inicio_envios: "2027-01-05",
    limite_inicial: 30,
    aumento_semanal: 20,
    limite_maximo: 150,
    lote_sem_email: 30,
    espera_segundos: 90,
    modelo: "claude-haiku-5.5",
  };

  it("começa com os valores padrão e guarda o que foi salvo", async () => {
    const first = (await env.app.inject({ url: `${base()}/settings`, headers: auth() })).json();
    expect(first).toMatchObject({ modo: "rascunho", limite_inicial: 30, release: "", updated_at: null });

    const put = await env.app.inject({ method: "PUT", url: `${base()}/settings`, headers: auth(), payload: settings });
    expect(put.statusCode, put.body).toBe(200);
    const again = (await env.app.inject({ url: `${base()}/settings`, headers: auth() })).json();
    expect(again).toMatchObject(settings);
    expect(again.updated_at).toBeTruthy();
  });

  it("recusa data, site e espera inválidos", async () => {
    for (const bad of [{ inicio_envios: "05/01/2027" }, { site: "portal" }, { espera_segundos: 1 }, { email_remetente: "yyz" }]) {
      const res = await env.app.inject({ method: "PUT", url: `${base()}/settings`, headers: auth(), payload: { ...settings, ...bad } });
      expect(res.statusCode).toBe(400);
    }
  });
});
