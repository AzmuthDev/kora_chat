// Painel do Kora — JS puro, sem build. Todo texto vindo da API entra via textContent (nunca innerHTML).
// Autenticação por cookie de sessão HttpOnly: o JS nunca vê nem guarda o token.

const ACCOUNT_KEY = "painel.accountId";

const ROUTES = [
  { id: "conexoes", label: "Conexões", render: renderConnections },
  { id: "automacoes", label: "Automações", render: renderAutomations },
  { id: "simulador", label: "Simulador", render: renderSimulator },
  { id: "contatos", label: "Contatos", render: renderContacts },
  { id: "imprensa", label: "Imprensa", render: renderPress },
  { id: "mensagens", label: "Mensagens", render: renderMessages },
  { id: "equipe", label: "Equipe", render: renderTeam },
  { id: "plataforma", label: "Plataforma", render: renderPlatform, superadminOnly: true },
];

const state = {
  user: null,
  accounts: [],
  signupEnabled: false,
  accountId: safeGet(localStorage, ACCOUNT_KEY),
  stopPolling: null,
};

const sim = { connectionId: null, username: "maria.teste", mediaId: "post-de-teste", messages: [], signature: "" };

// ---------------------------------------------------------------- utilidades

function safeGet(storage, key) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage, key, value) {
  try {
    if (value == null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    /* armazenamento indisponível: segue sem lembrar */
  }
}

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "value") el.value = value;
    else if (key === "checked") el.checked = value;
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const safeHref = (url) => (/^https?:\/\//i.test(url ?? "") ? url : null);

function initials(name) {
  return (name ?? "?").replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
}

const rtf = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });
function ago(value) {
  if (!value) return "—";
  const diff = (new Date(value).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return "agora";
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  return rtf.format(Math.round(diff / 86400), "day");
}

function dateTime(value) {
  return value ? new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—";
}

let toastTimer;
function toast(message, kind = "info") {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.className = `show ${kind === "error" ? "error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ""), 3200);
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = "GET", body, allow401 = false } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !allow401) {
    stopPolling();
    state.user = null;
    renderLogin("Sua sessão terminou. Entre de novo.");
    throw new ApiError("não autenticado", 401);
  }
  if (!res.ok) {
    const issues = Array.isArray(data.issues)
      ? data.issues.map((i) => `${i.path?.join(".") || "campo"}: ${i.message}`).join("; ")
      : null;
    throw new ApiError(data.error && data.error !== "validation" ? data.error : (issues ?? data.error ?? `Erro ${res.status}`), res.status);
  }
  return data;
}

const acc = (path = "") => `/api/accounts/${state.accountId}${path}`;

async function withBusy(button, fn) {
  button.disabled = true;
  try {
    return await fn();
  } catch (err) {
    if (err.status !== 401) toast(err.message, "error");
    return undefined;
  } finally {
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- login e contas

const isSuperadmin = () => state.user?.role === "superadmin";
const currentAccount = () => state.accounts.find((a) => a.id === state.accountId);
/** Admin da empresa selecionada. O super-admin conta como admin em todas. */
const isAccountAdmin = () => isSuperadmin() || currentAccount()?.my_role === "admin";
const visibleRoutes = () => ROUTES.filter((r) => !r.superadminOnly || isSuperadmin());

async function logout() {
  stopPolling();
  await fetch("/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
  state.user = null;
  renderLogin("Você saiu do painel.", "info");
}

function gateForm({ title, lede, fields, submitLabel, onSubmit, footer }) {
  const error = h("p", { class: "error", role: "alert" });
  const form = h(
    "form",
    {
      onsubmit: async (e) => {
        e.preventDefault();
        error.className = "error";
        error.textContent = "";
        const button = e.submitter;
        button.disabled = true;
        try {
          await onSubmit(new FormData(form), (msg) => (error.textContent = msg));
        } finally {
          button.disabled = false;
        }
      },
    },
    h("img", { class: "gate-logo", src: "/panel/kora-wordmark.svg", alt: "Kora" }),
    h("h1", null, title),
    lede ? h("p", { class: "muted" }, lede) : null,
    fields,
    error,
    h("button", { type: "submit" }, submitLabel),
    footer ?? null,
  );
  mount(h("div", { class: "gate" }, form));
  form.querySelector("input")?.focus();
  return { form, error };
}

const legalLinks = (lead) =>
  h(
    "p",
    { class: "legal-links" },
    lead ?? null,
    h("a", { href: "/termos", target: "_blank", rel: "noopener" }, "Termos de Uso"),
    lead ? " e a " : " · ",
    h("a", { href: "/privacidade", target: "_blank", rel: "noopener" }, "Política de Privacidade"),
    lead ? "." : null,
  );

/** `opts.email` trava o e-mail (convite); `opts.afterLogin` roda antes de abrir o painel. */
function renderLogin(message, tone = "error", opts = {}) {
  const { error } = gateForm({
    title: opts.title ?? "Entrar no painel",
    lede: opts.lede ?? "Use seu e-mail e senha.",
    fields: [
      h(
        "label",
        null,
        "E-mail",
        h("input", { name: "email", type: "email", autocomplete: "username", required: true, value: opts.email ?? "", readonly: Boolean(opts.email) }),
      ),
      h("label", null, "Senha", h("input", { name: "password", type: "password", autocomplete: "current-password", required: true })),
    ],
    submitLabel: "Entrar",
    footer: h(
      "div",
      { class: "gate-footer" },
      h("p", { class: "muted small" }, "Esqueceu a senha? Peça para o administrador da sua empresa redefinir."),
      state.signupEnabled && !opts.email
        ? h("p", { class: "small" }, "Ainda não usa o Kora? ", h("button", { type: "button", class: "link", onclick: () => renderSignup() }, "Criar conta"))
        : null,
      legalLinks(),
    ),
    onSubmit: async (data, showError) => {
      try {
        const res = await api("/auth/login", {
          method: "POST",
          body: { email: String(data.get("email")), password: String(data.get("password")) },
          allow401: true,
        });
        state.user = res.user;
        if (opts.afterLogin) await opts.afterLogin();
        await boot();
      } catch (err) {
        showError(err.message);
      }
    },
  });
  if (message) {
    error.textContent = message;
    if (tone === "info") error.className = "notice";
  }
}

function renderSetup() {
  gateForm({
    title: "Crie o administrador",
    lede: "Primeiro acesso: cadastre quem vai administrar o painel. Depois, essa pessoa adiciona o resto da equipe.",
    fields: [
      h(
        "label",
        null,
        "Token de instalação",
        h("span", { class: "hint" }, "Valor de ADMIN_TOKEN no .env do servidor. Só é pedido agora."),
        h("input", { name: "admin_token", type: "password", autocomplete: "off", required: true }),
      ),
      h("label", null, "Seu nome", h("input", { name: "name", autocomplete: "name", required: true })),
      h("label", null, "E-mail", h("input", { name: "email", type: "email", autocomplete: "username", required: true })),
      h(
        "label",
        null,
        "Senha",
        h("span", { class: "hint" }, "Pelo menos 8 caracteres."),
        h("input", { name: "password", type: "password", autocomplete: "new-password", minlength: 8, required: true }),
      ),
      h("label", null, "Repita a senha", h("input", { name: "confirm", type: "password", autocomplete: "new-password", required: true })),
    ],
    submitLabel: "Criar administrador",
    onSubmit: async (data, showError) => {
      if (data.get("password") !== data.get("confirm")) return showError("As senhas não são iguais.");
      try {
        const res = await api("/auth/setup", {
          method: "POST",
          body: {
            admin_token: String(data.get("admin_token")).trim(),
            name: String(data.get("name")),
            email: String(data.get("email")),
            password: String(data.get("password")),
          },
          allow401: true,
        });
        state.user = res.user;
        await boot();
      } catch (err) {
        showError(err.message);
      }
    },
  });
}

const passwordFields = () => [
  h(
    "label",
    null,
    "Senha",
    h("span", { class: "hint" }, "Pelo menos 8 caracteres."),
    h("input", { name: "password", type: "password", autocomplete: "new-password", minlength: 8, required: true }),
  ),
  h("label", null, "Repita a senha", h("input", { name: "confirm", type: "password", autocomplete: "new-password", required: true })),
];

function renderSignup() {
  gateForm({
    title: "Crie sua conta",
    lede: "Cadastre sua empresa para automatizar as respostas do Instagram. Depois você convida a sua equipe.",
    fields: [
      h("label", null, "Seu nome", h("input", { name: "name", autocomplete: "name", required: true })),
      h("label", null, "Nome da empresa", h("input", { name: "company_name", autocomplete: "organization", required: true })),
      h("label", null, "E-mail", h("input", { name: "email", type: "email", autocomplete: "username", required: true })),
      ...passwordFields(),
    ],
    submitLabel: "Criar conta",
    footer: h(
      "div",
      { class: "gate-footer" },
      legalLinks("Ao criar a conta, você concorda com os "),
      h("p", { class: "small" }, "Já tem conta? ", h("button", { type: "button", class: "link", onclick: () => renderLogin() }, "Entrar")),
    ),
    onSubmit: async (data, showError) => {
      if (data.get("password") !== data.get("confirm")) return showError("As senhas não são iguais.");
      try {
        const res = await api("/auth/signup", {
          method: "POST",
          body: {
            name: String(data.get("name")),
            company_name: String(data.get("company_name")),
            email: String(data.get("email")),
            password: String(data.get("password")),
          },
          allow401: true,
        });
        state.user = res.user;
        selectAccount(res.account.id);
        location.hash = "#/conexoes";
        await boot();
      } catch (err) {
        showError(err.message);
      }
    },
  });
}

const ACCOUNT_ROLE_LABEL = { admin: "Administrador", member: "Membro" };

/** Link de convite (#/convite/<token>): mostra para qual empresa é e deixa aceitar. */
async function renderInvite(token) {
  const leave = () => {
    history.replaceState(null, "", location.pathname);
    boot();
  };
  const card = (title, text, ...actions) =>
    mount(
      h(
        "div",
        { class: "gate" },
        h(
          "div",
          { class: "gate-card" },
          h("img", { class: "gate-logo", src: "/panel/kora-wordmark.svg", alt: "Kora" }),
          h("h1", null, title),
          h("p", { class: "muted" }, text),
          ...actions,
        ),
      ),
    );

  let invite;
  try {
    invite = await api(`/auth/invites/${encodeURIComponent(token)}`, { allow401: true });
  } catch (err) {
    return card("Convite indisponível", err.message, h("button", { type: "button", onclick: leave }, "Ir para o painel"));
  }
  const what = `Você foi convidado para a empresa ${invite.account_name} como ${ACCOUNT_ROLE_LABEL[invite.role].toLowerCase()}.`;
  const accept = async (body = {}) => {
    const res = await api(`/auth/invites/${encodeURIComponent(token)}/accept`, { method: "POST", body, allow401: true });
    state.user = res.user;
    selectAccount(res.account_id);
    history.replaceState(null, "", `${location.pathname}#/automacoes`);
    toast(`Bem-vindo à ${invite.account_name}`);
  };

  const me = await api("/auth/me", { allow401: true }).catch(() => null);
  if (me) {
    if (me.user.email.toLowerCase() !== invite.email) {
      return card(
        "Convite para outro e-mail",
        `${what} O convite é para ${invite.email}, mas você entrou como ${me.user.email}.`,
        h(
          "button",
          {
            type: "button",
            onclick: async () => {
              await fetch("/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
              state.user = null;
              renderInvite(token);
            },
          },
          `Sair e entrar como ${invite.email}`,
        ),
      );
    }
    return card(
      "Aceitar convite",
      what,
      h(
        "button",
        {
          type: "button",
          onclick: (e) =>
            withBusy(e.currentTarget, async () => {
              await accept();
              await boot();
            }),
        },
        "Aceitar convite",
      ),
    );
  }

  if (invite.has_user) {
    return renderLogin(null, "error", {
      title: "Entre para aceitar o convite",
      lede: `${what} Você já tem conta no Kora com esse e-mail.`,
      email: invite.email,
      afterLogin: () => accept(),
    });
  }

  gateForm({
    title: "Aceitar convite",
    lede: `${what} Crie sua senha para entrar.`,
    fields: [
      h("label", null, "E-mail", h("input", { name: "email", type: "email", value: invite.email, readonly: true })),
      h("label", null, "Seu nome", h("input", { name: "name", autocomplete: "name", required: true })),
      ...passwordFields(),
    ],
    submitLabel: "Criar conta e entrar",
    footer: legalLinks("Ao criar a conta, você concorda com os "),
    onSubmit: async (data, showError) => {
      if (data.get("password") !== data.get("confirm")) return showError("As senhas não são iguais.");
      try {
        await accept({ name: String(data.get("name")), password: String(data.get("password")) });
        await boot();
      } catch (err) {
        showError(err.message);
      }
    },
  });
}

function changePasswordDialog() {
  const errors = h("p", { class: "form-errors", role: "alert" });
  const form = h(
    "form",
    {
      method: "dialog",
      onsubmit: async (e) => {
        if (e.submitter?.value === "cancel") return;
        e.preventDefault();
        errors.textContent = "";
        const d = new FormData(form);
        if (d.get("new_password") !== d.get("confirm")) {
          errors.textContent = "As senhas novas não são iguais.";
          return;
        }
        await withBusy(e.submitter, async () => {
          try {
            await api("/auth/password", {
              method: "POST",
              body: { current_password: String(d.get("current_password")), new_password: String(d.get("new_password")) },
            });
          } catch (err) {
            errors.textContent = err.message;
            return;
          }
          form.reset();
          dialog.close();
          toast("Senha alterada. Os outros aparelhos foram desconectados.");
        });
      },
    },
    h("h2", null, "Alterar senha"),
    h("label", null, "Senha atual", h("input", { name: "current_password", type: "password", autocomplete: "current-password", required: true })),
    h(
      "label",
      null,
      "Nova senha",
      h("span", { class: "hint" }, "Pelo menos 8 caracteres."),
      h("input", { name: "new_password", type: "password", autocomplete: "new-password", minlength: 8, required: true }),
    ),
    h("label", null, "Repita a nova senha", h("input", { name: "confirm", type: "password", autocomplete: "new-password", required: true })),
    errors,
    h(
      "div",
      { class: "actions" },
      h("button", { type: "submit", value: "save" }, "Salvar senha"),
      h("button", { type: "submit", value: "cancel", class: "secondary", formnovalidate: true }, "Cancelar"),
    ),
  );
  const dialog = h("dialog", { "aria-label": "Alterar senha" }, form);
  return dialog;
}

/** Sem nenhuma empresa (ex.: foi removido da única que tinha): cria a própria ou espera um convite. */
function renderFirstAccount() {
  const input = h("input", { id: "account-name", required: true, placeholder: "Ex.: Loja da Ana" });
  const form = h(
    "form",
    {
      onsubmit: async (e) => {
        e.preventDefault();
        await withBusy(e.submitter, async () => {
          const created = await api("/api/accounts", { method: "POST", body: { name: input.value.trim() } });
          selectAccount(created.id);
          location.hash = "#/conexoes";
          await boot();
        });
      },
    },
    h("img", { class: "gate-logo", src: "/panel/kora-wordmark.svg", alt: "Kora" }),
    h("h1", null, "Crie sua empresa"),
    h(
      "p",
      { class: "muted" },
      `Olá, ${state.user.name}. A empresa reúne as conexões do Instagram, as automações e os contatos. Se alguém vai te convidar para uma empresa que já existe, é só abrir o link do convite.`,
    ),
    h("label", { for: "account-name" }, "Nome da empresa", input),
    h("button", { type: "submit" }, "Criar empresa"),
    h("button", { type: "button", class: "quiet", onclick: () => logout() }, "Sair"),
  );
  mount(h("div", { class: "gate" }, form));
  input.focus();
}

function selectAccount(id) {
  state.accountId = id;
  safeSet(localStorage, ACCOUNT_KEY, id);
}

function mount(node) {
  const app = document.getElementById("app");
  app.className = "";
  app.replaceChildren(node);
}

const inviteToken = () => /^#\/convite\/([\w-]+)$/.exec(location.hash)?.[1];

async function boot() {
  const invite = inviteToken();
  if (invite) return renderInvite(invite);
  try {
    if (!state.user) {
      const me = await api("/auth/me", { allow401: true }).catch((err) => (err.status === 401 ? null : Promise.reject(err)));
      if (!me) {
        const status = await api("/auth/status");
        state.signupEnabled = Boolean(status.signup_enabled);
        return status.needs_setup ? renderSetup() : renderLogin();
      }
      state.user = me.user;
    }
    state.accounts = await api("/api/accounts");
  } catch (err) {
    if (err.status !== 401) mount(h("div", { class: "gate" }, h("p", { class: "error" }, `Não foi possível falar com o servidor: ${err.message}`)));
    return;
  }
  if (state.accounts.length === 0) return renderFirstAccount();
  if (!state.accounts.some((a) => a.id === state.accountId)) selectAccount(state.accounts[0].id);
  renderShell();
  route();
}

// ---------------------------------------------------------------- estrutura

function renderShell() {
  const select = h(
    "select",
    {
      id: "account-select",
      onchange: (e) => {
        selectAccount(e.target.value);
        sim.connectionId = null;
        route();
      },
    },
    state.accounts.map((a) => h("option", { value: a.id, selected: a.id === state.accountId }, a.name)),
  );

  const dialog = newAccountDialog();
  const passwordDialog = changePasswordDialog();
  const rail = h(
    "aside",
    { class: "rail" },
    h("div", { class: "wordmark" }, h("img", { src: "/panel/kora-wordmark-white.svg", alt: "Kora" })),
    h(
      "div",
      { class: "account" },
      h("label", { for: "account-select" }, "Empresa"),
      select,
      h("button", { class: "quiet", type: "button", onclick: () => dialog.showModal() }, "+ Nova empresa"),
    ),
    h(
      "nav",
      { class: "nav", "aria-label": "Seções" },
      visibleRoutes().map((r) => h("a", { href: `#/${r.id}`, "data-route": r.id }, r.label)),
    ),
    h(
      "div",
      { class: "me" },
      h("span", { class: "avatar user", "aria-hidden": "true" }, initials(state.user.name)),
      h("div", { class: "me-name" }, h("strong", null, state.user.name), h("small", null, state.user.email)),
      h(
        "div",
        { class: "me-actions" },
        h("button", { class: "quiet", type: "button", onclick: () => passwordDialog.showModal() }, "Alterar senha"),
        h("button", { class: "quiet", type: "button", onclick: () => logout() }, "Sair"),
      ),
    ),
    legalLinks(),
  );

  mount(h("div", { class: "shell" }, rail, h("main", { id: "main", tabindex: "-1" }), dialog, passwordDialog));
}

function newAccountDialog() {
  const input = h("input", { id: "new-account", required: true });
  const dialog = h(
    "dialog",
    { "aria-labelledby": "new-account-title" },
    h(
      "form",
      {
        method: "dialog",
        onsubmit: async (e) => {
          if (e.submitter?.value === "cancel") return;
          e.preventDefault();
          await withBusy(e.submitter, async () => {
            const created = await api("/api/accounts", { method: "POST", body: { name: input.value.trim() } });
            dialog.close();
            selectAccount(created.id);
            toast(`Empresa "${created.name}" criada`);
            location.hash = "#/conexoes";
            await boot();
          });
        },
      },
      h("h2", { id: "new-account-title" }, "Nova empresa"),
      h("p", { class: "muted small" }, "Você vira administrador dela. Útil para agências que atendem vários clientes."),
      h("label", { for: "new-account" }, "Nome", input),
      h(
        "div",
        { class: "actions" },
        h("button", { type: "submit", value: "create" }, "Criar empresa"),
        h("button", { type: "submit", value: "cancel", class: "secondary", formnovalidate: true }, "Cancelar"),
      ),
    ),
  );
  return dialog;
}

function stopPolling() {
  state.stopPolling?.();
  state.stopPolling = null;
}

async function route() {
  stopPolling();
  const id = location.hash.replace(/^#\//, "") || "automacoes";
  const current = visibleRoutes().find((r) => r.id === id) ?? ROUTES[1];
  for (const a of document.querySelectorAll(".nav a")) {
    if (a.dataset.route === current.id) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  const main = document.getElementById("main");
  if (!main) return;
  main.replaceChildren(h("p", { class: "muted" }, "Carregando…"));
  try {
    await current.render(main);
    if (currentAccount()?.status === "suspended" && current.id !== "plataforma") {
      main.prepend(h("p", { class: "notice suspended" }, "Esta empresa está suspensa: dá para consultar, mas nada é enviado nem pode ser alterado. Fale com o suporte do Kora."));
    }
  } catch (err) {
    if (err.status !== 401) main.replaceChildren(h("p", { class: "error-text" }, `Erro ao carregar: ${err.message}`));
  }
}

function pageHead(title, lede, ...actions) {
  return h(
    "header",
    { class: "page-head" },
    h("div", null, h("h1", null, title), lede && h("p", { class: "lede" }, lede)),
    actions.length ? h("div", { class: "actions" }, actions) : null,
  );
}

// ---------------------------------------------------------------- conexões

const CONNECTION_STATUS = {
  active: ["Ativa", "ok"],
  expired: ["Expirada — reconecte", "bad"],
  disconnected: ["Desconectada", "bad"],
};

async function renderConnections(main) {
  const connections = await api(acc("/connections"));

  const connectBtn = h(
    "button",
    {
      type: "button",
      onclick: (e) =>
        withBusy(e.currentTarget, async () => {
          try {
            const { authorize_url } = await api(acc("/connections/instagram/oauth"), { method: "POST" });
            location.href = authorize_url;
          } catch (err) {
            if (err.status === 503) {
              toast("Login do Instagram não configurado: preencha IG_APP_ID, IG_APP_SECRET e PUBLIC_BASE_URL no .env.", "error");
              return;
            }
            throw err;
          }
        }),
    },
    "Conectar com Instagram",
  );
  const sandboxBtn = h(
    "button",
    {
      type: "button",
      class: "secondary",
      onclick: (e) =>
        withBusy(e.currentTarget, async () => {
          const c = await api(acc("/connections/sandbox"), { method: "POST", body: {} });
          toast(`Conta de teste @${c.username} criada`);
          sim.connectionId = c.id;
          route();
        }),
    },
    "Criar conta de teste",
  );

  const list = connections.length
    ? h(
        "ul",
        { class: "rows block" },
        connections.map((c) => {
          const [label, tone] = CONNECTION_STATUS[c.status] ?? [c.status, ""];
          return h(
            "li",
            null,
            h(
              "div",
              { class: "title" },
              `@${c.username ?? c.ig_user_id}`,
              c.sandbox ? h("span", { class: "pill test" }, "Teste") : null,
            ),
            h(
              "div",
              { class: "detail" },
              c.sandbox
                ? h("span", null, "Recebe só comentários do simulador. Nada é enviado ao Instagram.")
                : h(
                    "span",
                    null,
                    "Token ",
                    h("strong", null, c.token_expires_at ? `vence ${ago(c.token_expires_at)}` : "sem validade conhecida"),
                  ),
              c.token_refreshed_at ? h("span", null, `Renovado ${ago(c.token_refreshed_at)}`) : null,
              h("span", null, `ID ${c.ig_user_id}`),
              c.last_refresh_error && c.status !== "active"
                ? h("span", { class: "error-text" }, c.last_refresh_error)
                : null,
            ),
            h("span", { class: `pill ${tone}` }, label),
          );
        }),
      )
    : h(
        "div",
        { class: "block empty" },
        h("h2", null, "Nenhuma conta do Instagram conectada"),
        h(
          "p",
          { class: "muted" },
          "Conecte uma conta profissional para as automações responderem comentários de verdade, ou crie uma conta de teste para experimentar no simulador.",
        ),
      );

  // Conectar o Instagram de verdade é coisa do administrador da empresa; contas de teste, qualquer um cria.
  const admin = isAccountAdmin();
  main.replaceChildren(
    pageHead(
      "Conexões",
      "Contas do Instagram que esta empresa usa para responder comentários e mandar DMs.",
      ...(admin ? [connectBtn, sandboxBtn] : [sandboxBtn]),
    ),
    list,
    admin ? manualTokenForm() : h("p", { class: "muted small" }, "Só administradores da empresa conectam ou trocam a conta do Instagram."),
  );
}

function manualTokenForm() {
  const errors = h("p", { class: "form-errors", role: "alert" });
  const form = h(
    "form",
    {
      class: "form-body",
      onsubmit: async (e) => {
        e.preventDefault();
        errors.textContent = "";
        const data = new FormData(form);
        await withBusy(e.submitter, async () => {
          try {
            await api(acc("/connections/instagram"), {
              method: "POST",
              body: {
                ig_user_id: String(data.get("ig_user_id")).trim(),
                username: String(data.get("username")).trim() || undefined,
                access_token: String(data.get("access_token")).trim(),
              },
            });
          } catch (err) {
            errors.textContent = err.message;
            return;
          }
          toast("Conta conectada");
          route();
        });
      },
    },
    h(
      "fieldset",
      null,
      h(
        "p",
        { class: "muted small" },
        "Use quando o login do Instagram ainda não estiver configurado: gere um token no painel do app da Meta e cole aqui.",
      ),
      h(
        "div",
        { class: "grid-2" },
        h("label", null, "ID da conta profissional", h("input", { name: "ig_user_id", required: true, inputmode: "numeric", pattern: "\\d+" })),
        h("label", null, "Usuário (opcional)", h("input", { name: "username" })),
      ),
      h("label", null, "Access token", h("input", { name: "access_token", required: true, type: "password", autocomplete: "off" })),
      errors,
      h("div", null, h("button", { type: "submit" }, "Conectar com token")),
    ),
  );
  return h("details", { class: "form" }, h("summary", null, "Conectar com token manualmente"), form);
}

// ---------------------------------------------------------------- automações

function summarizeGraph(graph) {
  const nodes = graph?.nodes ?? {};
  const text = (node) => node?.content?.content?.messages?.[0]?.text;
  return {
    publicReplies: nodes.public_reply?.texts ?? [],
    opening: text(nodes.opening),
    openingButton: nodes.opening?.content?.content?.quick_replies?.[0]?.caption,
    dm: text(nodes.dm),
    buttons: nodes.dm?.content?.content?.messages?.[0]?.buttons ?? [],
    tag: nodes.tag?.actions?.find((a) => a.action === "add_tag")?.tag_name,
    followPrompt: text(nodes.follow_prompt),
    custom: !nodes.dm,
  };
}

async function renderAutomations(main) {
  const automations = await api(acc("/automations"));

  const list = automations.length
    ? h(
        "ul",
        { class: "rows block" },
        automations.map((a) => {
          const s = summarizeGraph(a.graph);
          const cfg = a.config ?? {};
          const keywords = cfg.keywords ?? [];
          const toggle = h("input", {
            type: "checkbox",
            role: "switch",
            checked: a.active,
            "aria-label": `Automação ${a.name} ativa`,
            onchange: async (e) => {
              const input = e.currentTarget;
              const result = await withBusy(input, () =>
                api(acc(`/automations/${a.id}`), { method: "PATCH", body: { active: input.checked } }),
              );
              if (!result) input.checked = !input.checked;
              else {
                stateText.textContent = input.checked ? "Ativa" : "Pausada";
                toast(input.checked ? "Automação ativada" : "Automação pausada");
              }
            },
          });
          const stateText = h("span", null, a.active ? "Ativa" : "Pausada");
          return h(
            "li",
            null,
            h(
              "div",
              { class: "detail" },
              h("div", { class: "title" }, a.name),
              h(
                "div",
                null,
                keywords.length
                  ? [cfg.match === "exact" ? "Comentário igual a " : "Comentário com ", keywords.map((k) => h("span", { class: "chip" }, k))]
                  : "Qualquer comentário",
              ),
              h(
                "span",
                cfg.media_ids?.length ? { title: cfg.media_ids.join(", ") } : null,
                cfg.media_ids?.length
                  ? `Só em ${cfg.media_ids.length} ${cfg.media_ids.length === 1 ? "post escolhido" : "posts escolhidos"}`
                  : "Em todos os posts",
              ),
            ),
            s.custom
              ? h("div", { class: "detail" }, "Fluxo personalizado", linkStatsLine(a.link_stats))
              : h(
                  "div",
                  { class: "detail" },
                  s.publicReplies.length ? h("span", null, "Responde no post: ", h("strong", null, s.publicReplies.join(" / "))) : null,
                  s.opening
                    ? h("span", null, "Pergunta no direct: ", h("strong", null, s.opening), ` [${s.openingButton}]`)
                    : null,
                  s.followPrompt ? h("span", null, "Só manda o link para quem segue. Para os outros: ", h("strong", null, s.followPrompt)) : null,
                  h("span", null, s.opening ? "Depois do toque, manda: " : "Manda no direct: ", h("strong", null, s.dm)),
                  s.buttons.length ? h("span", null, "Botões: ", s.buttons.map((b) => h("span", { class: "chip" }, b.caption))) : null,
                  s.tag ? h("span", null, "Marca o contato com ", h("span", { class: "chip" }, s.tag)) : null,
                  linkStatsLine(a.link_stats),
                ),
            h("label", { class: "switch" }, toggle, stateText),
          );
        }),
      )
    : h(
        "div",
        { class: "block empty" },
        h("h2", null, "Nenhuma automação ainda"),
        h("p", { class: "muted" }, "Crie a primeira: escolha as palavras-chave e a mensagem que a pessoa recebe no direct quando comentar."),
      );

  main.replaceChildren(
    pageHead("Automações", "Quando alguém comenta num post, a automação responde no comentário e manda uma mensagem no direct."),
    list,
    automationForm(automations.length === 0),
  );
}

// ---------------------------------------------------------------- seletor de posts

const PRODUCT_LABEL = { REELS: "Reel", FEED: "Post", STORY: "Story", AD: "Anúncio" };

function mediaThumb(m, cls) {
  const src = safeHref(m.thumbnail_url);
  return src
    ? h("img", { class: cls, src, alt: "", loading: "lazy", referrerpolicy: "no-referrer" })
    : h("span", { class: `${cls} empty`, "aria-hidden": "true" }, PRODUCT_LABEL[m.product_type] ?? "Post");
}

/**
 * Campo "em quais posts": todos ou só os escolhidos numa galeria das publicações da conta.
 * O formulário lê os IDs do input escondido `media_ids` (separados por vírgula).
 */
function mediaPicker() {
  const selected = new Map();
  const hidden = h("input", { type: "hidden", name: "media_ids", value: "" });
  const chips = h("div", { class: "media-selected" });
  const chooseBtn = h("button", { type: "button", class: "secondary", onclick: () => openDialog() }, "Escolher posts");
  const pickedArea = h("div", { class: "media-picked", hidden: true }, chips, chooseBtn);

  const radio = (value, label, checked) =>
    h(
      "label",
      { class: "check" },
      h("input", {
        type: "radio",
        name: "media_scope",
        value,
        checked,
        onchange: () => {
          pickedArea.hidden = value === "all";
          sync();
          if (value === "some" && selected.size === 0) openDialog();
        },
      }),
      label,
    );

  function sync() {
    const some = !pickedArea.hidden;
    hidden.value = some ? [...selected.keys()].join(",") : "";
    chips.replaceChildren(
      ...(selected.size
        ? [...selected.values()].map((m) =>
            h(
              "span",
              { class: "media-chip" },
              mediaThumb(m, "media-chip-thumb"),
              h("span", { class: "media-chip-text" }, m.caption ? m.caption.slice(0, 40) : `${PRODUCT_LABEL[m.product_type] ?? "Post"} ${m.id}`),
              h(
                "button",
                {
                  type: "button",
                  class: "quiet",
                  "aria-label": "Tirar este post",
                  onclick: () => {
                    selected.delete(m.id);
                    sync();
                  },
                },
                "×",
              ),
            ),
          )
        : [h("span", { class: "muted small" }, "Nenhum post escolhido ainda.")]),
    );
    chooseBtn.textContent = selected.size ? "Trocar posts" : "Escolher posts";
  }

  const dialog = h("dialog", { class: "media-dialog", "aria-label": "Escolher posts" });

  async function openDialog() {
    const draft = new Map(selected);
    const grid = h("div", { class: "media-grid" });
    const status = h("p", { class: "muted small" }, "Carregando posts…");
    const more = h("button", { type: "button", class: "secondary", hidden: true }, "Carregar mais");
    const counter = h("span", { class: "muted small" });
    const confirm = h("button", { type: "button" }, "Usar estes posts");
    const updateCounter = () => {
      counter.textContent = draft.size === 1 ? "1 post escolhido" : `${draft.size} posts escolhidos`;
      confirm.disabled = draft.size === 0;
    };

    let cursor = null;
    async function load() {
      more.disabled = true;
      try {
        const page = await api(acc(`/instagram/media${cursor ? `?after=${encodeURIComponent(cursor)}` : ""}`));
        status.textContent = page.connection.sandbox
          ? `Posts de exemplo da conta de teste @${page.connection.username}.`
          : `Posts recentes de @${page.connection.username ?? "sua conta"}.`;
        if (!page.items.length && !cursor) status.textContent = "Essa conta ainda não tem posts.";
        for (const m of page.items) grid.append(card(m));
        cursor = page.next;
        more.hidden = !cursor;
      } catch (err) {
        status.textContent = err.message;
        status.className = "error-text";
      } finally {
        more.disabled = false;
      }
    }

    function card(m) {
      const box = h("input", {
        type: "checkbox",
        checked: draft.has(m.id),
        onchange: (e) => {
          if (e.currentTarget.checked) draft.set(m.id, m);
          else draft.delete(m.id);
          updateCounter();
        },
      });
      const when = m.timestamp ? new Date(m.timestamp).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }) : null;
      return h(
        "label",
        { class: "media-card" },
        box,
        mediaThumb(m, "media-thumb"),
        h(
          "span",
          { class: "media-meta" },
          h("span", { class: "pill" }, PRODUCT_LABEL[m.product_type] ?? "Post"),
          when ? h("span", { class: "muted" }, when) : null,
        ),
        h("span", { class: "media-caption" }, m.caption || "Sem legenda"),
      );
    }

    // Plano B: colar o ID de um post (ex.: anúncio ou post antigo que não aparece na lista).
    const manual = h("input", { placeholder: "ID do post", inputmode: "numeric", "aria-label": "ID do post" });
    const addManual = h(
      "button",
      {
        type: "button",
        class: "secondary",
        onclick: () => {
          const id = manual.value.trim();
          if (!id) return;
          draft.set(id, draft.get(id) ?? { id, caption: null, product_type: null, thumbnail_url: null });
          manual.value = "";
          updateCounter();
          toast(`Post ${id} adicionado`);
        },
      },
      "Adicionar",
    );

    more.addEventListener("click", load);
    confirm.addEventListener("click", () => {
      selected.clear();
      for (const [id, m] of draft) selected.set(id, m);
      sync();
      dialog.close();
    });

    dialog.replaceChildren(
      h("h2", null, "Em quais posts a automação vale?"),
      status,
      grid,
      more,
      h("details", { class: "media-manual" }, h("summary", null, "Colar o ID de um post"), h("div", { class: "copy-row" }, manual, addManual)),
      h(
        "div",
        { class: "actions" },
        confirm,
        h("button", { type: "button", class: "secondary", onclick: () => dialog.close() }, "Cancelar"),
        counter,
      ),
    );
    updateCounter();
    dialog.showModal();
    await load();
  }

  sync();
  return h(
    "div",
    { class: "media-field" },
    h("span", { class: "field-label" }, "Em quais posts"),
    h("div", { class: "media-scope" }, radio("all", "Todos os posts e reels", true), radio("some", "Só nos posts que eu escolher", false)),
    pickedArea,
    hidden,
    dialog,
  );
}

/** Cliques no botão de link: quantas das pessoas que receberam tocaram nele. */
function linkStatsLine(stats) {
  if (!stats) return null;
  const { recipients, people_clicked, clicks } = stats;
  if (!recipients) return h("span", null, "Cliques no link: ninguém recebeu ainda");
  const rate = Math.round((people_clicked / recipients) * 100);
  return h(
    "span",
    null,
    "Cliques no link: ",
    h("strong", null, `${people_clicked} de ${recipients} ${recipients === 1 ? "pessoa" : "pessoas"} (${rate}%)`),
    `, ${clicks} ${clicks === 1 ? "toque" : "toques"} no total`,
  );
}

function automationForm(open) {
  const errors = h("p", { class: "form-errors", role: "alert" });
  const openingFields = h(
    "div",
    { class: "grid-2", hidden: true },
    h("label", null, "Pergunta", h("textarea", { name: "opening_text", rows: 2, value: "Oi! Quer que eu te mande o link?" })),
    h("label", null, "Texto do botão", h("input", { name: "opening_button", maxlength: 20, value: "Quero!" })),
  );
  const askFirst = h("input", {
    type: "checkbox",
    name: "ask_first",
    onchange: (e) => {
      openingFields.hidden = !e.currentTarget.checked;
      // A checagem de follow só funciona depois que a pessoa toca num botão.
      if (!e.currentTarget.checked) {
        requireFollow.checked = false;
        followFields.hidden = true;
      }
    },
  });
  const followFields = h(
    "div",
    { class: "grid-2", hidden: true },
    h("label", null, "Pedido para seguir", h("textarea", { name: "follow_text", rows: 2, value: "Para receber o link, siga a gente e toque em “Já sigo” 💙" })),
    h("label", null, "Texto do botão", h("input", { name: "follow_button", maxlength: 20, value: "Já sigo" })),
  );
  const requireFollow = h("input", {
    type: "checkbox",
    name: "require_follow",
    onchange: (e) => {
      followFields.hidden = !e.currentTarget.checked;
      if (e.currentTarget.checked) {
        askFirst.checked = true;
        openingFields.hidden = false;
      }
    },
  });

  const form = h(
    "form",
    {
      class: "form-body",
      onsubmit: async (e) => {
        e.preventDefault();
        errors.textContent = "";
        const d = new FormData(form);
        const str = (k) => String(d.get(k) ?? "").trim();
        const list = (k, sep) => str(k).split(sep).map((x) => x.trim()).filter(Boolean);
        const body = {
          name: str("name") || "Comentário → DM",
          keywords: list("keywords", ","),
          match: str("match"),
          media_ids: list("media_ids", ","),
          public_replies: list("public_replies", "\n"),
          dm: { text: str("dm_text") },
        };
        // Lista vazia significa "todos os posts": não pode acontecer por engano.
        if (d.get("media_scope") === "some" && !body.media_ids.length) {
          errors.textContent = "Escolha pelo menos um post, ou marque “Todos os posts e reels”.";
          return;
        }
        if (!body.public_replies.length) delete body.public_replies;
        if (str("button_caption") || str("button_url")) {
          body.dm.buttons = [{ caption: str("button_caption"), url: str("button_url") }];
        }
        if (askFirst.checked) body.opening = { text: str("opening_text"), button_caption: str("opening_button") };
        if (requireFollow.checked) body.require_follow = { text: str("follow_text"), button_caption: str("follow_button") };
        if (str("tag")) body.tag = str("tag");

        await withBusy(e.submitter, async () => {
          try {
            await api(acc("/automations/comment-to-dm"), { method: "POST", body });
          } catch (err) {
            errors.textContent = `Revise o formulário: ${err.message}`;
            return;
          }
          toast("Automação criada");
          route();
        });
      },
    },
    h(
      "fieldset",
      null,
      h("legend", null, "Quando disparar"),
      h("label", null, "Nome", h("input", { name: "name", placeholder: "Ex.: Link da promoção" })),
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          null,
          "Palavras-chave",
          h("span", { class: "hint" }, "Separe por vírgula. Vazio = qualquer comentário."),
          h("input", { name: "keywords", placeholder: "quero, link, preço" }),
        ),
        h(
          "label",
          null,
          "Como comparar",
          h("span", { class: "hint" }, "Maiúsculas e acentos não importam."),
          h(
            "select",
            { name: "match" },
            h("option", { value: "contains" }, "O comentário contém a palavra"),
            h("option", { value: "exact" }, "O comentário é exatamente a palavra"),
          ),
        ),
      ),
      mediaPicker(),
    ),
    h(
      "fieldset",
      null,
      h("legend", null, "Resposta no post"),
      h(
        "label",
        null,
        "Respostas públicas (opcional)",
        h("span", { class: "hint" }, "Uma por linha; cada comentário recebe uma delas, sorteada. Use {{username}} para o @ da pessoa."),
        h("textarea", { name: "public_replies", rows: 2, placeholder: "Te mandei no direct, @{{username}}! 📩" }),
      ),
    ),
    h(
      "fieldset",
      null,
      h("legend", null, "Mensagem no direct"),
      h("label", { class: "check" }, askFirst, "Perguntar antes de mandar o link"),
      h(
        "p",
        { class: "muted small" },
        "O Instagram só deixa mandar uma mensagem para quem comentou. Com a pergunta, o link vai depois que a pessoa toca no botão, e a conversa fica aberta por 24h.",
      ),
      openingFields,
      h("label", { class: "check" }, requireFollow, "Só mandar o link para quem segue a conta"),
      h(
        "p",
        { class: "muted small" },
        "Quem não segue recebe o pedido para seguir e um botão para tocar depois. O Instagram leva até um minuto para reconhecer um follow novo, então o Kora confere de novo antes de recusar.",
      ),
      followFields,
      h("label", null, "Mensagem", h("textarea", { name: "dm_text", required: true, rows: 3, placeholder: "Oi {{first_name}}! Aqui está o link da promoção:" })),
      h(
        "div",
        { class: "grid-2" },
        h("label", null, "Texto do botão (opcional)", h("input", { name: "button_caption", maxlength: 20, placeholder: "Ver oferta" })),
        h("label", null, "Link do botão", h("input", { name: "button_url", type: "url", placeholder: "https://minhaloja.com/oferta" })),
      ),
      h("label", null, "Marcar contato com a tag (opcional)", h("input", { name: "tag", placeholder: "lead-promo" })),
    ),
    errors,
    h("div", null, h("button", { type: "submit" }, "Criar automação")),
  );
  return h("details", { class: "form", open }, h("summary", null, "Nova automação"), form);
}

