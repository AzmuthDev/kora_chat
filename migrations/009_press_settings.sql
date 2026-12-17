-- Assessoria de imprensa: a mensagem da campanha (release, assunto, assinatura) e o ritmo de envio.
-- Editada na aba Imprensa do painel; o agente do n8n lê daqui no começo de cada execução.
CREATE TABLE press_settings (
  account_id  CHAR(36)     NOT NULL,
  settings    JSON         NOT NULL,
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (account_id),
  CONSTRAINT press_settings_account_fk FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
);
