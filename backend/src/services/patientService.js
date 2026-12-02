const db = require('../config/database');
const patientRepository = require('../repositories/patientRepository');
const patientInvitationRepository = require('../repositories/patientInvitationRepository');
const auditService = require('./auditService');
const { normalisePatientFields } = require('../validations/patientFields');
const { isStaffUser } = require('../constants/roles');
const { ForbiddenError, ConflictError, ValidationError, NotFoundError } = require('../errors');
const path = require('path');
const fs = require('fs');
const { PROFILE_DOCUMENT_UPLOAD_ROOT } = require('../config/upload');
const { documentKindFor, askFor, labelOf } = require('../utils/profileDocument');
const userRepository = require('../repositories/userRepository');
const accountHolderGuard = require('./accountHolderGuard');
const { addProfileProblem, adultNeedsOwnAccount, ageOn, ADULT_AGE, RESPONSIBLE } = require('../utils/accountHolder');

/** The clinic's local date, YYYY-MM-DD. */
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Which columns an edit may touch, and what to call them in the log.
 *
 * birthdate and sex lead deliberately: they are the two that change how a result is read, not just
 * how the patient is contacted.
 */
const AUDITED_FIELDS = [
  ['birthdate', 'Birthdate'],
  ['sex', 'Sex'],
  ['first_name', 'First name'],
  ['last_name', 'Last name'],
  ['patient_type_id', 'Patient type'],
  ['contact_number', 'Contact number'],
  ['address', 'Address'],
  ['emergency_contact_name', 'Emergency contact name'],
  ['emergency_contact_number', 'Emergency contact number'],
  // Audited like any other contact detail, and for a sharper reason than most: this is where a
  // medical report gets sent. A wrong address here delivers someone's results to a stranger, and
  // "what did it say before?" is the first question asked afterwards.
  ['email', 'Email'],
];

/** A DATE comes back as a Date object; everything else is a string or null. Compare as text. */
const asText = (value) => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  return String(value);
};

/** "Birthdate 1990-01-01 → 1990-02-01" for each field that actually moved. */
function describeChanges(before, after) {
  const changes = [];
  for (const [column, label] of AUDITED_FIELDS) {
    const from = asText(before?.[column]);
    const to = asText(after?.[column]);
    if (from !== to) changes.push(`${label} ${from || '(blank)'} → ${to || '(blank)'}`);
  }
  return changes;
}

/**
 * Which departments confine this caller's view of the roster, or `null` for no confinement.
 * [1.21.0]
 *
 * Expressed as a permission rather than a role check, because the clinic needs to be able to say
 * "this one lab tech also covers reception on Saturdays" without inventing a role — and because a
 * hardcoded `roles.includes('Admin')` exemption is exactly the kind of rule that made the
 * permission matrix advisory in the first place.
 *
 * A Client is not confined here at all: their view is bounded by patient *ownership*, checked in
 * patientController before this is ever consulted, and they are entitled to all of their own
 * records regardless of which room produced them.
 */
function departmentScopeFor(requestingUser) {
  const roles = requestingUser?.roles || [];
  if (roles.includes('Client')) return null;
  if ((requestingUser?.permissions || []).includes('patients:read_all_departments')) return null;
  // `departments` is null for SuperAdmin/Admin, so this is null for them too.
  return requestingUser?.departments ?? null;
}

/**
 * An address a result can actually be sent to, or null. [1.60.0]
 *
 * Deliberately permissive about what an address may look like and strict about it being present:
 * the check exists to catch a slip at the counter (a missing @, a trailing comma from a form),
 * not to adjudicate RFC 5322. Rejecting an unusual but valid address would turn "we can email
 * your results" into "we cannot", which is the worse failure.
 *
 * Blank normalises to NULL rather than '', so "no address" has exactly one representation and
 * the COALESCE in resultRepository behaves. NULLIF there covers the rows that predate this.
 */
function normaliseEmail(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    const error = new Error('That email address does not look right. Check it, or leave it blank.');
    error.statusCode = 400;
    throw error;
  }
  return trimmed;
}

/** Whether the caller may read results — the permission, with SuperAdmin's bypass. [1.108.0] */
const mayReadResults = (user) =>
  (user?.roles || []).includes('SuperAdmin') || (user?.permissions || []).includes('results:read');

