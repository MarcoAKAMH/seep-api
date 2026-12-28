const { FINANCIAL_FIELDS, assertOperationalPayload } = require('../../utils/serviceAccess');
const { pool } = require('../../config/db');
const { buildUpdateSet, buildInsert } = require('../../utils/sql');
const { removeOrderPhotoFiles } = require('../../utils/orderPhotos');
const { getOrderScope, assertSucursalAccess, resolveSucursalScope, buildOrderScopeSql } = require('../../utils/sucursalAccess');

const TABLE = 'orden_trabajo';
const ASIGNACION_TABLE = 'orden_asignacion';
const ORDEN_SUCURSAL_TABLE = 'orden_sucursal';
const GARANTIA_TABLE = 'garantia';
const FOTO_TABLE = 'orden_foto';
const VEHICULO_TABLE = 'vehiculo';
const CATEGORIA_TABLE = 'cat_categoria_vehiculo';
const MATERIAL_SUELTO_TABLE = 'cat_tipo_material_suelto';
const SUCURSAL_TABLE = 'cat_sucursal';
const PK = ["id"];
const SELECT_FIELDS = ["id", "cliente_id", "vehiculo_id", "kilometraje", "estatus_id", "fecha_ingreso", "fecha_entrega_estimada", "servicio", "inicio_reparacion_at", "entrega_at", "valor_mano_obra", "valor_repuestos", "facturado", "horas_reparacion", "dias_reparacion", "tipo_reparacion_id", "tipo_material_suelto", "total", "created_at", "updated_at"];
const INSERT_FIELDS = ["cliente_id", "vehiculo_id", "kilometraje", "estatus_id", "fecha_ingreso", "fecha_entrega_estimada", "servicio", "inicio_reparacion_at", "entrega_at", "valor_mano_obra", "valor_repuestos", "facturado", "horas_reparacion", "dias_reparacion", "tipo_reparacion_id", "tipo_material_suelto", "total"];
const UPDATE_FIELDS = ["cliente_id", "vehiculo_id", "kilometraje", "estatus_id", "fecha_ingreso", "fecha_entrega_estimada", "servicio", "inicio_reparacion_at", "entrega_at", "valor_mano_obra", "valor_repuestos", "facturado", "horas_reparacion", "dias_reparacion", "tipo_reparacion_id", "tipo_material_suelto", "total"];