// ---------------------------------------------------------------- simulador

const SIM_USERNAME_KEY = "painel.simUsername";

async function renderSimulator(main) {
  const connections = (await api(acc("/connections"))).filter((c) => c.sandbox && c.status === "active");
  if (!connections.length) {
    const btn = h(
      "button",
      {
        type: "button",
        onclick: (e) =>
          withBusy(e.currentTarget, async () => {
            const c = await api(acc("/connections/sandbox"), { method: "POST", body: {} });
            sim.connectionId = c.id;
            route();
          }),
      },
      "Criar conta de teste",
    );
    main.replaceChildren(
      pageHead("Simulador", "Teste suas automações comentando como um seguidor, sem tocar no Instagram de verdade."),
      h(
        "div",
        { class: "block empty" },
        h("h2", null, "Crie uma conta de teste para começar"),
        h("p", { class: "muted" }, "Ela funciona como um perfil do Instagram, mas só recebe comentários daqui e não envia nada para ninguém."),
        btn,
      ),
    );
    return;
  }

  if (!connections.some((c) => c.id === sim.connectionId)) sim.connectionId = connections[0].id;
  sim.username = safeGet(localStorage, SIM_USERNAME_KEY) ?? sim.username;
  sim.signature = "";
  const store = () => connections.find((c) => c.id === sim.connectionId);

  const commentsList = h("ul", { class: "comments", "aria-label": "Comentários do post", "aria-live": "polite" });
  const thread = h("div", { class: "thread", "aria-live": "polite" });
  const phoneHeadName = h("span");
  const phoneCaption = h("p", { class: "phone-caption" });
  const postHeadName = h("span");

  // barra superior
  const connSelect = h(
    "select",
    {
      id: "sim-conn",
      onchange: (e) => {
        sim.connectionId = e.target.value;
        refresh(true);
      },
    },
    connections.map((c) => h("option", { value: c.id, selected: c.id === sim.connectionId }, `@${c.username}`)),
  );
  const mediaInput = h("input", {
    id: "sim-media",
    value: sim.mediaId,
    onchange: (e) => {
      sim.mediaId = e.target.value.trim() || "post-de-teste";
      mediaTitle.textContent = sim.mediaId;
      refresh(true);
    },
  });
  const mediaTitle = h("span", null, sim.mediaId);

  // comentário
  const userInput = h("input", {
    id: "sim-user",
    value: sim.username,
    "aria-label": "Comentar como (usuário)",
    pattern: "[A-Za-z0-9._]{1,30}",
    required: true,
    onchange: (e) => {
      sim.username = e.target.value.trim();
      safeSet(localStorage, SIM_USERNAME_KEY, sim.username);
      refresh(true);
    },
  });
  const commentInput = h("input", { id: "sim-comment", "aria-label": "Comentário", placeholder: "Escreva um comentário…", required: true });
  const commentForm = h(
    "form",
    {
      class: "composer",
      onsubmit: async (e) => {
        e.preventDefault();
        sim.username = userInput.value.trim();
        safeSet(localStorage, SIM_USERNAME_KEY, sim.username);
        await withBusy(e.submitter, async () => {
          await api(acc("/simulate/comment"), {
            method: "POST",
            body: { connection_id: sim.connectionId, username: sim.username, text: commentInput.value, media_id: sim.mediaId },
          });
          commentInput.value = "";
          refresh(true);
        });
      },
    },
    h("div", { class: "at-field" }, userInput),
    commentInput,
    h("button", { type: "submit" }, "Comentar"),
  );

  // direct
  const dmInput = h("input", { "aria-label": "Mensagem no direct", placeholder: "Mensagem…", required: true });
  const dmForm = h(
    "form",
    {
      class: "phone-composer",
      onsubmit: async (e) => {
        e.preventDefault();
        await sendAsUser(e.submitter, { text: dmInput.value });
        dmInput.value = "";
      },
    },
    dmInput,
    h("button", { type: "submit" }, "Enviar"),
  );

  async function sendAsUser(button, { text, quick_reply_payload }) {
    await withBusy(button, async () => {
      await api(acc("/simulate/message"), {
        method: "POST",
        body: { connection_id: sim.connectionId, username: sim.username, text, quick_reply_payload },
      });
      refresh(true);
    });
  }

  function paint() {
    const owner = store()?.username ?? "loja";
    const igsid = `sim-${sim.username.toLowerCase()}`;
    postHeadName.textContent = `@${owner}`;
    phoneHeadName.textContent = `@${owner}`;
    phoneCaption.textContent = `Direct visto por @${sim.username}`;

    // Comentários do post atual, com as respostas públicas logo abaixo de cada um.
    const asc = [...sim.messages].reverse();
    const replies = new Map();
    for (const m of asc) {
      if (m.kind === "comment_reply") {
        const list = replies.get(m.payload?.comment_id) ?? [];
        list.push(m);
        replies.set(m.payload?.comment_id, list);
      }
    }
    commentsList.replaceChildren(
      ...asc
        .filter((m) => m.kind === "comment" && (m.payload?.media_id ?? "post-de-teste") === sim.mediaId)
        .flatMap((c) => [
          commentItem(c.username, c.payload?.text ?? "", c.created_at, false),
          ...(replies.get(c.external_message_id) ?? []).map((r) =>
            commentItem(owner, r.payload?.text ?? "", r.created_at, true, r.status),
          ),
        ]),
    );
    commentsList.scrollTop = commentsList.scrollHeight;

    // Conversa no direct do usuário simulado.
    const dms = asc.filter((m) => m.igsid === igsid && (m.kind === "dm" || m.kind === "private_reply"));
    const lastOutbound = dms.findLast((m) => m.direction === "outbound" && m.status === "sent");
    const answeredAfter = lastOutbound && dms.some((m) => m.direction === "inbound" && m.created_at > lastOutbound.created_at);
    thread.replaceChildren(
      ...(dms.length
        ? dms.map((m) => dmItem(m, m === lastOutbound && !answeredAfter))
        : [h("p", { class: "thread-empty" }, `Quando @${sim.username} comentar uma palavra-chave, a resposta aparece aqui.`)]),
    );
    thread.scrollTop = thread.scrollHeight;
  }

  function commentItem(username, text, when, isReply, status) {
    return h(
      "li",
      { class: `comment ${isReply ? "reply" : ""}` },
      h("span", { class: `avatar ${isReply ? "" : "user"}`, "aria-hidden": "true" }, initials(username)),
      h(
        "p",
        { class: "body" },
        h("span", { class: "who" }, `@${username ?? "?"}`),
        text,
        h(
          "span",
          { class: "when" },
          status === "failed" ? "Falhou ao responder" : status === "unconfirmed" ? "Resposta incerta" : ago(when),
        ),
      ),
    );
  }

  function dmItem(m, quickRepliesActive) {
    if (m.status === "blocked" || m.status === "failed" || m.status === "unconfirmed") {
      const text = {
        blocked: `Não enviada: ${m.error ?? "fora da janela de 24h"}`,
        failed: `Falhou: ${m.error ?? "erro do Instagram"}`,
        // O Instagram respondeu com erro, mas a DM pode ter chegado: o Kora não reenvia para não duplicar.
        unconfirmed: "Entrega incerta: confira no Direct antes de mandar de novo.",
      }[m.status];
      return h("p", { class: `note ${m.status}` }, text);
    }
    const p = m.payload ?? {};
    if (m.direction === "inbound") {
      return h("div", { class: "msg me" }, h("div", { class: "bubble" }, p.text || "(botão tocado)"));
    }
    const msg = p.message ?? p;
    const tpl = msg.attachment?.type === "template" ? msg.attachment.payload : null;
    const image = msg.attachment?.type === "image" ? msg.attachment.payload?.url : null;
    const text = msg.text ?? tpl?.text ?? (image ? "[imagem]" : "");
    const quick = msg.quick_replies ?? [];
    return h(
      "div",
      { class: "msg them" },
      m.kind === "private_reply" ? h("span", { class: "context" }, "Respondeu ao seu comentário") : null,
      h("div", { class: "bubble" }, text),
      tpl?.buttons?.length
        ? h(
            "div",
            { class: "bubble-buttons" },
            tpl.buttons.map((b) =>
              safeHref(b.url)
                ? h("a", { href: safeHref(b.url), target: "_blank", rel: "noopener noreferrer" }, b.title)
                : h("span", null, b.title),
            ),
          )
        : null,
      quick.length && quickRepliesActive
        ? h(
            "div",
            { class: "quick-replies" },
            quick.map((q) =>
              h(
                "button",
                { type: "button", onclick: (e) => sendAsUser(e.currentTarget, { text: q.title, quick_reply_payload: q.payload }) },
                q.title,
              ),
            ),
          )
        : null,
    );
  }

  async function refresh(force) {
    const messages = await api(acc(`/messages?connection_id=${encodeURIComponent(sim.connectionId)}&limit=300`));
    const signature = messages.map((m) => `${m.id}:${m.status}`).join("|");
    if (!force && signature === sim.signature) return;
    sim.signature = signature;
    sim.messages = messages;
    paint();
  }

  main.replaceChildren(
    pageHead("Simulador", "Comente como um seguidor e veja a automação responder no post e no direct."),
    h(
      "div",
      { class: "sim-bar" },
      h("label", { for: "sim-conn" }, "Conta de teste", connSelect),
      h("label", { for: "sim-media" }, "ID do post", mediaInput),
      h("span", { class: "sim-note" }, "Modo de teste: nada é enviado ao Instagram"),
    ),
    h(
      "div",
      { class: "stage" },
      h(
        "section",
        { class: "post", "aria-label": "Post" },
        h("div", { class: "post-head" }, h("span", { class: "avatar", "aria-hidden": "true" }, "IG"), postHeadName),
        h("div", { class: "post-media" }, h("div", null, mediaTitle, h("small", null, "Post de teste"))),
        commentsList,
        commentForm,
      ),
      h(
        "div",
        { class: "phone-wrap" },
        h(
          "section",
          { class: "phone", "aria-label": "Direct" },
          h(
            "div",
            { class: "phone-head" },
            h("span", { class: "avatar", "aria-hidden": "true" }, "IG"),
            h("div", null, phoneHeadName, h("small", null, "Direct")),
          ),
          thread,
          dmForm,
        ),
        phoneCaption,
      ),
    ),
  );

  await refresh(true);
  // O worker processa em segundo plano: atualiza a conversa a cada 1,2 s enquanto o simulador estiver aberto.
  const timer = setInterval(() => refresh(false).catch(() => {}), 1200);
  state.stopPolling = () => clearInterval(timer);
}

