const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

test('service workflow: migration, HTTP permissions, status conflicts and protected photos', { skip: process.env.SEEP_MYSQL_TESTS !== '1' }, async t => {
  require('dotenv').config();
  require('dotenv').config({ path: '.env.local', override: true });
  const mysql = require('mysql2/promise');
  const dbModule = require('../src/config/db');
  const source = dbModule.pool;
  const config = source.pool.config.connectionConfig;
  const schema = `seep_test_service_${Date.now()}_${process.pid}`;
  const quote = mysql.escapeId;
  const photoDir = path.resolve(__dirname, '../uploads', schema);
  process.env.ORDER_PHOTO_DIR = photoDir;
  let db, server, created = false;
  try {
    await source.query(`CREATE DATABASE ${quote(schema)}`); created = true;
    db = mysql.createPool({ host: config.host, port: config.port, user: config.user, password: config.password,
      ssl: config.ssl || undefined, database: schema, namedPlaceholders: true, connectionLimit: 5 });
    for (const name of ['rol', 'rol_sucursal', 'usuario', 'usuario_rol', 'cat_sucursal', 'orden_trabajo', 'orden_sucursal',
      'orden_asignacion', 'garantia', 'cliente', 'vehiculo', 'empleado', 'cat_estatus_orden', 'cat_categoria_vehiculo', 'cat_tipo_material_suelto', 'inv_producto']) {
      await db.query(`CREATE TABLE ${quote(name)} LIKE ${quote(config.database)}.${quote(name)}`);
    }
    dbModule.pool = db;
    // Role IDs 2-9 are already reserved by existing application roles.
    await db.query("INSERT INTO rol (id,nombre) VALUES (1,'Administrador'),(9,'Inventario administrador')");
    await db.query("INSERT INTO cat_sucursal (id,nombre) VALUES (1,'Alameda'),(2,'Chapala')");
    // orden_foto as released before the cover column, so the upgrade path is what gets tested.
    await db.query(`CREATE TABLE orden_foto (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, orden_id BIGINT UNSIGNED NOT NULL,
      filename VARCHAR(50) NOT NULL UNIQUE, etapa ENUM('recepcion','proceso','salida') NOT NULL, nota VARCHAR(300) NULL,
      usuario_id BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX idx_foto_orden (orden_id,id)) ENGINE=InnoDB`);
    const { prepareServiceRelease } = require('../scripts/migrate-service-orders');
    const conn = await db.getConnection();
    try {
      const preview = await prepareServiceRelease(conn, false);
      assert.ok(preview.pending_before_apply.includes('orden_comentario'));
      assert.ok(preview.pending_before_apply.includes('orden_foto.es_portada'));
      assert.equal((await conn.query('SELECT id FROM rol'))[0].length, 2);
      await prepareServiceRelease(conn, true);
      assert.deepEqual((await prepareServiceRelease(conn, true)).pending_before_apply, []);
      assert.equal((await conn.query('SELECT id FROM rol'))[0].length, 4);
    } finally { conn.release(); }
    for (let id = 1; id <= 3; id++) await db.query('INSERT INTO usuario (id,correo,nombre,password_hash,activo) VALUES (?,?,?,?,1)', [id, `service${id}@example.com`, `Usuario ${id}`, 'unused']);
    await db.query('INSERT INTO usuario_rol (usuario_id,rol_id) VALUES (1,1),(2,10),(3,11)');
    await db.query("INSERT INTO cliente (id,tipo_cliente_id,nombre) VALUES (1,1,'Cliente prueba')");
    await db.query("INSERT INTO cat_categoria_vehiculo (id,nombre) VALUES (1,'Automovil'),(2,'Material suelto')");
    await db.query("INSERT INTO cat_tipo_material_suelto (id,nombre) VALUES (1,'Radiador')");
    await db.query("INSERT INTO vehiculo (id,cliente_id,categoria_id,marca) VALUES (1,1,1,'Prueba')");
    await db.query("INSERT INTO empleado (id,nombre,clave_unica,comision_pct) VALUES (1,'Técnico','TEST',25)");
    await db.query("INSERT INTO cat_estatus_orden (id,nombre) VALUES (1,'Recibido'),(2,'En proceso'),(3,'Terminado'),(4,'Entregado'),(5,'Sin venta'),(6,'Garantia'),(7,'Agendado')");
    for (const id of [1, 2]) {
      await db.query("INSERT INTO orden_trabajo (id,cliente_id,vehiculo_id,estatus_id,fecha_ingreso,total) VALUES (?,1,1,1,'2026-12-03',500)", [id]);
      await db.query('INSERT INTO orden_sucursal (orden_id,sucursal_id) VALUES (?,?)', [id, id]);
    }
    const express = require('express');
    const app = express(); app.use(express.json()); app.use('/api', require('../src/routes'));
    app.use((err, req, res, next) => res.status(err.status || 500).json({ message: err.message }));
    server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const { signAccessToken } = require('../src/config/jwt');
    async function request(user, route, method = 'GET', body, contentType = 'application/json') {
      const res = await fetch(base + route, { method, headers: { Authorization: `Bearer ${signAccessToken({ sub: String(user) })}`, 'Content-Type': contentType },
        body: body === undefined ? undefined : contentType === 'application/json' ? JSON.stringify(body) : body });
      const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
      return { status: res.status, data };
    }
    await t.test('scoped orders and catalogs omit money; alternate routes cannot bypass permissions', async () => {
      const list = await request(2, '/orden_trabajo');
      assert.equal(list.status, 200); assert.deepEqual(list.data.map(o => o.id), [1]);
      for (const key of ['total', 'valor_mano_obra', 'valor_repuestos', 'facturado']) assert.equal(key in list.data[0], false);
      assert.equal((await request(2, '/orden_trabajo/2')).status, 404);
      assert.equal((await request(2, '/orden_trabajo?sucursal_id=2')).status, 403);
      assert.equal((await request(1, '/orden_trabajo?sucursal_id=2')).data.length, 1);
      assert.equal('comision_pct' in (await request(2, '/empleado')).data[0], false);
      for (const route of ['/reports/summary', '/dashboard/summary', '/inventario/productos', '/usuario', '/rol']) assert.equal((await request(2, route)).status, 403, route);
      for (const route of ['/orden_trabajo/1', '/orden_sucursal/1', '/cliente/1', '/vehiculo/1']) assert.equal((await request(2, route, 'DELETE')).status, 403, route);
      assert.equal((await request(2, '/orden_asignacion', 'POST', {})).status, 403);
      assert.equal((await request(2, '/orden_trabajo/1', 'PUT', { total: 0 })).status, 403);
      assert.equal((await request(2, '/orden_trabajo/1', 'PUT', { sucursal_id: 2 })).status, 403);
    });
    await t.test('status changes need no photo; stale and concurrent changes do not overwrite', async () => {
      const results = await Promise.all([2, 3].map(status => request(2, '/orden_trabajo/1/estatus', 'PATCH', { estatus_id: status, expected_estatus_id: 1 })));
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      assert.equal((await request(2, '/orden_trabajo/1/historial')).data.length, 1);
      const current = (await request(2, '/orden_trabajo/1')).data;
      assert.equal((await request(2, '/orden_trabajo/1/estatus', 'PATCH', { estatus_id: 999, expected_estatus_id: current.estatus_id })).status, 400);
      assert.equal((await request(3, '/orden_trabajo/1/estatus', 'PATCH', { estatus_id: 3, expected_estatus_id: current.estatus_id })).status, 404);
      assert.equal((await request(3, '/orden_trabajo/1/historial')).status, 404);
      assert.equal((await request(2, '/orden_trabajo/1', 'PUT', { estatus_id: 4, expected_estatus_id: current.estatus_id })).status, 200);
      assert.equal((await request(2, '/orden_trabajo/1/historial')).data.length, 2);
      assert.equal(Number((await request(1, '/orden_trabajo/1')).data.total), 500);
    });
    await t.test('reception supports vehicles and loose material without financial fields', async () => {
      for (const vehicle of [true, false]) {
        const created = await request(2, '/orden_trabajo', 'POST', { sucursal_id: 1, cliente_id: 1, estatus_id: 1, fecha_ingreso: '2026-12-03',
          vehiculo_id: vehicle ? 1 : null, tipo_reparacion_id: vehicle ? 1 : 2, tipo_material_suelto: vehicle ? null : 'Radiador' });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        assert.equal('total' in created.data, false);
      }
    });
    await t.test('photo upload is idempotent, validates content and enforces branch access on every read', async () => {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ8kAAAAASUVORK5CYII=', 'base64');
      const route = `/orden_trabajo/1/fotos?etapa=recepcion&upload_id=${randomUUID()}`;
      const first = await request(2, route, 'POST', png, 'image/png'); assert.equal(first.status, 201, JSON.stringify(first.data));
      const retry = await request(2, route, 'POST', png, 'image/png'); assert.equal(retry.data.id, first.data.id);
      assert.equal((await request(2, '/orden_trabajo/1/fotos')).data.length, 1);
      const photoPath = `/orden_trabajo/1/fotos/${first.data.id}`;
      assert.equal((await request(2, photoPath)).status, 200);
      assert.equal((await request(3, photoPath)).status, 404);
      assert.equal((await request(3, '/orden_trabajo/1/fotos')).status, 404);
      assert.equal((await request(3, route, 'POST', png, 'image/png')).status, 404);
      assert.equal((await request(2, route.replace('recepcion', 'invalid'), 'POST', png, 'image/png')).status, 400);
      assert.equal((await request(2, route, 'POST', Buffer.alloc(20), 'image/png')).status, 400);
      assert.equal((await request(2, route, 'POST', Buffer.alloc(9 * 1024 * 1024), 'image/png')).status, 413);
    });
    await t.test('the first photo stays the cover until another one is chosen', async () => {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ8kAAAAASUVORK5CYII=', 'base64');
      const cover = async () => (await request(2, '/orden_trabajo/1/fotos')).data.filter(photo => photo.portada).map(photo => photo.id);
      const [first] = await cover();
      const second = await request(2, `/orden_trabajo/1/fotos?etapa=proceso&upload_id=${randomUUID()}`, 'POST', png, 'image/png');
      assert.equal(second.status, 201);
      assert.deepEqual(await cover(), [first]);
      assert.equal('es_portada' in (await request(2, '/orden_trabajo/1/fotos')).data[0], false);
      const chosen = await request(2, `/orden_trabajo/1/fotos/${second.data.id}/portada`, 'PUT');
      assert.equal(chosen.status, 200, JSON.stringify(chosen.data));
      assert.deepEqual(await cover(), [second.data.id]);
      await request(2, `/orden_trabajo/1/fotos?etapa=salida&upload_id=${randomUUID()}`, 'POST', png, 'image/png');
      assert.deepEqual(await cover(), [second.data.id]);
      assert.equal((await request(2, `/orden_trabajo/1/fotos/${first}/portada`, 'PUT')).status, 200);
      assert.deepEqual(await cover(), [first]);
      assert.equal((await request(3, `/orden_trabajo/1/fotos/${first}/portada`, 'PUT')).status, 404);
      assert.equal((await request(2, `/orden_trabajo/2/fotos/${first}/portada`, 'PUT')).status, 404);
      assert.equal((await request(1, `/orden_trabajo/2/fotos/${first}/portada`, 'PUT')).status, 404);
      assert.equal((await request(2, '/orden_trabajo/1/fotos/999999/portada', 'PUT')).status, 404);
    });
    await t.test('deleting an order removes its photo files', async () => {
      const [rows] = await db.query('SELECT filename FROM orden_foto WHERE orden_id=1');
      assert.ok(rows.length > 0);
      for (const row of rows) assert.ok(await fs.stat(path.join(photoDir, row.filename)));
      assert.equal((await request(2, '/orden_trabajo/1', 'DELETE')).status, 403);
      assert.equal((await request(1, '/orden_trabajo/1', 'DELETE')).status, 204);
      for (const row of rows) await assert.rejects(fs.stat(path.join(photoDir, row.filename)), { code: 'ENOENT' });
    });
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(r => server.close(r)); }
    if (db) await db.end();
    if (created) await source.query(`DROP DATABASE ${quote(schema)}`);
    await source.end();
    // Only generated test images in the verified test-specific folder are removed.
    const allowedRoot = path.resolve(__dirname, '../uploads') + path.sep;
    if (!photoDir.startsWith(allowedRoot) || !path.basename(photoDir).startsWith('seep_test_service_')) throw new Error('Unsafe test cleanup path');
    for (const name of await fs.readdir(photoDir).catch(() => [])) {
      assert.match(name, /^[0-9a-f-]+\.(png|jpg|webp)$/);
      await fs.unlink(path.join(photoDir, name));
    }
    await fs.rmdir(photoDir).catch(() => {});
  }
});
