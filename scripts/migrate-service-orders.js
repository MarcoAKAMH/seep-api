const { SERVICE_ROLE_DESCRIPTION } = require('../src/utils/serviceAccess');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

async function migrateServiceOrders(db, apply = false) {
  const [branches] = await db.query('SELECT id,nombre FROM cat_sucursal ORDER BY id');
  if (!apply) return branches.map(b => ({ sucursal_id: b.id, rol: `Agente de servicio - ${b.nombre}` }));
  // Additive migration. Never replaces existing roles, users or orders.
  await db.query(`CREATE TABLE IF NOT EXISTS orden_estatus_historial (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    orden_id BIGINT UNSIGNED NOT NULL,
    estatus_anterior_id BIGINT UNSIGNED NULL,
    estatus_nuevo_id BIGINT UNSIGNED NOT NULL,
    usuario_id BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_historial_orden (orden_id,id),
    CONSTRAINT fk_historial_orden FOREIGN KEY (orden_id) REFERENCES orden_trabajo(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  await db.query(`CREATE TABLE IF NOT EXISTS orden_foto (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    orden_id BIGINT UNSIGNED NOT NULL,
    filename VARCHAR(50) NOT NULL UNIQUE,
    etapa ENUM('recepcion','proceso','salida') NOT NULL,
    nota VARCHAR(300) NULL,
    es_portada TINYINT(1) NOT NULL DEFAULT 0,
    usuario_id BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_foto_orden (orden_id,id),
    CONSTRAINT fk_foto_orden FOREIGN KEY (orden_id) REFERENCES orden_trabajo(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  await db.beginTransaction();
  try {
    for (const branch of branches) {
      const [existing] = await db.query(`SELECT r.id FROM rol r JOIN rol_sucursal rs ON rs.rol_id=r.id
        WHERE r.descripcion=? AND rs.sucursal_id=?`, [SERVICE_ROLE_DESCRIPTION, branch.id]);
      if (existing.length) continue;
      const [maximum] = await db.query('SELECT COALESCE(MAX(id),0) AS max_id FROM rol');
      const roleId = Math.max(9, Number(maximum[0].max_id)) + 1;
      await db.query('INSERT INTO rol (id,nombre,descripcion) VALUES (?,?,?)',
        [roleId, `Agente de servicio - ${branch.nombre}`, SERVICE_ROLE_DESCRIPTION]);
      await db.query('INSERT INTO rol_sucursal (rol_id,sucursal_id) VALUES (?,?)', [roleId, branch.id]);
    }
    await db.commit();
  } catch (err) { await db.rollback(); throw err; }
  return branches.map(b => ({ sucursal_id: b.id, rol: `Agente de servicio - ${b.nombre}` }));
}

async function prepareServiceRelease(db, apply) {
  const [tables] = await db.query(`SELECT TABLE_NAME AS nombre
    FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME IN ('orden_foto', 'orden_estatus_historial', 'orden_comentario')`);
  const [notes] = await db.query("SHOW COLUMNS FROM inv_producto LIKE 'notas'");
  const existing = new Set(tables.map(table => table.nombre));
  const pending = ['orden_foto', 'orden_estatus_historial', 'orden_comentario'].filter(table => !existing.has(table));
  if (!notes.length) pending.push('inv_producto.notas');
  const hasCover = async () => (await db.query("SHOW COLUMNS FROM orden_foto LIKE 'es_portada'"))[0].length > 0;
  if (!existing.has('orden_foto') || !await hasCover()) pending.push('orden_foto.es_portada');
  const roles = await migrateServiceOrders(db, apply);
  if (apply) {
    const sql = file => readFile(path.join(__dirname, '..', 'sql', file), 'utf8');
    if (!existing.has('orden_comentario')) await db.query(await sql('2026_12_orden_comentario.sql'));
    if (!notes.length) await db.query(await sql('2026_12_inventory_product_notes.sql'));
    // orden_foto may have just been created with the column; older tables get it added.
    if (!await hasCover()) await db.query(await sql('2026_12_orden_foto_portada.sql'));
  }
  return { applied: apply, pending_before_apply: pending, roles };
}

if (require.main === module) {
  require('dotenv').config();
  require('dotenv').config({ path: '.env.local', override: true });
  const { pool } = require('../src/config/db');
  (async () => {
    const db = await pool.getConnection();
    try { console.log(JSON.stringify(await prepareServiceRelease(db, process.argv.includes('--apply')), null, 2)); }
    finally { db.release(); await pool.end(); }
  })().catch(err => { console.error(err.message); process.exitCode = 1; });
}

module.exports = { migrateServiceOrders, prepareServiceRelease };