// ---------------------------------------------------------------- contatos

async function renderContacts(main) {
  const contacts = await api(acc("/contacts"));
  main.replaceChildren(
    pageHead("Contatos", "Pessoas que comentaram ou mandaram mensagem, com as tags e os campos que as automações gravaram."),
    contacts.length
      ? h(
          "div",
          { class: "block table-wrap" },
          h(
            "table",
            null,
            h("thead", null, h("tr", null, ["Contato", "Tags", "Campos", "Última mensagem", "Conversa aberta até", "Desde"].map((t) => h("th", { scope: "col" }, t)))),
            h(
              "tbody",
              null,
              contacts.map((c) => {
                const fields = Object.entries(c.fields ?? {});
                const windowEnd = c.last_inbound_at ? new Date(new Date(c.last_inbound_at).getTime() + 86400000) : null;
                return h(
                  "tr",
                  null,
                  h("td", null, h("strong", null, `@${c.username ?? c.igsid ?? "?"}`)),
                  h("td", null, (c.tags ?? []).length ? c.tags.map((t) => h("span", { class: "chip" }, t)) : h("span", { class: "muted" }, "—")),
                  h("td", null, fields.length ? fields.map(([k, v]) => h("div", null, `${k}: ${v}`)) : h("span", { class: "muted" }, "—")),
                  h("td", { class: "content" }, c.last_input_text ?? h("span", { class: "muted" }, "—")),
                  h("td", null, windowEnd && windowEnd > new Date() ? dateTime(windowEnd) : h("span", { class: "muted" }, "Fechada")),
                  h("td", null, dateTime(c.created_at)),
                );
              }),
            ),
          ),
        )
      : h(
          "div",
          { class: "block empty" },
          h("h2", null, "Nenhum contato ainda"),
          h("p", { class: "muted" }, "Os contatos aparecem aqui quando alguém comenta num post ou manda uma DM. Use o simulador para gerar os primeiros."),
          h("a", { class: "button", href: "#/simulador" }, "Abrir simulador"),
        ),
  );
}

