import { describe, expect, it } from 'vitest';
import { roleLabel, rolesLabel } from '../../src/lib/roleLabel';

// [1.209.0] A printed page names a role as the screens do. Mirrors backend/src/utils/roleLabel.js.
describe('roleLabel', () => {
  it('names the roles whose keys are not words', () => {
    expect(roleLabel('SuperAdmin')).toBe('Super Admin');
    expect(roleLabel('Xray Staff')).toBe('X-Ray Staff');
    expect(roleLabel('Client')).toBe('Patient');
  });
  it('leaves the rest as they are, and joins several', () => {
    expect(roleLabel('Admin')).toBe('Admin');
    expect(rolesLabel(['Receptionist', 'Cashier'])).toBe('Receptionist, Cashier');
    expect(rolesLabel(undefined)).toBe('');
  });
});
