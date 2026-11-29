import { describe, it, expect } from 'vitest';
import { toMobileInput, isPhMobile } from '../../src/lib/phone';
import { validatePatientProfile } from '../../src/validations/patientValidation';

// [1.174.0] The emergency contact number field holds only digits, at most 11, and a pasted country
// code becomes the local 0 instead of the number being cut into a different one.

describe('toMobileInput', () => {
  it('strips letters and symbols as the patient types', () => {
    expect(toMobileInput('0917abc')).toBe('0917');
    expect(toMobileInput('0917-123')).toBe('0917123');
    expect(toMobileInput('call me')).toBe('');
  });

  it('caps at 11 digits', () => {
    expect(toMobileInput('091712345678999')).toBe('09171234567');
  });

  it('turns a pasted +63 or 63 number into 09…, not a wrong number', () => {
    expect(toMobileInput('+63 917 123 4567')).toBe('09171234567');
    expect(toMobileInput('639171234567')).toBe('09171234567');
    expect(toMobileInput('(+63) 917-123-4567')).toBe('09171234567');
    expect(toMobileInput('9171234567')).toBe('09171234567');
  });

  it('typing +63 9 becomes 09 at the 9, and carries on', () => {
    expect(toMobileInput('+6')).toBe('6');
    expect(toMobileInput('+63')).toBe('63');
    expect(toMobileInput('+639')).toBe('09');
    expect(toMobileInput('0917')).toBe('0917');
  });

  it('is empty for nothing', () => {
    expect(toMobileInput('')).toBe('');
    expect(toMobileInput(null)).toBe('');
  });
});

describe('isPhMobile and the profile check', () => {
  const ok = { firstName: 'Maria', lastName: 'Santos', birthdate: '1980-04-04', sex: 'Female' };

  it('is exactly 09 and nine digits', () => {
    expect(isPhMobile('09171234567')).toBe(true);
    for (const v of ['0917123456', '19171234567', '0917 123 4567', '', null]) expect(isPhMobile(v)).toBe(false);
  });

  it('leaves the number optional, and refuses a short one in plain words', () => {
    expect(validatePatientProfile({ ...ok, emergencyContactNumber: '' }, { needsType: false })).toBeNull();
    expect(validatePatientProfile({ ...ok, emergencyContactNumber: '09171234567' }, { needsType: false })).toBeNull();
    expect(validatePatientProfile({ ...ok, emergencyContactNumber: '0917123' }, { needsType: false }))
      .toMatch(/Emergency contact number should be a mobile number: 11 digits starting with 09/);
  });
});
