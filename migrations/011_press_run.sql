-- Assessoria de imprensa: quando o agente do n8n roda.
-- run_requested_at: alguém clicou em "Rodar agora" no painel.
-- run_started_at / run_finished_at: a execução em andamento (o n8n avisa no começo e no fim).
ALTER TABLE press_settings
  ADD COLUMN run_requested_at DATETIME(3) NULL,
  ADD COLUMN run_started_at   DATETIME(3) NULL,
  ADD COLUMN run_finished_at  DATETIME(3) NULL,
  ADD COLUMN run_error        VARCHAR(500) NULL;
