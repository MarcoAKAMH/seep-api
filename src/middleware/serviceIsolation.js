// A service account is operational only, including when calling the API directly.
module.exports = function serviceIsolation(req, res, next) {
  if (!req.user?.is_service_agent) return next();
  const deny = () => res.status(403).json({ message: 'El agente de servicio solo puede operar órdenes de su sucursal.' });
  if (req.user.allowed_sucursal_ids?.length !== 1) return deny();
  const resource = req.path.split('/')[1];
  const readOnly = ['cat_tipo_cliente', 'cat_estatus_orden', 'cat_categoria_vehiculo', 'cat_sucursal',
    'cat_tipo_reparacion', 'cat_tipo_material_suelto', 'empleado', 'orden_asignacion'];
  const canRead = ['GET', 'HEAD'].includes(req.method);
  const allowed = (canRead && readOnly.includes(resource))
    || (['cliente', 'vehiculo'].includes(resource) && (canRead || (req.method === 'POST' && /^\/[^/]+\/?$/.test(req.path))))
    || (resource === 'orden_trabajo' && ['GET', 'HEAD', 'POST', 'PUT', 'PATCH'].includes(req.method));
  if (!allowed) return deny();
  if (resource === 'empleado') {
    const json = res.json.bind(res);
    res.json = data => json(Array.isArray(data) ? data.map(({ id, nombre, activo }) => ({ id, nombre, activo }))
      : data?.id ? { id: data.id, nombre: data.nombre, activo: data.activo } : data);
  }
  return next();
};
