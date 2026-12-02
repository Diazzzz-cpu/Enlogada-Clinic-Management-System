/**
 * A role as the screens name it. [1.209.0] The keys are the database's ("SuperAdmin", "Xray Staff",
 * "Client"); a printed page says "Super Admin", "X-Ray Staff", "Patient". Mirrored in
 * backend/src/utils/roleLabel.js.
 */
const LABELS = {
  SuperAdmin: 'Super Admin',
  'Xray Staff': 'X-Ray Staff',
  Client: 'Patient',
};

export const roleLabel = (role) => LABELS[role] || String(role || '');

/** Several roles, in the order held: "Receptionist, Cashier". */
export const rolesLabel = (roles = []) => (roles || []).filter(Boolean).map(roleLabel).join(', ');
