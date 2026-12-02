/**
 * The parent or guardian consent form, as an A4 PDF. [1.208.0]
 *
 * A patient adding a child's profile downloads it with the guardian's name already printed under the signature
 * line ("signature over printed name") and the child's details filled in when known, prints it, signs it and
 * uploads a photo. Blank where a detail is not known, so the same form serves the desk and a handwritten copy
 * can follow it line for line. Standard PDF fonts (WinAnsi), so no font file is needed; text outside WinAnsi is
 * replaced rather than failing the download.
 */

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const A4 = [595.28, 841.89];
const MARGIN = 56;
const INK = rgb(0.1, 0.1, 0.1);
const GREY = rgb(0.35, 0.35, 0.35);

// pdf-lib's standard fonts encode WinAnsi only. Keep Filipino names (ñ, é) and curly quotes; drop the rest.
const winAnsi = (value) => String(value ?? '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/[^\x20-\x7E -ÿ]/g, '?');

function wrap(text, font, size, width) {
  const words = winAnsi(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > width && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * @param {object} p
 * @param {{ name: string, services?: string, address?: string, phone?: string, email?: string }} p.clinic
 * @param {string} [p.guardianName]  printed under the signature line; blank when not known
 * @param {{ firstName?: string, lastName?: string, birthdate?: string, sex?: string }} [p.child]
 * @returns {Promise<Uint8Array>}
 */
async function buildConsentFormPdf({ clinic, guardianName = '', child = {} }) {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Parent or Guardian Consent Form');
  pdf.setCreator(winAnsi(clinic.name));
  const page = pdf.addPage(A4);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const width = A4[0] - MARGIN * 2;
  let y = A4[1] - MARGIN;

  const centre = (text, font, size, color = INK) => {
    const t = winAnsi(text);
    page.drawText(t, { x: (A4[0] - font.widthOfTextAtSize(t, size)) / 2, y, size, font, color });
    y -= size + 4;
  };
  const para = (text, { font = regular, size = 10.5, gap = 6, indent = 0, color = INK } = {}) => {
    for (const line of wrap(text, font, size, width - indent)) {
      page.drawText(line, { x: MARGIN + indent, y, size, font, color });
      y -= size + 3.5;
    }
    y -= gap;
  };
  // A label, then a line to write on; a value already known is printed on the line.
  const field = (label, value = '', lineWidth = width - 170) => {
    page.drawText(winAnsi(label), { x: MARGIN, y, size: 10.5, font: bold, color: INK });
    const x = MARGIN + 170;
    page.drawLine({ start: { x, y: y - 3 }, end: { x: x + lineWidth, y: y - 3 }, thickness: 0.7, color: INK });
    if (value) page.drawText(winAnsi(value), { x: x + 4, y: y + 1, size: 11, font: regular, color: INK });
    y -= 26;
  };
  const box = (x, label) => {
    page.drawRectangle({ x, y: y - 1, width: 9, height: 9, borderColor: INK, borderWidth: 0.8 });
    page.drawText(label, { x: x + 14, y, size: 10.5, font: regular, color: INK });
  };

  // Letterhead
  centre(clinic.name, bold, 15);
  if (clinic.services) centre(clinic.services, regular, 9, GREY);
  if (clinic.address) centre(clinic.address, regular, 9, GREY);
  const contact = [clinic.phone, clinic.email].filter(Boolean).join('  |  ');
  if (contact) centre(contact, regular, 9, GREY);
  y -= 4;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 1, color: INK });
  y -= 26;
  centre('PARENT OR GUARDIAN CONSENT FORM', bold, 14);
  centre('For a patient under 18 years old', regular, 10, GREY);
  y -= 14;

  page.drawText('THE CHILD', { x: MARGIN, y, size: 10, font: bold, color: GREY });
  y -= 20;
  field("Child's full name", [child.firstName, child.lastName].filter(Boolean).join(' '));
  field('Date of birth', child.birthdate || '', 160);
  field('Sex', child.sex || '', 160);
  y -= 4;

  page.drawText('THE PARENT OR GUARDIAN', { x: MARGIN, y, size: 10, font: bold, color: GREY });
  y -= 20;
  field('Full name', guardianName);
  page.drawText('Relationship to the child', { x: MARGIN, y, size: 10.5, font: bold, color: INK });
  box(MARGIN + 170, 'Mother');
  box(MARGIN + 240, 'Father');
  box(MARGIN + 305, 'Legal guardian');
  y -= 18;
  box(MARGIN + 170, 'Other:');
  page.drawLine({ start: { x: MARGIN + 222, y: y - 3 }, end: { x: MARGIN + width, y: y - 3 }, thickness: 0.7, color: INK });
  y -= 26;
  field('Contact number', '', 200);
  y -= 6;

  para(`I, ${guardianName || '____________________________'}, am the parent or legal guardian of the child named above, and I consent to the following:`, { gap: 8 });
  const points = [
    `1. The creation of the child's patient profile under my patient portal account at ${clinic.name}.`,
    "2. Booking and paying for the child's diagnostic tests, and receiving the child's released results on the child's behalf.",
    "3. The clinic collecting and processing the child's personal and health information for these purposes, as provided by the Data Privacy Act of 2012 (Republic Act No. 10173).",
  ];
  points.forEach((p) => para(p, { indent: 14, gap: 4 }));
  y -= 4;
  para('I confirm that the information above is true. I understand that some tests, such as HIV testing, follow their own consent rules and are done only at the clinic, and that once the child turns 18 the record leaves my account so that the child can keep their own.', { gap: 30 });

  // Signature over printed name, and the date.
  const sigWidth = 250;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + sigWidth, y }, thickness: 0.8, color: INK });
  page.drawLine({ start: { x: MARGIN + sigWidth + 60, y }, end: { x: MARGIN + width, y }, thickness: 0.8, color: INK });
  if (guardianName) {
    const n = winAnsi(guardianName).toUpperCase();
    const size = 11;
    page.drawText(n, { x: MARGIN + (sigWidth - bold.widthOfTextAtSize(n, size)) / 2, y: y + 4, size, font: bold, color: INK });
  }
  y -= 13;
  page.drawText('Signature over printed name of parent or guardian', { x: MARGIN, y, size: 9, font: regular, color: GREY });
  page.drawText('Date signed', { x: MARGIN + sigWidth + 60, y, size: 9, font: regular, color: GREY });
  y -= 36;

  para('How to send it: print this form, sign above your printed name, and upload a clear photo of the whole page when you add the child\'s profile. A handwritten form with the same details and your signature is accepted. Bring the signed original and your own valid ID when the child visits.', { size: 9, color: GREY, gap: 0 });

  return pdf.save();
}

module.exports = { buildConsentFormPdf, winAnsi };
