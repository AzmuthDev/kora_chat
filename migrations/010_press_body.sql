-- Texto completo do e-mail de cada contato. Em modo rascunho o agente grava aqui para revisão no
-- painel; em modo enviar ele manda exatamente este texto (o e-mail do portal é SMTP, sem rascunhos).
ALTER TABLE press_contacts ADD COLUMN body TEXT NULL AFTER subject;