function columnList(fields, tableAlias = null) {
  if (!tableAlias) return fields.map(f => `\`${f}\``).join(', ');
  return fields.map((f) => `${tableAlias}.\`${f}\``).join(', ');
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizeComparableText(value) {
  return normalizeText(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

async function getVehiculoWithCategoria(connection, vehiculoId) {
  const [rows] = await connection.query(
    `SELECT v.\`id\`, v.\`cliente_id\`, v.\`categoria_id\`, c.\`nombre\` AS categoria_nombre
       FROM \`${VEHICULO_TABLE}\` v
       LEFT JOIN \`${CATEGORIA_TABLE}\` c ON c.\`id\` = v.\`categoria_id\`
      WHERE v.\`id\` = :id
      LIMIT 1`,
    { id: vehiculoId },
  );

  return rows[0] || null;
}

async function sucursalExists(connection, sucursalId) {
  const [rows] = await connection.query(
    `SELECT \`id\`
       FROM \`${SUCURSAL_TABLE}\`
      WHERE \`id\` = :id
      LIMIT 1`,
    { id: sucursalId },
  );
  return rows.length > 0;
}

async function normalizeOrdenData(connection, data, currentOrder = null) {
  const normalized = { ...data };
  const clienteId = normalized.cliente_id ?? currentOrder?.cliente_id ?? null;
  const vehiculoId =
    Object.prototype.hasOwnProperty.call(normalized, 'vehiculo_id')
      ? normalized.vehiculo_id
      : (currentOrder?.vehiculo_id ?? null);

  if (vehiculoId) {
    const vehiculo = await getVehiculoWithCategoria(connection, vehiculoId);
    if (!vehiculo) {
      throw Object.assign(new Error('El vehículo seleccionado no existe.'), { status: 400 });
    }

    if (clienteId && Number(vehiculo.cliente_id) !== Number(clienteId)) {
      throw Object.assign(new Error('El vehículo seleccionado no pertenece al cliente indicado.'), { status: 400 });
    }

    if (!vehiculo.categoria_nombre) {
      throw Object.assign(new Error('El vehículo seleccionado no tiene una categoría válida.'), { status: 400 });
    }

    normalized.tipo_reparacion_id = vehiculo.categoria_id;
    normalized.tipo_material_suelto = null;
    return normalized;
  }

  normalized.kilometraje = null;

  const tipoReparacionId =
    Object.prototype.hasOwnProperty.call(normalized, 'tipo_reparacion_id')
      ? normalized.tipo_reparacion_id
      : (currentOrder?.tipo_reparacion_id ?? null);

  if (!tipoReparacionId) {
    throw Object.assign(new Error('Selecciona un vehículo o el tipo de reparación "Material suelto".'), { status: 400 });
  }

  const [rows] = await connection.query(
    `SELECT \`id\`, \`nombre\`
       FROM \`${CATEGORIA_TABLE}\`
      WHERE \`id\` = :id
      LIMIT 1`,
    { id: tipoReparacionId },
  );

  if (rows.length === 0) {
    throw Object.assign(new Error('El tipo de reparación seleccionado no existe.'), { status: 400 });
  }

  if (String(rows[0].nombre || '').trim().toLowerCase() !== 'material suelto') {
    throw Object.assign(new Error('Solo se puede omitir el vehículo cuando la orden es de tipo "Material suelto".'), { status: 400 });
  }

  const materialSueltoValue =
    Object.prototype.hasOwnProperty.call(normalized, 'tipo_material_suelto')
      ? normalized.tipo_material_suelto
      : (currentOrder?.tipo_material_suelto ?? null);

  const materialSueltoNormalizado = normalizeText(materialSueltoValue);
  if (!materialSueltoNormalizado) {
    throw Object.assign(new Error('Selecciona el tipo de material suelto.'), { status: 400 });
  }

  if (normalizeComparableText(materialSueltoNormalizado) === 'otro') {
    throw Object.assign(new Error('Especifica el material suelto cuando selecciones "Otro".'), { status: 400 });
  }

  const [materialesRows] = await connection.query(
    `SELECT \`nombre\`
       FROM \`${MATERIAL_SUELTO_TABLE}\`
      ORDER BY \`nombre\` ASC`,
  );

  const matchedMaterial = materialesRows.find(
    (row) => normalizeComparableText(row.nombre) === normalizeComparableText(materialSueltoNormalizado),
  );

  normalized.tipo_material_suelto = matchedMaterial?.nombre ?? materialSueltoNormalizado;

  return normalized;
}

async function replaceSucursal(connection, ordenId, sucursalId) {
  await connection.query(
    `DELETE FROM \`${ORDEN_SUCURSAL_TABLE}\` WHERE \`orden_id\` = :orden_id`,
    { orden_id: ordenId },
  );

  if (!sucursalId) return;

  await connection.query(
    `INSERT INTO \`${ORDEN_SUCURSAL_TABLE}\` (\`orden_id\`, \`sucursal_id\`) VALUES (:orden_id, :sucursal_id)`,
    { orden_id: ordenId, sucursal_id: sucursalId },
  );
}

async function hydrateSucursales(rows, connection = pool) {
  if (!rows.length) return rows;

  const ordenIds = rows.map((row) => row.id);
  const [sucursales] = await connection.query(
    `SELECT \`orden_id\`, \`sucursal_id\`
       FROM \`${ORDEN_SUCURSAL_TABLE}\`
      WHERE \`orden_id\` IN (?)`,
    [ordenIds],
  );

  const sucursalIdByOrdenId = new Map();
  sucursales.forEach((row) => {
    sucursalIdByOrdenId.set(row.orden_id, row.sucursal_id);
  });

  return rows.map((row) => ({
    ...row,
    sucursal_id: sucursalIdByOrdenId.get(row.id) ?? null,
  }));
}

function buildAsignaciones(reparadores = [], desmontes = []) {
  const rows = [];

  for (const empleadoId of [...new Set(reparadores)]) {
    rows.push({ empleado_id: empleadoId, rol_en_orden: 'reparador' });
  }

  for (const empleadoId of [...new Set(desmontes)]) {
    rows.push({ empleado_id: empleadoId, rol_en_orden: 'desmonte' });
  }

  return rows;
}

async function replaceAsignaciones(connection, ordenId, reparadores = [], desmontes = []) {
  await connection.query(
    `DELETE FROM \`${ASIGNACION_TABLE}\` WHERE \`orden_id\` = :orden_id`,
    { orden_id: ordenId },
  );

  const asignaciones = buildAsignaciones(reparadores, desmontes);
  if (asignaciones.length === 0) return;

  const values = asignaciones.map(({ empleado_id, rol_en_orden }) => [ordenId, empleado_id, rol_en_orden]);
  await connection.query(
    `INSERT INTO \`${ASIGNACION_TABLE}\` (\`orden_id\`, \`empleado_id\`, \`rol_en_orden\`) VALUES ?`,
    [values],
  );
}

async function list({ limit = 50, offset = 0, sucursal_id }, user) {
  const scope = await resolveSucursalScope(user, sucursal_id, pool);
  const predicate = buildOrderScopeSql(scope.sucursalIds);
  const cols = columnList(user?.is_service_agent ? SELECT_FIELDS.filter(key => !FINANCIAL_FIELDS.includes(key)) : SELECT_FIELDS, 'ot');
  const sql = `SELECT ${cols} FROM \`${TABLE}\` ot
                WHERE ${predicate.sql}
                ORDER BY ot.id ASC
                LIMIT :limit OFFSET :offset`;
  const [rows] = await pool.query(sql, { ...predicate.params, limit, offset });
  return hydrateSucursales(rows);
}

async function getById(id, user, connection = pool, forUpdate = false) {
  const predicate = buildOrderScopeSql(getOrderScope(user));
  const cols = columnList(user?.is_service_agent ? SELECT_FIELDS.filter(key => !FINANCIAL_FIELDS.includes(key)) : SELECT_FIELDS, 'ot');
  const sql = `SELECT ${cols} FROM \`${TABLE}\` ot
                WHERE ot.id = :id AND ${predicate.sql}
                LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`;
  const [rows] = await connection.query(sql, { id, ...predicate.params });
  const hydratedRows = await hydrateSucursales(rows, connection);
  return hydratedRows[0] || null;
}

async function createOne(data, user) {
  assertOperationalPayload(user, data);
  const { sucursal_id, tecnicos_reparadores_ids, tecnicos_desmonte_ids, ...ordenData } = data;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    if (!sucursal_id || !(await sucursalExists(connection, sucursal_id))) {
      throw Object.assign(new Error('Selecciona una sucursal valida.'), { status: 400 });
    }
    assertSucursalAccess(user, sucursal_id);

    const normalizedOrdenData = await normalizeOrdenData(connection, ordenData);
    const insert = buildInsert(normalizedOrdenData, INSERT_FIELDS);
    if (!insert) throw Object.assign(new Error('No se enviaron datos para guardar.'), { status: 400 });
    const sql = `INSERT INTO \`${TABLE}\` (${insert.cols}) VALUES (${insert.params})`;

    const [result] = await connection.query(sql, insert.values);
    const ordenId = result.insertId;

    await replaceSucursal(connection, ordenId, sucursal_id);
    await replaceAsignaciones(connection, ordenId, tecnicos_reparadores_ids, tecnicos_desmonte_ids);

    await connection.commit();
    return getById(ordenId, user);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateOne(id, data, user) {
  assertOperationalPayload(user, data);
  const {
    expected_estatus_id,
    sucursal_id,
    tecnicos_reparadores_ids,
    tecnicos_desmonte_ids,
    ...ordenData
  } = data;
  const shouldReplaceSucursal = Object.prototype.hasOwnProperty.call(data, 'sucursal_id');
  const shouldReplaceAsignaciones =
    tecnicos_reparadores_ids !== undefined || tecnicos_desmonte_ids !== undefined;

  if (Object.keys(ordenData).length === 0 && !shouldReplaceAsignaciones && !shouldReplaceSucursal) {
    throw Object.assign(new Error('No se enviaron datos para actualizar.'), { status: 400 });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const currentOrder = await getById(id, user, connection, true);
    if (!currentOrder) {
      await connection.rollback();
      return null;
    }

    if (expected_estatus_id !== undefined && Number(currentOrder.estatus_id) !== Number(expected_estatus_id)) {
      throw Object.assign(new Error('Otra persona cambió el estatus. Actualiza la orden antes de continuar.'), { status: 409 });
    }
    if (user?.is_service_agent && sucursal_id !== undefined && Number(sucursal_id) !== Number(currentOrder.sucursal_id)) {
      throw Object.assign(new Error('No puedes cambiar la sucursal de una orden.'), { status: 403 });
    }
    if (shouldReplaceSucursal) {
      if (!sucursal_id || !(await sucursalExists(connection, sucursal_id))) {
        throw Object.assign(new Error('Selecciona una sucursal valida.'), { status: 400 });
      }
      assertSucursalAccess(user, sucursal_id);
    }

    if (ordenData.estatus_id !== undefined) {
      const [statuses] = await connection.query('SELECT id FROM cat_estatus_orden WHERE id=?', [ordenData.estatus_id]);
      if (!statuses.length) throw Object.assign(new Error('Selecciona un estatus válido.'), { status: 400 });
    }
    const statusOnly = Object.keys(ordenData).every(key => key === 'estatus_id');
    const normalizedOrdenData =
      Object.keys(ordenData).length > 0
        ? (statusOnly ? ordenData : await normalizeOrdenData(connection, ordenData, currentOrder))
        : null;
    const upd = normalizedOrdenData ? buildUpdateSet(normalizedOrdenData, UPDATE_FIELDS) : null;

    if (upd) {
      const sql = `UPDATE \`${TABLE}\` SET ${upd.set} WHERE id = :id`;
      const [result] = await connection.query(sql, { ...upd.values, id });
      if (result.affectedRows === 0) {
        await connection.rollback();
        return null;
      }
    }

    if (shouldReplaceSucursal) {
      await replaceSucursal(connection, id, sucursal_id);
    }

    if (ordenData.estatus_id !== undefined && Number(ordenData.estatus_id) !== Number(currentOrder.estatus_id)) {
      await connection.query('INSERT INTO orden_estatus_historial (orden_id,estatus_anterior_id,estatus_nuevo_id,usuario_id) VALUES (?,?,?,?)',
        [id, currentOrder.estatus_id, ordenData.estatus_id, Number(user.sub)]);
    }
    if (shouldReplaceAsignaciones) {
      await replaceAsignaciones(connection, id, tecnicos_reparadores_ids, tecnicos_desmonte_ids);
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  return getById(id, user);
}

async function removeOne(id, user) {
  if (user?.is_service_agent) throw Object.assign(new Error('El agente de servicio no puede eliminar órdenes.'), { status: 403 });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const currentOrder = await getById(id, user, connection, true);
    if (!currentOrder) {
      await connection.rollback();
      return false;
    }

    await connection.query(
      `DELETE FROM \`${ORDEN_SUCURSAL_TABLE}\` WHERE \`orden_id\` = :orden_id`,
      { orden_id: id },
    );
    await connection.query(
      `DELETE FROM \`${ASIGNACION_TABLE}\` WHERE \`orden_id\` = :orden_id`,
      { orden_id: id },
    );
    await connection.query(
      `DELETE FROM \`${GARANTIA_TABLE}\` WHERE \`orden_id\` = :orden_id`,
      { orden_id: id },
    );
    // Photo rows go away through ON DELETE CASCADE; their files are removed once the delete commits.
    const [photos] = await connection.query(`SELECT filename FROM \`${FOTO_TABLE}\` WHERE orden_id = :orden_id`, { orden_id: id })
      .catch(error => { if (error.code === 'ER_NO_SUCH_TABLE') return [[]]; throw error; });

    const [result] = await connection.query(`DELETE FROM \`${TABLE}\` WHERE id = :id`, { id });
    await connection.commit();
    await removeOrderPhotoFiles(photos.map(photo => photo.filename));
    return result.affectedRows > 0;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = { list, getById, createOne, updateOne, removeOne };
