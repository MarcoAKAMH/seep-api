const bcrypt = require('bcryptjs');
const dbModule = require('../config/db');
const { ROLE_IDS } = require('../config/roles');

function fail(message, status) { throw Object.assign(new Error(message), { status }); }

// Destructive actions require the password of any active global administrator,
// even when the signed-in user is a different account.
async function verifyMasterPassword(value, db = dbModule.pool) {
  if (typeof value !== 'string' || !value || value.length > 200) fail('Escribe la contraseña maestra de un administrador.', 400);
  const [rows] = await db.query(`SELECT DISTINCT u.password_hash FROM usuario u
    JOIN usuario_rol ur ON ur.usuario_id=u.id
    WHERE ur.rol_id=? AND u.activo=1 AND u.password_hash IS NOT NULL`, [ROLE_IDS.ADMINISTRADOR]);
  for (const row of rows) {
    if (await bcrypt.compare(value, row.password_hash)) return;
  }
  fail('La contraseña maestra es incorrecta.', 403);
}

module.exports = { verifyMasterPassword };
