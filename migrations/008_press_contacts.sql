-- Assessoria de imprensa: contatos de jornalistas, portais, rádios e bandas, e o andamento do envio do release.
-- O painel cadastra e acompanha; o agente do n8n lê os pendentes, escreve o e-mail e grava aqui o que fez.

CREATE TABLE press_contacts (
  id             CHAR(36)      NOT NULL DEFAULT (UUID()),
  account_id     CHAR(36)      NOT NULL,
  name           VARCHAR(160)  NOT NULL,
  outlet         VARCHAR(160),                            -- veículo: portal, rádio, revista, banda...
  type           VARCHAR(16)   NOT NULL DEFAULT 'portal',
  email          VARCHAR(255),                            -- sempre em minúsculas
  whatsapp       VARCHAR(20),                             -- só dígitos, com DDI (5531...)
  x_handle       VARCHAR(60),                             -- usuário no X, sem @
  hook           VARCHAR(500),                            -- gancho: por que o assunto interessa a esse contato
  source_url     VARCHAR(500),                            -- onde o contato foi encontrado
  notes          TEXT,
  status         VARCHAR(16)   NOT NULL DEFAULT 'pendente',
  subject        VARCHAR(200),                            -- assunto usado no e-mail
  short_message  VARCHAR(600),                            -- mensagem curta para WhatsApp/X
  last_error     VARCHAR(500),
  sent_at        DATETIME(3),
  created_at     DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY press_contacts_email (account_id, email),     -- e-mail repetido não entra duas vezes (NULL pode repetir)
  KEY press_contacts_status (account_id, status, created_at),
  CONSTRAINT press_contacts_type_check CHECK (type IN ('jornalista', 'portal', 'radio', 'revista', 'podcast', 'banda', 'outro')),
  CONSTRAINT press_contacts_status_check CHECK (status IN ('pendente', 'rascunho', 'enviado', 'links_prontos', 'respondeu', 'descartado', 'erro')),
  CONSTRAINT press_contacts_account_fk FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
);