// ---------------------------------------------------------------- assessoria de imprensa

const PRESS_STATUS = {
  pendente: ["Pendente", ""],
  rascunho: ["E-mail pronto (revisar)", "test"],
  enviado: ["Enviado", "ok"],
  links_prontos: ["Links prontos", "test"],
  respondeu: ["Respondeu", "ok"],
  descartado: ["Descartado", ""],
  erro: ["Erro", "bad"],
};
const PRESS_TYPE = { jornalista: "Jornalista", portal: "Portal", radio: "Rádio", revista: "Revista", podcast: "Podcast", banda: "Banda", outro: "Outro" };

/** CSV simples (vírgula ou ponto e vírgula, aspas opcionais). Aceita o cabeçalho da planilha modelo. */
function parseCsv(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const sep = (firstLine.match(/;/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? ";" : ",";
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...data] = rows.filter((r) => r.some((c) => c.trim()));
  if (!header) return [];
  const ALIAS = { nome: "name", veiculo: "outlet", "veículo": "outlet", tipo: "type", "e-mail": "email", x_usuario: "x_handle", x: "x_handle", gancho: "hook", fonte: "source_url", url_fonte: "source_url", observacoes: "notes", "observações": "notes" };
  const keys = header.map((k) => { const n = k.trim().toLowerCase(); return ALIAS[n] ?? n; });
  const allowed = ["name", "outlet", "type", "email", "whatsapp", "x_handle", "hook", "source_url", "notes"];
  return data.map((cells) => {
    const c = {};
    keys.forEach((k, i) => { if (allowed.includes(k) && cells[i]?.trim()) c[k] = cells[i].trim(); });
    if (c.type) {
      const t = c.type.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
      c.type = PRESS_TYPE[t] ? t : "outro";
    }
    return c;
  }).filter((c) => c.name);
}

async function renderPress(main) {
  const filter = sessionStorage.getItem("imprensa.filtro") ?? "";
  const [contacts, summary, settings] = await Promise.all([
    api(acc(`/press/contacts${filter ? `?status=${filter}` : ""}`)),
    api(acc("/press/summary")),
    api(acc("/press/settings")),
  ]);

  async function setStatus(select, c) {
    await withBusy(select, async () => {
      await api(acc(`/press/contacts/${c.id}`), { method: "PATCH", body: { status: select.value } });
      toast(`${c.name}: ${PRESS_STATUS[select.value][0]}`);
      route();
    });
  }
  async function remove(button, c) {
    if (!confirm(`Apagar o contato ${c.name}?`)) return;
    await withBusy(button, async () => {
      await api(acc(`/press/contacts/${c.id}`), { method: "DELETE" });
      toast(`${c.name} apagado`);
      route();
    });
  }

  const total = Object.entries(summary).filter(([k]) => k !== "enviados_hoje").reduce((a, [, n]) => a + n, 0);
  const counters = h(
    "div",
    { class: "block press-summary" },
    h("span", null, h("strong", null, String(total)), " contatos"),
    h("span", null, h("strong", null, String(summary.pendente)), " pendentes"),
    h("span", null, h("strong", null, String(summary.rascunho)), " e-mails para revisar"),
    h("span", null, h("strong", null, String(summary.enviado + summary.respondeu)), " já receberam"),
    h("span", null, h("strong", null, String(summary.respondeu)), " responderam"),
    h("span", null, h("strong", null, String(summary.enviados_hoje)), " hoje"),
  );

  const filterSelect = h(
    "select",
    {
      "aria-label": "Filtrar por situação",
      onchange: (e) => { safeSet(sessionStorage, "imprensa.filtro", e.currentTarget.value || null); route(); },
    },
    h("option", { value: "", selected: !filter }, "Todas as situações"),
    Object.entries(PRESS_STATUS).map(([v, [l]]) => h("option", { value: v, selected: filter === v }, `${l} (${summary[v]})`)),
  );

  const table = contacts.length
    ? h(
        "div",
        { class: "block table-wrap" },
        h(
          "table",
          null,
          h("thead", null, h("tr", null, ["Contato", "Canais", "Gancho", "Situação", "Enviado", ""].map((t) => h("th", { scope: "col" }, t)))),
          h(
            "tbody",
            null,
            contacts.map((c) =>
              h(
                "tr",
                null,
                h("td", null, h("strong", null, c.name), h("div", { class: "muted" }, [c.outlet, PRESS_TYPE[c.type]].filter(Boolean).join(" · "))),
                h(
                  "td",
                  null,
                  c.email ? h("div", null, c.email) : null,
                  c.whatsapp ? h("div", { class: "muted" }, `WhatsApp ${c.whatsapp}`) : null,
                  c.x_handle ? h("div", { class: "muted" }, `X @${c.x_handle}`) : null,
                  !c.email && !c.whatsapp && !c.x_handle ? h("span", { class: "muted" }, "—") : null,
                ),
                h(
                  "td",
                  { class: "content" },
                  c.hook ?? h("span", { class: "muted" }, "—"),
                  c.body ? pressEmailEditor(c) : c.subject ? h("div", { class: "muted small" }, `Assunto: ${c.subject}`) : null,
                  c.last_error ? h("div", { class: "error-text small" }, c.last_error) : null,
                ),
                h(
                  "td",
                  null,
                  h(
                    "select",
                    { "aria-label": `Situação de ${c.name}`, onchange: (e) => setStatus(e.currentTarget, c) },
                    Object.entries(PRESS_STATUS).map(([v, [l]]) => h("option", { value: v, selected: c.status === v }, l)),
                  ),
                ),
                h("td", null, c.sent_at ? dateTime(c.sent_at) : h("span", { class: "muted" }, "—")),
                h("td", { class: "row-actions" }, h("button", { type: "button", class: "quiet", onclick: (e) => remove(e.currentTarget, c) }, "Apagar")),
              ),
            ),
          ),
        ),
      )
    : h(
        "div",
        { class: "block empty" },
        h("h2", null, filter ? "Nenhum contato nesta situação" : "Nenhum contato de imprensa ainda"),
        h("p", { class: "muted" }, "Cadastre um contato abaixo ou importe a lista de uma planilha (CSV)."),
      );

  const addErrors = h("p", { class: "form-errors", role: "alert" });
  const addForm = h(
    "form",
    {
      class: "form-body",
      onsubmit: async (e) => {
        e.preventDefault();
        addErrors.textContent = "";
        const d = Object.fromEntries([...new FormData(addForm)].map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v));
        await withBusy(e.submitter, async () => {
          try {
            const res = await api(acc("/press/contacts"), { method: "POST", body: d });
            toast(res.created ? `${d.name} cadastrado` : "Esse e-mail já está na lista", res.created ? "info" : "error");
          } catch (err) {
            addErrors.textContent = err.message;
            return;
          }
          route();
        });
      },
    },
    h(
      "fieldset",
      null,
      h(
        "div",
        { class: "grid-2" },
        h("label", null, "Nome", h("input", { name: "name", required: true, maxlength: 160 })),
        h("label", null, "Veículo", h("span", { class: "hint" }, "Portal, rádio, revista ou banda."), h("input", { name: "outlet", maxlength: 160 })),
        h("label", null, "Tipo", h("select", { name: "type" }, Object.entries(PRESS_TYPE).map(([v, l]) => h("option", { value: v, selected: v === "portal" }, l)))),
        h("label", null, "E-mail", h("input", { name: "email", type: "email", maxlength: 255 })),
        h("label", null, "WhatsApp", h("span", { class: "hint" }, "Com DDD, ex.: 31 99999-0000."), h("input", { name: "whatsapp", maxlength: 30 })),
        h("label", null, "Usuário no X", h("input", { name: "x_handle", maxlength: 60 })),
      ),
      h("label", null, "Gancho", h("span", { class: "hint" }, "Por que o assunto interessa a esse contato. A IA usa isso para personalizar o e-mail."), h("input", { name: "hook", maxlength: 500 })),
    ),
    addErrors,
    h("div", null, h("button", { type: "submit" }, "Cadastrar contato")),
  );

  const csvInput = h("textarea", { name: "csv", rows: 6, placeholder: "nome,veiculo,tipo,email,whatsapp,x_usuario,gancho\nAna,Roque Reverso,jornalista,ana@exemplo.com,,,Cobre rock clássico" });
  const importForm = h(
    "form",
    {
      class: "form-body",
      onsubmit: async (e) => {
        e.preventDefault();
        const items = parseCsv(csvInput.value);
        if (!items.length) return toast("Não achei contatos. Confira se a primeira linha tem os nomes das colunas.", "error");
        await withBusy(e.submitter, async () => {
          const res = await api(acc("/press/contacts"), { method: "POST", body: { contacts: items.slice(0, 1000) } });
          toast(`${res.created} importados${res.skipped ? `, ${res.skipped} já estavam na lista` : ""}`);
          route();
        });
      },
    },
    h(
      "label",
      null,
      "Cole aqui o CSV",
      h("span", { class: "hint" }, "No Google Planilhas: Arquivo → Fazer download → CSV, abra o arquivo e cole o conteúdo. A primeira linha precisa ter os nomes das colunas (nome, veiculo, tipo, email, whatsapp, x_usuario, gancho)."),
      csvInput,
    ),
    h(
      "div",
      null,
      h("input", {
        type: "file",
        accept: ".csv,text/csv",
        "aria-label": "Escolher arquivo CSV",
        onchange: async (e) => { const f = e.currentTarget.files?.[0]; if (f) csvInput.value = await f.text(); },
      }),
    ),
    h("div", null, h("button", { type: "submit" }, "Importar contatos")),
  );

  main.replaceChildren(
    pageHead(
      "Imprensa",
      "Contatos que vão receber o release. O agente do n8n pega os pendentes, escreve o e-mail personalizado e marca aqui o que fez.",
      filterSelect,
      h("button", { type: "button", class: "secondary", onclick: () => route() }, "Atualizar"),
    ),
    pressRunBar(settings),
    pressSettingsSection(settings),
    counters,
    table,
    h("details", { class: "form", open: !total }, h("summary", null, "Cadastrar contato"), addForm),
    h("details", { class: "form" }, h("summary", null, "Importar planilha (CSV)"), importForm),
  );
}