class PatientService {
  /**
   * The fields of a new record a member of staff registers at the Desk, checked. [1.129.0] The
   * same rules as POST /patients, for the record created together with its first visit.
   */
  prepareStaffRecord(data = {}) {
    const { patientTypeId, firstName, lastName, birthdate, sex } = data;
    if (!patientTypeId || !firstName || !lastName || !birthdate || !sex) {
      const error = new Error('Patient type, first name, last name, birthdate, and sex are required.');
      error.statusCode = 400;
      throw error;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(birthdate))) {
      const error = new Error('Birthdate must be a calendar date in YYYY-MM-DD form.');
      error.statusCode = 400;
      throw error;
    }
    return {
      userId: null,
      ...normalisePatientFields({
        patientTypeId,
        firstName,
        lastName,
        birthdate,
        sex,
        address: data.address,
        contactNumber: data.contactNumber,
        emergencyContactName: data.emergencyContactName,
        emergencyContactNumber: data.emergencyContactNumber,
      }, localToday()),
      email: normaliseEmail(data.email),
    };
  }

  /**
   * [1.208.0] `document` is the multer file of the person's valid ID (18 and over) or a minor's signed guardian
   * consent form. A patient adding a profile online must attach the one that fits the age; the desk may.
   * `actorId` is whoever is adding it, recorded as the uploader.
   */
  async addPatientProfile(userId, patientData, document = null, actorId = null) {
    const fields = normalisePatientFields(patientData, localToday());
    const documentKind = documentKindFor(fields.birthdate, localToday());
    if (userId != null && !document) {
      const error = new ValidationError(askFor(documentKind));
      error.details = { documentRequired: documentKind || 'valid_id' };
      throw error;
    }
    // [1.187.0] One adult per account: its owner. The desk's walk-ins (no account) are not asked.
    const thisIsMe = userId != null && (patientData.thisIsMe === true || patientData.thisIsMe === 'true');
    if (userId != null) {
      const { ownerMinAge } = await accountHolderGuard.settings();
      const existing = (await patientRepository.findPatientsByUserId(userId)).map((p) => ({
        birthdate: accountHolderGuard.ymd(p.birthdate),
        account_relationship: p.account_relationship,
        account_consent_basis: p.account_consent_basis,
      }));
      // Before the rule has begun (accountTransition.js --confirm) only "This is me" is checked, and only
      // against an owner already marked: an account's own unmarked profile is not "another adult" yet.
      const begun = await accountHolderGuard.started();
      const problem = begun || thisIsMe
        ? addProfileProblem({
          thisIsMe, birthdate: fields.birthdate, today: localToday(), ownerMinAge,
          existing: begun ? existing : existing.filter((p) => p.account_relationship === 'self'),
        })
        : null;
      if (problem) throw new ConflictError(problem);
      if (thisIsMe) {
        // The owner's own profile is named as the account is, once, when it is added; never kept in step.
        const account = await userRepository.findById(userId);
        fields.firstName = account.first_name;
        fields.lastName = account.last_name;
      }
    }
    // [1.161.0] Patients are no longer asked: who pays is answered by each booking, and a category they
    // chose decided nothing. The desk still sets it, and it prints on the report.
    fields.patientTypeId = await patientRepository.findPatientTypeIdByName('Self Pay');
    // [1.160.0] Nothing stopped one account adding the same person twice, a double-click included, and
    // each profile then held half of that person's visits. The desk has been asked since [1.129.0].
    const same = await patientRepository.findSameOnAccount(userId, fields);
    if (same) {
      const error = new Error(`${same.first_name} ${same.last_name}, with this birthdate, is already on your account. Choose that profile instead.`);
      error.statusCode = 409;
      throw error;
    }
    return await db.withTransaction(async () => {
      const created = await patientRepository.createPatient({
        userId,
        ...fields,
        email: normaliseEmail(patientData.email),
        accountRelationship: thisIsMe ? 'self' : null,
      });
      if (!document) return created;
      return await patientRepository.setIdentityDocument(created.id, {
        kind: documentKind || 'valid_id',
        fileName: path.basename(document.path),
        mimeType: document.mimetype,
        uploadedBy: actorId,
      });
    });
  }

  /**
   * [1.208.0] Attach or replace the ID or consent form on a profile already on file: one made before this was
   * asked, or a better photo. Whose may be changed is getPatientById's (a patient their own, staff by scope);
   * an account cannot act for an adult who is not its owner. A new document clears the staff check.
   */
  /**
   * [1.208.0] The record, if this caller may act on it: staff by getPatientById's department scope, a patient only
   * their own account's. getPatientById itself does not check a patient's ownership (the profile routes do, in the
   * controller), so every identity-document door goes through here.
   */
  async patientForIdentity(id, requestingUser) {
    const patient = await this.getPatientById(id, requestingUser);
    if (!isStaffUser(requestingUser) && Number(patient.user_id) !== Number(requestingUser?.userId)) {
      throw new ForbiddenError('Access forbidden. This profile does not belong to your account.');
    }
    return patient;
  }

  async uploadIdentityDocument(id, document, requestingUser) {
    if (!document) throw new ValidationError('Attach the photo or PDF of the ID or consent form.');
    const before = await this.patientForIdentity(id, requestingUser);
    if (!isStaffUser(requestingUser) && await accountHolderGuard.started()) {
      await accountHolderGuard.assertMayActFor(before, requestingUser);
    }
    const birthdate = accountHolderGuard.ymd(before.birthdate);
    const kind = documentKindFor(birthdate, localToday()) || 'valid_id';
    const updated = await patientRepository.setIdentityDocument(id, {
      kind, fileName: path.basename(document.path), mimeType: document.mimetype, uploadedBy: requestingUser.userId,
    });
    if (before.identity_doc_path) {
      fs.unlink(path.join(PROFILE_DOCUMENT_UPLOAD_ROOT, path.basename(before.identity_doc_path)), () => {});
    }
    await auditService.log({
      actorId: requestingUser.userId, action: 'patient.identity_document', entityType: 'patient', entityId: Number(id),
      description: `${before.identity_doc_path ? 'Replaced' : 'Attached'} the ${labelOf(kind)} of ${before.first_name} ${before.last_name} (PT-${id})`,
    });
    return updated;
  }

  /** [1.208.0] The ID or consent form file: the patient's own, or staff who may correct records (not departments). */
  async getIdentityDocumentFile(id, requestingUser) {
    const patient = await this.patientForIdentity(id, requestingUser);
    const staff = isStaffUser(requestingUser);
    if (staff && !requestingUser.roles?.includes('SuperAdmin') && !(requestingUser.permissions || []).includes('patients:update')) {
      throw new ForbiddenError('The ID or consent form is for the staff who keep patient records.');
    }
    if (!patient.identity_doc_path) throw new NotFoundError('No ID or consent form is on file for this profile.');
    const absolutePath = path.join(PROFILE_DOCUMENT_UPLOAD_ROOT, path.basename(patient.identity_doc_path));
    if (!fs.existsSync(absolutePath)) throw new NotFoundError('The ID or consent form could not be found on the server.');
    if (staff) {
      await auditService.logPhiRead({
        actorId: requestingUser.userId, patientId: Number(id), resource: 'identity_document',
        description: `Opened the ${labelOf(patient.identity_doc_kind)} of ${patient.first_name} ${patient.last_name}`,
      });
    }
    return { absolutePath, mimeType: patient.identity_doc_mime_type || 'application/octet-stream' };
  }

  /** [1.208.0] Staff compared the document with the person (or take that back). Logged either way. */
  async setIdentityVerified(id, verified, requestingUser) {
    const patient = await this.patientForIdentity(id, requestingUser);
    if (!patient.identity_doc_path) throw new ConflictError('There is no ID or consent form on this profile to check yet.');
    await patientRepository.setIdentityVerified(id, verified ? requestingUser.userId : null);
    const updated = await patientRepository.findPatientById(id);
    await auditService.log({
      actorId: requestingUser.userId, action: verified ? 'patient.identity_verified' : 'patient.identity_unverified',
      entityType: 'patient', entityId: Number(id),
      description: `${verified ? 'Checked' : 'Took back the check of'} the ${labelOf(patient.identity_doc_kind)} of ${patient.first_name} ${patient.last_name} (PT-${id})`,
    });
    return updated;
  }

  /** [1.203.0] An address a member of staff put on a new record at the desk. */
  async noteEmailRecordedBy(patientId, userId) {
    await patientRepository.setEmailRecordedBy(patientId, userId);
  }

  /** [1.203.0] The Desk's "Now 18, no account yet": records taken out of an account at 18, no account since. */
  async nowAdultWithoutAccount() {
    const rows = await patientRepository.findNowAdultWithoutAccount();
    return rows.map((r) => ({
      patientId: r.id, name: `${r.first_name} ${r.last_name}`, since: r.adult_unlinked_at, hasEmail: r.has_email,
    }));
  }

  async getClientPatients(userId) {
    return await patientRepository.findPatientsByUserId(userId);
  }

  /**
   * `requestingUser` is optional so the internal callers that already know what they are doing
   * (the visit flow, the booking wizard) are unaffected. Passed from the controller for the two
   * routes a human hits, which are the ones that need confining.
   */
  async getPatientById(id, requestingUser) {
    const patient = await patientRepository.findPatientById(id);
    if (!patient) {
      const error = new Error('Patient profile not found');
      error.statusCode = 404;
      throw error;
    }

    const scope = requestingUser ? departmentScopeFor(requestingUser) : null;
    if (scope) {
      const covered = await patientRepository.patientHasWorkInDepartments(patient.id, scope);
      if (!covered) {
        // 404, not 403. A 403 confirms the record exists, which is itself a disclosure — "does
        // this clinic have a patient called X" is the question the scoping is there to refuse.
        // Same reasoning the search uses by simply not returning the row.
        const error = new Error('Patient profile not found');
        error.statusCode = 404;
        throw error;
      }
    }

    return patient;
  }

  /**
   * The department scope applies to writes as well as reads, and this is the more important of
   * the two: birthdate and sex are the fields diagnostic reference ranges key off, so editing
   * another department's patient is a clinical-safety question, not only a privacy one.
   *
   * Reusing getPatientById means the read guard and the write guard cannot drift apart — a second
   * copy of the same check is a second thing to forget when the rule changes.
   */
  async updatePatientProfile(id, patientData, requestingUser) {
    const before = await this.getPatientById(id, requestingUser);

    // An omitted field is not an instruction to erase. `updatePatient` writes every column
    // unconditionally, so a caller sending only the fields it cares about would blank the rest —
    // the same defect [1.54.0] found in the Services Catalogue, where a status toggle deleted a
    // test's preparation. Here it would silently discard the address a patient's results go to.
    const email = patientData.email === undefined
      ? (before.email ?? null)
      : normaliseEmail(patientData.email);

    const fields = normalisePatientFields(patientData, localToday());
    // [1.174.0] Like email: a caller that does not send the emergency contact keeps it.
    if (patientData.emergencyContactName === undefined) fields.emergencyContactName = before.emergency_contact_name ?? null;
    if (patientData.emergencyContactNumber === undefined) fields.emergencyContactNumber = before.emergency_contact_number ?? null;
    // [1.161.0] Whatever the desk recorded stays: a patient no longer sets it.
    if (!isStaffUser(requestingUser)) fields.patientTypeId = before.patient_type_id;

    // [1.152.0] Steven's call. A released report went out under this name, birthdate and sex, and the
    // record is what every screen and the verification page read them from: a patient could rewrite
    // them afterwards and the old report would then seem to belong to someone else. Ask the clinic;
    // staff can still correct them, and that is logged below. Contact details stay the patient's.
    // [1.187.0] One adult per account. An adult's record that is not the owner's is theirs to change,
    // not the account's; and a new birthdate must not make a child's profile a second adult, or the
    // owner's own younger than an owner may be.
    if (!isStaffUser(requestingUser) && await accountHolderGuard.started()) {
      await accountHolderGuard.assertMayActFor(before, requestingUser);
      const { ownerMinAge } = await accountHolderGuard.settings();
      const age = ageOn(fields.birthdate, localToday());
      if (before.account_relationship === 'self' && age !== null && age < ownerMinAge) {
        throw new ConflictError(`Your own profile is for someone ${ownerMinAge} or over. If the date of birth is wrong, the clinic's front desk can correct it.`);
      }
      if (before.account_relationship !== 'self' && before.account_consent_basis !== RESPONSIBLE && age !== null && age >= ADULT_AGE) {
        throw new ConflictError(adultNeedsOwnAccount(`${fields.firstName} ${fields.lastName}`));
      }
    }

    if (!isStaffUser(requestingUser) && await patientRepository.hasReleasedReport(id)) {
      const d = new Date(before.birthdate);
      const birthdate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const changed = fields.firstName !== before.first_name || fields.lastName !== before.last_name
        || fields.birthdate !== birthdate || fields.sex !== before.sex;
      if (changed) {
        throw new ForbiddenError('This record has a released report, so its name, birthdate and sex can only be corrected by the clinic. Please ask at the front desk or call us.');
      }
    }

    const updated = await patientRepository.updatePatient(id, { ...fields, email });
    // [1.203.0] A changed address: recorded by staff (their id), or typed by the patient (nobody).
    if ((email || null) !== (before.email || null)) {
      await patientRepository.setEmailRecordedBy(id, email && isStaffUser(requestingUser) ? requestingUser.userId : null);
    }

    // Audited with a field-level diff, not a bare "patient updated". [1.24.0]
    //
    // Two of these fields are clinical inputs rather than contact details: diagnostic reference
    // ranges are banded by age and by sex, so correcting a birthdate silently re-interprets every
    // result already on that patient's file. "Someone edited this record" does not answer the
    // question that gets asked afterwards, which is always what it said before.
    //
    // Only what actually changed is recorded. Saving a form without touching it is not an event,
    // and logging it anyway is the fan-out mistake that buried notification_reads.
    const changes = describeChanges(before, updated);
    if (changes.length > 0) {
      await auditService.log({
        actorId: requestingUser?.userId,
        action: 'patient.updated',
        entityType: 'patient',
        entityId: Number(id),
        description: `${before.first_name} ${before.last_name} (PT-${id}): ${changes.join('; ')}`,
      });
    }

    return updated;
  }

  /**
   * The roster, browsed or searched. [1.56.0]
   *
   * A query is no longer required. It used to be, so the screen opened on "search for a patient
   * to begin" and there was no way to simply LOOK at the records — which is what somebody sitting
   * down to review them wants. Two characters is still the floor when a query IS given, because a
   * single letter matches most of a roster and is a scan wearing a search box.
   */
  async searchPatients(query, requestingUser, { from, to, includeArchived, page, limit } = {}) {
    const trimmed = (typeof query === 'string' ? query : '').trim();
    if (trimmed && trimmed.length < 2) {
      const error = new Error('Search for at least 2 characters, or clear the box to browse.');
      error.statusCode = 400;
      throw error;
    }

    if ((from && !to) || (to && !from)) {
      const error = new Error('Give both a start and an end date, or neither.');
      error.statusCode = 400;
      throw error;
    }

    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);

    // Archived records are hidden from everyone by default and revealed only on request. Whether
    // the CALLER may reveal them is the route's business, not this method's.
    const { patients, total } = await patientRepository.findPatients({
      query: trimmed || null,
      departments: departmentScopeFor(requestingUser),
      from: from || null,
      to: to || null,
      includeArchived: Boolean(includeArchived),
      // [1.108.0] The front desk and the till see who a patient is, not what their reports say:
      // the result columns are sent only to someone who may read results.
      includeResults: mayReadResults(requestingUser),
      limit: limitNum,
      offset: (pageNum - 1) * limitNum,
    });

    return {
      patients,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(total / limitNum)),
    };
  }

  /**
   * Archive a record, or put it back. [1.56.0]
   *
   * Deliberately NOT a delete, and the service refuses to pretend otherwise: nothing is removed,
   * the visits and bills and results all stay, and the record is simply out of the roster the
   * front desk searches. Audited, because hiding somebody's medical record is an editorial act
   * and "who did this" is the first question asked when a record cannot be found.
   */
  async setArchived(patientId, archived, requestingUser) {
    const before = await patientRepository.findPatientById(patientId);
    if (!before) {
      const error = new Error('Patient not found');
      error.statusCode = 404;
      throw error;
    }

    if (Boolean(before.archived_at) === Boolean(archived)) {
      // Not an error — the caller and the record already agree. Returning the row keeps a
      // double-click idempotent rather than turning it into a failure the reader has to read.
      return before;
    }

    // Not while something is still open. [1.123.0] An archived record leaves the roster and the
    // Desk's search, so archiving a patient who is in the building, or booked, hid them from the
    // very people about to look for them.
    const updated = await db.withTransaction(async () => {
    // [1.170.0] Checked under the patient's lock, which starting a visit and booking take too:
    // archived while the desk opened a visit, both went through.
    await patientRepository.lockPatient(patientId);
    if (archived) {
      const open = await patientRepository.findOpenWork(patientId);
      const reason = open.in_progress
        ? 'they have a visit still being worked on'
        : open.unpaid_today
          ? 'they have an unpaid visit at the Desk today'
          : open.next_booking
            ? `they have a booking on ${open.next_booking}`
            : null;
      if (reason) {
        const error = new Error(
          `${before.first_name} ${before.last_name} can't be archived yet: ${reason}. Archive them once it is finished or moved.`
        );
        error.statusCode = 409;
        throw error;
      }
    }

      const row = await patientRepository.setPatientArchived(patientId, {
        archived: Boolean(archived),
        actorId: requestingUser?.userId ?? null,
      });
      // An archived record is offered to nobody. [1.136.0]
      if (archived) {
        await patientInvitationRepository.revokeOpenForPatient(patientId, {
          actorId: requestingUser?.userId ?? null, reason: 'archived',
        });
      }
      return row;
    });

    await auditService.log({
      actorId: requestingUser?.userId,
      action: archived ? 'patient.archived' : 'patient.restored',
      entityType: 'patient',
      entityId: Number(patientId),
      description: `${before.first_name} ${before.last_name} (PT-${patientId}) ${archived ? 'archived — hidden from the active roster' : 'restored to the active roster'}`,
    });

    return updated;
  }

  /** What the caller is allowed to see, so the UI can say so rather than looking broken. */
  departmentScopeFor(requestingUser) {
    return departmentScopeFor(requestingUser);
  }

  async getPatientTypes() {
    return await patientRepository.findPatientTypes();
  }

  /**
   * [1.194.0] Records a PWD ID on the patient record, at the desk: its number, who set it and when,
   * on the Activity Log. Empty clears it. A visit joining the queue afterwards is a priority (RA 10754).
   */
  async setPwdId(patientId, idNumber, requestingUser) {
    const patient = await patientRepository.findPatientById(patientId);
    if (!patient) {
      const error = new Error('Patient not found');
      error.statusCode = 404;
      throw error;
    }
    const value = idNumber === null || idNumber === undefined ? '' : String(idNumber).trim();
    if (value.length > 50) {
      const error = new Error('A PWD ID number is at most 50 characters.');
      error.statusCode = 400;
      throw error;
    }
    const updated = await patientRepository.setPwdId(patientId, value || null, requestingUser?.userId || null);
    await require('./auditService').log({
      actorId: requestingUser?.userId,
      action: value ? 'patient.pwd_id_set' : 'patient.pwd_id_cleared',
      entityType: 'patient',
      entityId: Number(patientId),
      description: value
        ? `${patient.first_name} ${patient.last_name} (PT-${patient.id}): PWD ID ${value} recorded, a priority in the queue`
        : `${patient.first_name} ${patient.last_name} (PT-${patient.id}): PWD ID removed from the record`,
    });
    return updated;
  }

  /**
   * [1.202.0] Records the senior citizen ID number on the record, at the desk ("we note the senior id num"):
   * who set it and when, on the Activity Log. Empty clears it. A Senior Citizen discount at the till, or
   * declared online, is pre-filled with it. It decides nothing about priority: age does (utils/priority.js).
   */
  async setSeniorId(patientId, idNumber, requestingUser) {
    const patient = await patientRepository.findPatientById(patientId);
    if (!patient) {
      const error = new Error('Patient not found');
      error.statusCode = 404;
      throw error;
    }
    const value = idNumber === null || idNumber === undefined ? '' : String(idNumber).trim();
    if (value.length > 50) {
      const error = new Error('A senior citizen ID number is at most 50 characters.');
      error.statusCode = 400;
      throw error;
    }
    const updated = await patientRepository.setSeniorId(patientId, value || null, requestingUser?.userId || null);
    await require('./auditService').log({
      actorId: requestingUser?.userId,
      action: value ? 'patient.senior_id_set' : 'patient.senior_id_cleared',
      entityType: 'patient',
      entityId: Number(patientId),
      description: value
        ? `${patient.first_name} ${patient.last_name} (PT-${patient.id}): senior citizen ID ${value} recorded`
        : `${patient.first_name} ${patient.last_name} (PT-${patient.id}): senior citizen ID removed from the record`,
    });
    return updated;
  }
}

module.exports = new PatientService();
