/**
 * The clinic's own identity, served at runtime.
 *
 * These values already existed on the frontend as build-time `VITE_CLINIC_*` constants, and that
 * was the wrong mechanism for who has to set them. Vite inlines `import.meta.env` when the bundle
 * is built, so entering the clinic's TIN meant editing `frontend/.env` and running `npm run
 * build` — which is not something a clinic administrator will ever do, and is why the field was
 * still empty months after it was added. The receipt consequently kept printing "not a
 * BIR-registered Official Receipt" with no practical route to changing that.
 *
 * Reading them here instead makes it a backend `.env` edit and a restart: the same operation as
 * changing the SMTP password, which somebody does actually perform.
 *
 * Public and unauthenticated on purpose. Every field is already printed on the public website's
 * footer, on the services page and on any receipt handed across the counter — a TIN and a
 * business permit are published identifiers, not secrets. Gating them would only mean the login
 * page could not render the clinic's own address.
 *
 * Anything unset is returned as an empty string rather than omitted, so the frontend's merge is a
 * plain "use this if it is non-empty" and never has to distinguish absent from blank.
 */
const env = (name) => (process.env[name] || '').trim();
const { ARRIVAL_LEAD_MINUTES } = require('../constants/scheduling');

class ClinicController {
  async getIdentity(req, res, next) {
    try {
      return res.status(200).json({
        status: 'success',
        data: {
          clinic: {
            // Contact details, overridable but rarely changed — the frontend keeps sensible
            // defaults for these, so an unset value here simply leaves the built-in one alone.
            name: env('CLINIC_NAME'),
            shortName: env('CLINIC_SHORT_NAME'),
            address: env('CLINIC_ADDRESS'),
            // The services line printed beneath the clinic name on every result form. [1.52.0]
            services: env('CLINIC_SERVICES'),
            phone: env('CLINIC_PHONE'),
            email: env('CLINIC_EMAIL'),
            // The Facebook page the public site links to. [1.72.0] The frontend renders it only
            // if it is an https:// address, so a mistyped value shows no link rather than a
            // broken one.
            facebook: env('CLINIC_FACEBOOK'),
            // The clinic's pin on Google Maps. [1.174.0] Same rule: only an https:// address
            // becomes a link; otherwise the site searches Maps for the name and address.
            mapsUrl: env('CLINIC_MAPS_URL'),
            // A sole proprietorship's receipts name the proprietor; the clinic's own invoice
            // booklet prints "JESIE B. ENLOGADA - Prop." beneath the trade name.
            proprietor: env('CLINIC_PROPRIETOR'),
            // Who signs "Noted by" on a printed report, and their title. [1.118.0] Separate from
            // the proprietor above, which prints on every receipt: the person who notes the
            // clinic's reports can change without the receipts changing.
            reportNotedBy: env('CLINIC_REPORT_NOTED_BY'),
            reportNotedByTitle: env('CLINIC_REPORT_NOTED_BY_TITLE'),

            // Whether the clinic is VAT-registered, as a string so it travels through the same
            // "use it if non-empty" merge as every other field. It belongs on the receipt for
            // the same reason it is stamped on the paper booklet: a non-VAT invoice cannot be
            // used to claim input taxes, and the document has to say so. Mirrors
            // CLINIC_VAT_REGISTERED, which also drives how a senior/PWD discount is computed.
            vatRegistered: process.env.CLINIC_VAT_REGISTERED === 'false' ? 'false' : 'true',

            // The statutory identifiers. Blank unless configured, and deliberately given no
            // fallback anywhere: an invented TIN on a document a patient files for reimbursement
            // is a false record, which is worse than an obviously provisional one.
            // How early a patient should be at the desk, in minutes. [1.63.0] Served here rather
            // than duplicated as a frontend constant because the same figure appears on the
            // booking confirmation, the confirmation email, the booking pass and the day-before
            // reminder — and four copies is three places a clinic changes the policy and one it
            // misses. A string, like every other field, so it merges through the same
            // use-it-if-non-empty rule.
            arrivalLeadMinutes: String(ARRIVAL_LEAD_MINUTES),

            tin: env('CLINIC_TIN'),
            businessPermit: env('CLINIC_PERMIT'),
            accreditation: env('CLINIC_ACCREDITATION'),
          },
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new ClinicController();
