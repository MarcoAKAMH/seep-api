const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAccessProfile, validateRoleCombination } = require('../src/utils/userAccess');
const { SERVICE_ROLE_DESCRIPTION, assertOperationalPayload } = require('../src/utils/serviceAccess');
const { getOrderScope } = require('../src/utils/sucursalAccess');
const roles = [{ id: 1, nombre: 'Administrador' }, { id: 10, nombre: 'Servicio A', descripcion: SERVICE_ROLE_DESCRIPTION },
  { id: 11, nombre: 'Servicio B', descripcion: SERVICE_ROLE_DESCRIPTION }];
const branches = [{ id: 1 }, { id: 2 }];
const mappings = [{ rol_id: 10, sucursal_id: 1 }, { rol_id: 11, sucursal_id: 2 }];

test('service accounts have exactly one branch and no financial or administrative capability', () => {
  const user = buildAccessProfile([roles[1]], branches, mappings);
  assert.equal(user.is_service_agent, true);
  assert.deepEqual(getOrderScope(user), [1]);
  for (const capability of ['is_admin', 'can_view_all_orders', 'can_manage_inventory', 'can_manage_users', 'can_view_reports']) assert.equal(user[capability], false);
  for (const field of ['total', 'valor_repuestos', 'valor_mano_obra', 'facturado']) {
    assert.throws(() => assertOperationalPayload(user, { [field]: 0 }), { status: 403 });
  }
  assert.doesNotThrow(() => assertOperationalPayload(user, { estatus_id: 3, servicio: 'Revisión' }));
});

test('mixed service roles and invalid branch mappings fail closed', () => {
  for (const ids of [[1, 10], [10, 11]]) {
    assert.throws(() => validateRoleCombination(ids, roles, branches, mappings), { status: 400 });
    assert.deepEqual(getOrderScope(buildAccessProfile(roles.filter(r => ids.includes(r.id)), branches, mappings)), []);
  }
  assert.throws(() => validateRoleCombination([10], roles, branches, []), { status: 400 });
  assert.deepEqual(validateRoleCombination([10], roles, branches, mappings), [10]);
});
