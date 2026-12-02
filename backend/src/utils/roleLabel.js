/**
 * A role as the screens name it. [1.209.0] The database's names are keys ("SuperAdmin", "Xray Staff",
 * "Client"); a printed or exported page says "Super Admin", "X-Ray Staff", "Patient". Mirrored in
 * frontend/src/lib/roleLabel.js.
 */
const LABELS = {
  SuperAdmin: 'Super Admin',
  'Xray Staff': 'X-Ray Staff',
  Client: 'Patient',
};

const roleLabel = (role) => LABELS[role] || String(role || '');

/** Several roles, in the order held, joined with commas: "Receptionist, Cashier". */
const rolesLabel = (roles = []) => (roles || []).filter(Boolean).map(roleLabel).join(', ');

module.exports = { roleLabel, rolesLabel };
