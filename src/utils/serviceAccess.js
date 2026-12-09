const SERVICE_ROLE_DESCRIPTION = 'Operación y fotografías de órdenes (agente de servicio).';
const FINANCIAL_FIELDS = ['valor_mano_obra', 'valor_repuestos', 'total', 'facturado'];

function isServiceRole(role) {
  return role.descripcion === SERVICE_ROLE_DESCRIPTION;
}

function assertOperationalPayload(user, data) {
  if (user?.is_service_agent && FINANCIAL_FIELDS.some(key => Object.hasOwn(data, key))) {
    throw Object.assign(new Error('El agente de servicio no puede modificar importes ni facturación.'), { status: 403 });
  }
}

module.exports = { SERVICE_ROLE_DESCRIPTION, FINANCIAL_FIELDS, isServiceRole, assertOperationalPayload };
