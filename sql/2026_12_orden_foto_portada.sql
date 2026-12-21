-- Cover photo of an order (Trello-style). Without a marked photo the first one uploaded is the cover.
ALTER TABLE orden_foto ADD COLUMN es_portada TINYINT(1) NOT NULL DEFAULT 0 AFTER nota;
