-- Códigos de 6 dígitos para vincular el reloj con una cuenta.
-- Cada código dura 5 minutos y se borra al canjearse (un solo uso).
CREATE TABLE IF NOT EXISTS codigos_reloj (
  codigo CHAR(6) PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_en TIMESTAMPTZ NOT NULL
);
