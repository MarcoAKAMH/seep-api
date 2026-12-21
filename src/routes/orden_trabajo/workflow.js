const router = require('express').Router();
const express = require('express');
const Joi = require('joi');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pool } = require('../../config/db');
const validate = require('../../middleware/validate');
const asyncHandler = require('../../utils/asyncHandler');
const aux = require('./auxiliaries');
const { idParam } = require('./validators');
const directory = path.resolve(process.env.ORDER_PHOTO_DIR || path.join(__dirname, '../../../uploads/orders'));
const statusSchema = Joi.object({
  estatus_id: Joi.number().integer().positive().max(Number.MAX_SAFE_INTEGER).required(),
  expected_estatus_id: Joi.number().integer().positive().max(Number.MAX_SAFE_INTEGER).required(),
});
const uploadSchema = Joi.object({
  etapa: Joi.string().valid('recepcion', 'proceso', 'salida').required(),
  nota: Joi.string().trim().max(300).allow('').default(''),
  upload_id: Joi.string().guid({ version: 'uuidv4' }).required(),
});

async function visibleOrder(req, res, next) {
  if (!await aux.getById(Number(req.params.id), req.user)) return res.status(404).json({ message: 'Orden no encontrada.' });
  next();
}

const commentSchema = Joi.object({ comentario: Joi.string().trim().max(2000).required() });
const commentsQuery = Joi.object({ before: Joi.number().integer().positive().max(Number.MAX_SAFE_INTEGER) });
router.get('/:id/comentarios', validate(idParam, 'params'), validate(commentsQuery, 'query'), asyncHandler(visibleOrder), asyncHandler(async (req, res) => {
  const [rows] = await pool.query(`SELECT c.id,c.comentario,c.created_at,u.nombre autor
    FROM orden_comentario c LEFT JOIN usuario u ON u.id=c.usuario_id
    WHERE c.orden_id=? ${req.query.before ? 'AND c.id < ?' : ''} ORDER BY c.id DESC LIMIT 31`,
  req.query.before ? [req.params.id, req.query.before] : [req.params.id]);
  res.json({ items: rows.slice(0, 30), has_more: rows.length > 30 });
}));

router.post('/:id/comentarios', validate(idParam, 'params'), validate(commentSchema), asyncHandler(async (req, res) => {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    if (!await aux.getById(Number(req.params.id), req.user, db, true)) {
      await db.rollback();
      return res.status(404).json({ message: 'Orden no encontrada.' });
    }
    const [result] = await db.query('INSERT INTO orden_comentario (orden_id,usuario_id,comentario) VALUES (?,?,?)',
      [req.params.id, Number(req.user.sub), req.body.comentario]);
    const [[item]] = await db.query(`SELECT c.id,c.comentario,c.created_at,u.nombre autor
      FROM orden_comentario c LEFT JOIN usuario u ON u.id=c.usuario_id WHERE c.id=?`, [result.insertId]);
    await db.commit();
    res.status(201).json(item);
  } catch (err) {
    await db.rollback();
    throw err;
  } finally { db.release(); }
}));

router.patch('/:id/estatus', validate(idParam, 'params'), validate(statusSchema), asyncHandler(async (req, res) => {
  const order = await aux.updateOne(Number(req.params.id), req.body, req.user);
  if (!order) return res.status(404).json({ message: 'Orden no encontrada.' });
  res.json(order);
}));

router.get('/:id/historial', validate(idParam, 'params'), asyncHandler(visibleOrder), asyncHandler(async (req, res) => {
  const [rows] = await pool.query(`SELECT h.id,h.estatus_anterior_id,h.estatus_nuevo_id,h.created_at,
    a.nombre AS estatus_anterior,n.nombre AS estatus_nuevo,u.nombre AS autor
    FROM orden_estatus_historial h LEFT JOIN cat_estatus_orden a ON a.id=h.estatus_anterior_id
    LEFT JOIN cat_estatus_orden n ON n.id=h.estatus_nuevo_id LEFT JOIN usuario u ON u.id=h.usuario_id
    WHERE h.orden_id=? ORDER BY h.id DESC`, [req.params.id]);
  res.json(rows);
}));