/** Assunto e texto do e-mail de um contato, para ler e corrigir antes do envio. */
function pressEmailEditor(c) {
  const subject = h("input", { value: c.subject ?? "", maxlength: 200, "aria-label": `Assunto do e-mail para ${c.name}` });
  const body = h("textarea", { rows: 12, maxlength: 10000, "aria-label": `Texto do e-mail para ${c.name}` }, c.body ?? "");
  const save = h("button", { type: "button" }, "Salvar texto");
  save.addEventListener("click", () =>
    withBusy(save, async () => {
      await api(acc(`/press/contacts/${c.id}`), { method: "PATCH", body: { subject: subject.value, body: body.value } });
      toast(`E-mail de ${c.name} salvo.`);
    }),
  );
  return h(
    "details",
    { class: "press-email" },
    h("summary", null, "Ver e-mail"),
    h("label", null, "Assunto", subject),
    h("label", null, "Texto", body),
    h("div", null, save),
  );
}

const PRESS_WEEKDAYS = [[1, "Seg"], [2, "Ter"], [3, "Qua"], [4, "Qui"], [5, "Sex"], [6, "Sáb"], [0, "Dom"]];

/** "Seg, Qua e Sex" a partir de [1, 3, 5]. */
function pressDaysLabel(days) {
  const names = PRESS_WEEKDAYS.filter(([n]) => (days ?? []).includes(n)).map(([, l]) => l);
  if (names.length === 7) return "todo dia";
  if (!names.length) return "nenhum dia";
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} e ${names.at(-1)}`;
}

/** Quando o agente roda: horário automático, última execução e o botão "Rodar agora". */
function pressRunBar(settings) {
  const configured = Boolean(settings.release && settings.nome_portal);
  const parts = [];
  if (settings.em_andamento) parts.push(`Rodando desde ${dateTime(settings.run_started_at)}.`);
  else if (settings.run_requested_at) parts.push("Pedido feito: o agente começa em até 5 minutos.");
  else if (settings.run_started_at) parts.push(`Última execução: ${dateTime(settings.run_started_at)}.`);
  else parts.push("O agente ainda não rodou.");
  parts.push(settings.envio_automatico ? `Roda sozinho ${pressDaysLabel(settings.dias_envio) === "todo dia" ? "todo dia" : `em ${pressDaysLabel(settings.dias_envio)}`} às ${settings.horario_envio} (Brasília).` : "Horário automático desligado.");
  parts.push(settings.modo === "enviar" ? "Modo: enviar." : "Modo: rascunho (nada sai sem revisão).");

  const run = h("button", { type: "button", disabled: settings.em_andamento || !!settings.run_requested_at || !configured }, "Rodar agora");
  run.addEventListener("click", () =>
    withBusy(run, async () => {
      await api(acc("/press/run"), { method: "POST", body: {} });
      toast(settings.modo === "enviar" ? "Pedido feito. O agente começa a enviar em até 5 minutos." : "Pedido feito. Em até 5 minutos os e-mails começam a aparecer aqui para revisar.");
      route();
    }),
  );
  return h(
    "div",
    { class: "block press-run" },
    h("div", null, h("strong", null, "Agente"), " ", h("span", null, parts.join(" "))),
    settings.run_error ? h("p", { class: "form-errors", role: "alert" }, `A última execução parou: ${settings.run_error}`) : null,
    !configured ? h("p", { class: "muted small" }, "Preencha a mensagem abaixo para liberar o agente.") : null,
    h("div", null, run),
  );
}

/** Mensagem da campanha e ritmo de envio. O agente do n8n lê isto antes de cada execução. */
function pressSettingsSection(settings) {
  const configured = Boolean(settings.release && settings.nome_portal);
  const errors = h("p", { class: "form-errors", role: "alert" });
  const preview = h("pre", { class: "press-preview" });
  const text = (name, label, hint, attrs = {}) =>
    h("label", null, label, hint ? h("span", { class: "hint" }, hint) : null, h("input", { name, value: settings[name] ?? "", ...attrs }));
  const area = (name, label, hint, rows) =>
    h("label", null, label, hint ? h("span", { class: "hint" }, hint) : null, h("textarea", { name, rows, oninput: () => updatePreview() }, settings[name] ?? ""));
  const num = (name, label, hint, min, max) => text(name, label, hint, { type: "number", min, max, required: true });

  const form = h(
    "form",
    {
      class: "form-body",
      oninput: () => updatePreview(),
      onsubmit: async (e) => {
        e.preventDefault();
        errors.textContent = "";
        const fd = new FormData(form);
        const body = Object.fromEntries(fd);
        body.dias_envio = fd.getAll("dias_envio").map(Number);
        await withBusy(e.submitter, async () => {
          try {
            await api(acc("/press/settings"), { method: "PUT", body });
          } catch (err) {
            errors.textContent = err.message;
            return;
          }
          toast("Mensagem e envio salvos. O agente usa na próxima execução.");
          route();
        });
      },
    },
    h(
      "fieldset",
      null,
      h("legend", null, "Mensagem"),
      h(
        "div",
        { class: "grid-2" },
        text("nome_portal", "Nome do portal", null, { maxlength: 120 }),
        text("site", "Link do portal", "Começando com https://", { type: "url", maxlength: 300 }),
        text("remetente", "Quem assina", "Nome que aparece como remetente.", { maxlength: 120 }),
        text("email_remetente", "E-mail do portal", "De onde os e-mails saem (o mesmo conectado no n8n).", { type: "email", maxlength: 200 }),
        text("assunto_padrao", "Assunto padrão", "Usado quando a IA não responder. Normalmente ela escreve um assunto para cada contato.", { maxlength: 200 }),
      ),
      area("release", "Release", "O texto principal do e-mail. A IA escreve uma abertura para cada contato e coloca este texto logo depois.", 9),
      area("assinatura", "Assinatura", "Vai no fim do e-mail. Deixe a frase de descadastro para não cair no spam.", 4),
    ),
    h(
      "fieldset",
      null,
      h("legend", null, "Envio"),
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          null,
          "Modo",
          h("span", { class: "hint" }, "Rascunho deixa cada e-mail pronto aqui na lista para você ler e corrigir. Enviar manda pelo e-mail do portal, começando pelos já revisados."),
          h("select", { name: "modo" }, h("option", { value: "rascunho", selected: settings.modo !== "enviar" }, "Rascunho (revisar antes)"), h("option", { value: "enviar", selected: settings.modo === "enviar" }, "Enviar direto")),
        ),
        h(
          "label",
          null,
          "Modelo de IA",
          h("span", { class: "hint" }, "Pelo Asimov Prisma. O Haiku é mais rápido e gasta menos da assinatura."),
          h("select", { name: "modelo" }, h("option", { value: "claude-haiku-5.5", selected: settings.modelo !== "claude-sonnet-5.5" }, "Claude Haiku 5.5"), h("option", { value: "claude-sonnet-5.5", selected: settings.modelo === "claude-sonnet-5.5" }, "Claude Sonnet 5.5")),
        ),
        text("inicio_envios", "Primeiro dia de envio", "O limite diário sobe a cada semana contando desta data.", { type: "date" }),
        num("limite_inicial", "E-mails por dia na 1ª semana", null, 0, 2000),
        num("aumento_semanal", "Aumento por semana", "Quantos e-mails a mais por dia a cada semana.", 0, 500),
        num("limite_maximo", "Teto de e-mails por dia", "Confira com a Hostinger o limite diário do plano do e-mail do portal.", 0, 2000),
        num("lote_sem_email", "Contatos sem e-mail por execução", "Quem só tem WhatsApp ou X: o agente prepara a mensagem para você enviar à mão.", 0, 500),
        num("espera_segundos", "Pausa entre contatos (segundos)", "Pausas maiores parecem envio humano e ajudam a não cair no spam.", 10, 3600),
        h(
          "label",
          null,
          "Rodar sozinho",
          h("span", { class: "hint" }, "O agente roda uma vez em cada dia marcado abaixo, no horário ao lado e no modo escolhido acima."),
          h("select", { name: "envio_automatico" }, h("option", { value: "false", selected: !settings.envio_automatico }, "Não, só quando eu clicar em Rodar agora"), h("option", { value: "true", selected: !!settings.envio_automatico }, "Sim, nos dias e no horário escolhidos")),
        ),
        text("horario_envio", "Horário (Brasília)", "Ele começa em até 5 minutos depois deste horário.", { type: "time", required: true }),
      ),
      h(
        "div",
        { class: "press-days", role: "group", "aria-label": "Dias em que roda sozinho" },
        h("span", null, "Dias em que roda sozinho"),
        ...PRESS_WEEKDAYS.map(([n, label]) =>
          h("label", null, h("input", { type: "checkbox", name: "dias_envio", value: String(n), checked: (settings.dias_envio ?? [1, 2, 3, 4, 5]).includes(n) }), label),
        ),
      ),
    ),
    h("h3", null, "Prévia do e-mail"),
    h("p", { class: "muted small" }, "Exemplo para um portal. A abertura em [colchetes] a IA escreve para cada contato."),
    preview,
    errors,
    h("div", null, h("button", { type: "submit" }, "Salvar mensagem e envio")),
  );

  function updatePreview() {
    const d = Object.fromEntries(new FormData(form));
    const paragraphs = [
      "Olá, equipe Portal Exemplo!",
      "[Abertura escrita pela IA: por que o assunto interessa a esse veículo.]",
      d.release?.trim() || "(release vazio)",
      d.assinatura?.trim() || "(assinatura vazia)",
    ];
    preview.textContent = `Assunto: ${d.assunto_padrao?.trim() || "(a IA escreve um para cada contato)"}\n\n${paragraphs.join("\n\n")}`;
  }
  updatePreview();

  return h(
    "details",
    { class: "form", open: !configured },
    h("summary", null, configured ? "Mensagem e envio" : "Mensagem e envio (falta configurar)"),
    form,
  );
}

// ---------------------------------------------------------------- mensagens

const KIND = { comment: "Comentário", comment_reply: "Resposta pública", private_reply: "Resposta privada", dm: "Direct" };
const STATUS = {
  received: ["Recebida", ""],
  sent: ["Enviada", "ok"],
  failed: ["Falhou", "bad"],
  blocked: ["Bloqueada", "test"],
  pending: ["Enviando", ""],
};

function kindLabel(m) {
  if (m.kind === "dm") return m.direction === "inbound" ? "Direct recebido" : "Direct enviado";
  return KIND[m.kind] ?? m.kind;
}

function messageText(m) {
  const p = m.payload ?? {};
  if (m.kind === "comment" || m.kind === "comment_reply" || m.direction === "inbound") return p.text ?? "";
  const msg = p.message ?? p;
  const tpl = msg.attachment?.type === "template" ? msg.attachment.payload : null;
  const parts = [msg.text ?? tpl?.text ?? (msg.attachment?.type === "image" ? "[imagem]" : "")];
  if (tpl?.buttons?.length) parts.push(`[${tpl.buttons.map((b) => b.title).join("] [")}]`);
  if (msg.quick_replies?.length) parts.push(`(${msg.quick_replies.map((q) => q.title).join(", ")})`);
  return parts.filter(Boolean).join(" ");
}

async function renderMessages(main) {
  const messages = await api(acc("/messages?limit=200"));
  main.replaceChildren(
    pageHead("Mensagens", "Tudo o que entrou e saiu: comentários, respostas e DMs, com o motivo quando algo não foi enviado.",
      h("button", { type: "button", class: "secondary", onclick: () => route() }, "Atualizar")),
    messages.length
      ? h(
          "div",
          { class: "block table-wrap" },
          h(
            "table",
            null,
            h("thead", null, h("tr", null, ["Quando", "Contato", "Tipo", "Situação", "Conteúdo"].map((t) => h("th", { scope: "col" }, t)))),
            h(
              "tbody",
              null,
              messages.map((m) => {
                const [label, tone] = STATUS[m.status] ?? [m.status, ""];
                return h(
                  "tr",
                  null,
                  h("td", { title: dateTime(m.created_at) }, ago(m.created_at)),
                  h("td", null, m.username ? `@${m.username}` : (m.igsid ?? "—")),
                  h("td", null, kindLabel(m)),
                  h("td", null, h("span", { class: `pill ${tone}` }, label)),
                  h(
                    "td",
                    { class: "content" },
                    messageText(m),
                    m.error ? h("div", { class: "error-text small" }, m.error) : null,
                  ),
                );
              }),
            ),
          ),
        )
      : h(
          "div",
          { class: "block empty" },
          h("h2", null, "Nenhuma mensagem ainda"),
          h("p", { class: "muted" }, "As mensagens aparecem aqui assim que a primeira automação responder alguém."),
        ),
  );
}

// ---------------------------------------------------------------- equipe da empresa

async function renderTeam(main) {
  const admin = isAccountAdmin();
  const account = currentAccount();
  const [members, invites] = await Promise.all([api(acc("/members")), admin ? api(acc("/invites")) : Promise.resolve([])]);

  async function changeRole(select, m) {
    const role = select.value;
    const ok = await withBusy(select, () => api(acc(`/members/${m.user_id}`), { method: "PATCH", body: { role } }));
    if (!ok) {
      select.value = m.role;
      return;
    }
    m.role = role;
    toast(`${m.name} agora é ${ACCOUNT_ROLE_LABEL[role].toLowerCase()}`);
  }

  async function remove(button, m) {
    const self = m.user_id === state.user.id;
    if (!confirm(self ? `Sair da empresa ${account.name}? Você perde o acesso a ela.` : `Remover ${m.name} da empresa ${account.name}?`)) return;
    await withBusy(button, async () => {
      await api(acc(`/members/${m.user_id}`), { method: "DELETE" });
      toast(self ? `Você saiu de ${account.name}` : `${m.name} foi removido da empresa`);
      if (self) {
        selectAccount(null);
        await boot();
      } else route();
    });
  }

  const membersTable = h(
    "div",
    { class: "block table-wrap" },
    h(
      "table",
      null,
      h("thead", null, h("tr", null, ["Pessoa", "Papel", "Último acesso", ""].map((t) => h("th", { scope: "col" }, t)))),
      h(
        "tbody",
        null,
        members.length ? null : h("tr", null, h("td", { colspan: 4, class: "muted" }, "Ninguém nesta empresa ainda. Convide a primeira pessoa abaixo.")),
        members.map((m) => {
          const self = m.user_id === state.user.id;
          return h(
            "tr",
            null,
            h(
              "td",
              null,
              h("strong", null, m.name),
              self ? [" ", h("span", { class: "chip" }, "você")] : null,
              h("div", { class: "muted" }, m.email),
              m.disabled ? h("span", { class: "pill bad" }, "Desativado") : null,
            ),
            h(
              "td",
              null,
              admin
                ? h(
                    "select",
                    { "aria-label": `Papel de ${m.name}`, onchange: (e) => changeRole(e.currentTarget, m) },
                    Object.entries(ACCOUNT_ROLE_LABEL).map(([v, l]) => h("option", { value: v, selected: m.role === v }, l)),
                  )
                : ACCOUNT_ROLE_LABEL[m.role],
            ),
            h("td", null, m.last_login_at ? ago(m.last_login_at) : h("span", { class: "muted" }, "Nunca entrou")),
            h(
              "td",
              { class: "row-actions" },
              admin || self
                ? h("button", { type: "button", class: "quiet", onclick: (e) => remove(e.currentTarget, m) }, self ? "Sair da empresa" : "Remover")
                : null,
            ),
          );
        }),
      ),
    ),
  );

  main.replaceChildren(
    pageHead(
      "Equipe",
      admin
        ? `Quem trabalha na empresa ${account.name}. Administradores convidam pessoas e conectam o Instagram; membros operam automações, contatos e mensagens.`
        : `Quem trabalha na empresa ${account.name}. Só administradores convidam pessoas.`,
    ),
    membersTable,
    ...(admin ? invitesSection(invites).filter(Boolean) : []),
  );
}

function invitesSection(invites) {
  async function revoke(button, i) {
    await withBusy(button, async () => {
      await api(acc(`/invites/${i.id}`), { method: "DELETE" });
      toast(`Convite para ${i.email} cancelado`);
      route();
    });
  }

  const pending = invites.length
    ? h(
        "div",
        { class: "block table-wrap" },
        h(
          "table",
          null,
          h("thead", null, h("tr", null, ["Convite pendente", "Papel", "Vale até", ""].map((t) => h("th", { scope: "col" }, t)))),
          h(
            "tbody",
            null,
            invites.map((i) =>
              h(
                "tr",
                null,
                h("td", null, h("strong", null, i.email), i.invited_by ? h("div", { class: "muted" }, `por ${i.invited_by}`) : null),
                h("td", null, ACCOUNT_ROLE_LABEL[i.role]),
                h("td", null, dateTime(i.expires_at)),
                h("td", { class: "row-actions" }, h("button", { type: "button", class: "quiet", onclick: (e) => revoke(e.currentTarget, i) }, "Cancelar")),
              ),
            ),
          ),
        ),
      )
    : null;

  const result = h("div", { class: "invite-result", hidden: true });
  const errors = h("p", { class: "form-errors", role: "alert" });
  const form = h(
    "form",
    {
      class: "form-body",
      onsubmit: async (e) => {
        e.preventDefault();
        errors.textContent = "";
        const d = new FormData(form);
        const body = { email: String(d.get("email")).trim(), role: String(d.get("role")) };
        await withBusy(e.submitter, async () => {
          let created;
          try {
            created = await api(acc("/invites"), { method: "POST", body });
          } catch (err) {
            errors.textContent = err.message;
            return;
          }
          form.reset();
          showInviteLink(result, created);
        });
      },
    },
    h(
      "fieldset",
      null,
      h(
        "div",
        { class: "grid-2" },
        h("label", null, "E-mail da pessoa", h("input", { name: "email", type: "email", required: true, autocomplete: "off" })),
        h(
          "label",
          null,
          "Papel",
          h("span", { class: "hint" }, "Administradores também convidam e conectam o Instagram."),
          h("select", { name: "role" }, h("option", { value: "member" }, "Membro"), h("option", { value: "admin" }, "Administrador")),
        ),
      ),
    ),
    errors,
    h("div", null, h("button", { type: "submit" }, "Gerar link de convite")),
    result,
  );
  return [pending, h("details", { class: "form", open: !invites.length }, h("summary", null, "Convidar pessoa"), form)];
}

/** O Kora ainda não manda e-mail: o admin copia o link e envia (WhatsApp, e-mail…). */
function showInviteLink(container, invite) {
  const input = h("input", { readonly: true, value: invite.url, "aria-label": "Link do convite", onfocus: (e) => e.currentTarget.select() });
  container.replaceChildren(
    h("p", null, h("strong", null, `Convite criado para ${invite.email}.`), " Mande este link para a pessoa. Ele vale por 7 dias e só funciona com esse e-mail."),
    h(
      "div",
      { class: "copy-row" },
      input,
      h(
        "button",
        {
          type: "button",
          class: "secondary",
          onclick: async () => {
            try {
              await navigator.clipboard.writeText(invite.url);
              toast("Link copiado");
            } catch {
              input.select();
              toast("Selecione o link e copie com Ctrl+C", "error");
            }
          },
        },
        "Copiar link",
      ),
    ),
  );
  container.hidden = false;
  input.select();
}

// ---------------------------------------------------------------- plataforma (só o super-admin)

const PLATFORM_ROLE_LABEL = { superadmin: "Super-admin", user: "Cliente" };

async function renderPlatform(main) {
  const [accounts, users] = await Promise.all([api("/api/platform/accounts"), api("/api/users")]);
  const editDialog = h("dialog", { "aria-label": "Editar pessoa" });

  async function setStatus(button, a, status) {
    if (status === "suspended" && !confirm(`Suspender ${a.name}? A empresa fica só leitura e o Kora para de responder no Instagram dela.`)) return;
    await withBusy(button, async () => {
      await api(`/api/platform/accounts/${a.id}`, { method: "PATCH", body: { status } });
      const mine = state.accounts.find((x) => x.id === a.id);
      if (mine) mine.status = status;
      toast(status === "suspended" ? `${a.name} suspensa` : `${a.name} reativada`);
      route();
    });
  }

  function openEdit(u) {
    const errors = h("p", { class: "form-errors", role: "alert" });
    const isSelf = u.id === state.user.id;
    const form = h(
      "form",
      {
        method: "dialog",
        onsubmit: async (e) => {
          if (e.submitter?.value === "cancel") return;
          e.preventDefault();
          errors.textContent = "";
          const d = new FormData(form);
          const body = { name: String(d.get("name")).trim(), role: isSelf ? undefined : String(d.get("role")) };
          const newPassword = String(d.get("password") ?? "");
          if (newPassword) body.password = newPassword;
          await withBusy(e.submitter, async () => {
            try {
              await api(`/api/users/${u.id}`, { method: "PATCH", body });
            } catch (err) {
              errors.textContent = err.message;
              return;
            }
            editDialog.close();
            toast(newPassword ? `Dados de ${body.name} salvos e senha redefinida` : `Dados de ${body.name} salvos`);
            route();
          });
        },
      },
      h("h2", null, `Editar ${u.name}`),
      h("label", null, "Nome", h("input", { name: "name", value: u.name, required: true })),
      isSelf
        ? h("p", { class: "muted small" }, "Você não pode mudar o próprio papel.")
        : h(
            "label",
            null,
            "Papel na plataforma",
            h("span", { class: "hint" }, "Super-admin vê e administra todas as empresas."),
            h(
              "select",
              { name: "role" },
              Object.entries(PLATFORM_ROLE_LABEL).map(([v, l]) => h("option", { value: v, selected: u.role === v }, l)),
            ),
          ),
      h(
        "label",
        null,
        "Nova senha (opcional)",
        h("span", { class: "hint" }, "Preencha só para redefinir. A pessoa será desconectada dos aparelhos."),
        h("input", { name: "password", type: "password", autocomplete: "new-password", minlength: 8 }),
      ),
      errors,
      h(
        "div",
        { class: "actions" },
        h("button", { type: "submit", value: "save" }, "Salvar"),
        h("button", { type: "submit", value: "cancel", class: "secondary", formnovalidate: true }, "Cancelar"),
      ),
    );
    editDialog.replaceChildren(form);
    editDialog.showModal();
  }

  async function toggleDisabled(button, u) {
    const disabled = !u.disabled;
    await withBusy(button, async () => {
      await api(`/api/users/${u.id}`, { method: "PATCH", body: { disabled } });
      toast(disabled ? `Acesso de ${u.name} desativado` : `Acesso de ${u.name} reativado`);
      route();
    });
  }

  const companies = h(
    "div",
    { class: "block table-wrap" },
    h(
      "table",
      null,
      h(
        "thead",
        null,
        h("tr", null, ["Empresa", "Administradores", "Pessoas", "Instagram", "Situação", ""].map((t) => h("th", { scope: "col" }, t))),
      ),
      h(
        "tbody",
        null,
        accounts.map((a) =>
          h(
            "tr",
            null,
            h("td", null, h("strong", null, a.name), h("div", { class: "muted" }, `criada ${ago(a.created_at)} · plano ${a.plan}`)),
            h("td", null, a.admins.length ? a.admins.map((e) => h("div", null, e)) : h("span", { class: "muted" }, "Nenhum")),
            h("td", null, String(a.members)),
            h("td", null, a.connections ? `${a.connections} conectada${a.connections > 1 ? "s" : ""}` : h("span", { class: "muted" }, "Nenhuma")),
            h("td", null, h("span", { class: `pill ${a.status === "active" ? "ok" : "bad"}` }, a.status === "active" ? "Ativa" : "Suspensa")),
            h(
              "td",
              { class: "row-actions" },
              a.status === "active"
                ? h("button", { type: "button", class: "quiet", onclick: (e) => setStatus(e.currentTarget, a, "suspended") }, "Suspender")
                : h("button", { type: "button", class: "secondary", onclick: (e) => setStatus(e.currentTarget, a, "active") }, "Reativar"),
            ),
          ),
        ),
      ),
    ),
  );

  const people = h(
    "div",
    { class: "block table-wrap" },
    h(
      "table",
      null,
      h("thead", null, h("tr", null, ["Pessoa", "Papel", "Empresas", "Último acesso", "Situação", ""].map((t) => h("th", { scope: "col" }, t)))),
      h(
        "tbody",
        null,
        users.map((u) =>
          h(
            "tr",
            null,
            h("td", null, h("strong", null, u.name), h("div", { class: "muted" }, u.email)),
            h("td", null, PLATFORM_ROLE_LABEL[u.role] ?? u.role),
            h(
              "td",
              null,
              u.accounts.length
                ? u.accounts.map((a) => h("span", { class: "chip" }, a.role === "admin" ? `${a.name} (admin)` : a.name))
                : h("span", { class: "muted" }, "Nenhuma"),
            ),
            h("td", null, u.last_login_at ? ago(u.last_login_at) : h("span", { class: "muted" }, "Nunca entrou")),
            h("td", null, h("span", { class: `pill ${u.disabled ? "bad" : "ok"}` }, u.disabled ? "Desativado" : "Ativo")),
            h(
              "td",
              { class: "row-actions" },
              h("button", { type: "button", class: "secondary", onclick: () => openEdit(u) }, "Editar"),
              u.id === state.user.id
                ? null
                : h(
                    "button",
                    { type: "button", class: "quiet", onclick: (e) => toggleDisabled(e.currentTarget, u) },
                    u.disabled ? "Reativar" : "Desativar",
                  ),
            ),
          ),
        ),
      ),
    ),
  );

  main.replaceChildren(
    pageHead("Plataforma", "Todas as empresas-clientes e pessoas do Kora. Só você, como super-admin, vê esta página."),
    h("h2", { class: "section-title" }, `Empresas (${accounts.length})`),
    companies,
    h("h2", { class: "section-title" }, `Pessoas (${users.length})`),
    people,
    editDialog,
  );
}

// ---------------------------------------------------------------- início

window.addEventListener("hashchange", () => {
  if (inviteToken()) boot();
  else if (document.getElementById("main")) route();
});
boot();