router.get('/:id/fotos', validate(idParam, 'params'), asyncHandler(visibleOrder), asyncHandler(async (req, res) => {
  const photoQuery = cover => pool.query(`SELECT f.id,f.etapa,f.nota,${cover ? 'f.es_portada,' : ''}f.created_at,u.nombre AS autor
    FROM orden_foto f LEFT JOIN usuario u ON u.id=f.usuario_id WHERE f.orden_id=? ORDER BY f.id DESC`, [req.params.id]);
  // Until the es_portada migration runs, photos keep working and the first one is the cover.
  const [rows] = await photoQuery(true).catch(err => { if (err.code === 'ER_BAD_FIELD_ERROR') return photoQuery(false); throw err; });
  // Cover: the photo chosen as cover, otherwise the first one uploaded (it stays when more photos arrive).
  const coverId = (rows.find(row => Number(row.es_portada)) || rows[rows.length - 1])?.id;
  res.json(rows.map(({ es_portada, ...row }) => ({ ...row, portada: row.id === coverId })));
}));

const photoParams = Joi.object({
  id: Joi.number().integer().positive().max(Number.MAX_SAFE_INTEGER).required(),
  fotoId: Joi.number().integer().positive().max(Number.MAX_SAFE_INTEGER).required(),
});

router.get('/:id/fotos/:fotoId', validate(photoParams, 'params'), asyncHandler(visibleOrder), asyncHandler(async (req, res, next) => {
  const [rows] = await pool.query('SELECT filename FROM orden_foto WHERE id=? AND orden_id=?', [req.params.fotoId, req.params.id]);
  if (!rows.length) return res.status(404).json({ message: 'Foto no encontrada.' });
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.sendFile(rows[0].filename, { root: directory }, error => {
    if (error && !res.headersSent) {
      if (error.code === 'ENOENT') res.status(404).json({ message: 'Foto no encontrada.' });
      else next(error);
    }
  });
}));

router.post('/:id/fotos', validate(idParam, 'params'), validate(uploadSchema, 'query'), asyncHandler(visibleOrder),
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '8mb' }), asyncHandler(async (req, res) => {
    const data = req.body;
    if (!Buffer.isBuffer(data) || data.length < 12) return res.status(400).json({ message: 'Selecciona una imagen JPEG, PNG o WebP.' });
    let extension;
    if (data.subarray(0, 3).equals(Buffer.from([255, 216, 255])) && req.is('image/jpeg')) extension = 'jpg';
    if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && req.is('image/png')) extension = 'png';
    if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP' && req.is('image/webp')) extension = 'webp';
    if (!extension) return res.status(400).json({ message: 'El contenido no corresponde a una imagen permitida.' });
    const filename = `${req.query.upload_id}.${extension}`;
    const db = await pool.getConnection();
    let written = false;
    try {
      await db.beginTransaction();
      if (!await aux.getById(Number(req.params.id), req.user, db, true)) {
        await db.rollback();
        return res.status(404).json({ message: 'Orden no encontrada.' });
      }
      const [existing] = await db.query('SELECT id,orden_id FROM orden_foto WHERE filename=?', [filename]);
      if (existing.length) {
        await db.rollback();
        if (Number(existing[0].orden_id) !== Number(req.params.id)) return res.status(409).json({ message: 'Identificador de carga en uso.' });
        return res.json({ id: existing[0].id });
      }
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, filename), data, { flag: 'wx' });
      written = true;
      const [result] = await db.query('INSERT INTO orden_foto (orden_id,filename,etapa,nota,usuario_id) VALUES (?,?,?,?,?)',
        [req.params.id, filename, req.query.etapa, req.query.nota, Number(req.user.sub)]);
      await db.commit();
      res.status(201).json({ id: result.insertId });
    } catch (error) {
      await db.rollback();
      if (written) await fs.unlink(path.join(directory, filename)).catch(() => {});
      throw error;
    } finally { db.release(); }
  }));

// Choose the order's cover photo. Same visibility rule as uploading; the order row is locked like the other writes.
router.put('/:id/fotos/:fotoId/portada', validate(photoParams, 'params'), asyncHandler(async (req, res) => {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    if (!await aux.getById(Number(req.params.id), req.user, db, true)) {
      await db.rollback();
      return res.status(404).json({ message: 'Orden no encontrada.' });
    }
    const [photo] = await db.query('SELECT id FROM orden_foto WHERE id=? AND orden_id=?', [req.params.fotoId, req.params.id]);
    if (!photo.length) {
      await db.rollback();
      return res.status(404).json({ message: 'Foto no encontrada.' });
    }
    try {
      await db.query('UPDATE orden_foto SET es_portada=(id=?) WHERE orden_id=?', [req.params.fotoId, req.params.id]);
    } catch (err) {
      if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;
      await db.rollback();
      return res.status(503).json({ message: 'Falta aplicar la migración de portada (node scripts/migrate-service-orders.js --apply).' });
    }
    await db.commit();
    res.json({ id: Number(req.params.fotoId), portada: true });
  } catch (err) {
    await db.rollback();
    throw err;
  } finally { db.release(); }
}));

module.exports = router;
