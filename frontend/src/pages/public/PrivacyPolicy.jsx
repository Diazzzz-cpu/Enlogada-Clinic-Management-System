import React from 'react';
import PublicHeader from '../../components/PublicHeader';
import PublicFooter from '../../components/PublicFooter';
import PageHero from '../../components/public/PageHero';
import LegalDocument from '../../components/public/LegalDocument';
import { ShieldCheck, Lock, Eye, Mail, UserCheck } from 'lucide-react';
import { useClinic } from '../../lib/clinic';

// The policy's words are unchanged by the [1.72.0] restyle; only the page around them is new.
const SECTIONS = [
  {
    id: 'what-we-collect',
    icon: Eye,
    title: 'What We Collect',
    body: `When you register an account, book an appointment, or visit the clinic, we collect the personal
      and medical information needed to provide diagnostic services — your name, contact details, birthdate,
      address, and the test results, findings, and visit history tied to your patient record. Payment
      transactions record the amount, method, and reference number, not full card or account details.`,
  },
  {
    id: 'how-we-use-it',
    icon: Lock,
    title: 'How We Use It',
    body: `Your information is used to register and check you in for visits, bill for services rendered,
      release diagnostic results to you and to staff directly involved in your care, and to send
      appointment or result-ready notifications. We do not sell patient data, and we do not use it for
      advertising.`,
  },
  {
    id: 'who-can-see-it',
    icon: ShieldCheck,
    title: 'Who Can See It',
    body: `Access is role-based: front-desk staff see visit and scheduling details, diagnostic staff see
      only the test categories relevant to their department, and billing staff see payment information.
      Your diagnostic results are visible to you and to the staff who processed them. Administrative roles
      oversee the system for clinic operations, not to read individual results without cause.`,
  },
  {
    id: 'emails',
    icon: Mail,
    title: 'Emails We Send',
    body: `We email you the codes that confirm your sign-up and password changes, your booking
      confirmation and reminder, your payment confirmation, a note when your results are ready, a note
      the morning after a paid booking nobody came for, one question about how your visit went, and a
      report when you ask the clinic to send it. A results-ready note names no test and carries no
      result. We do not send marketing email.`,
  },
  {
    id: 'how-long',
    icon: ShieldCheck,
    title: 'How Long We Keep It',
    body: `We keep your patient record and results for 10 years. After that a record with no activity is
      archived: it is taken out of daily use and kept secure, not deleted, and the clinic can restore it.`,
  },
  {
    id: 'your-rights',
    icon: Mail,
    title: 'Your Rights',
    body: `Under the Philippine Data Privacy Act of 2012, you may request access to, correction of, or
      deletion of your personal data, subject to our recordkeeping obligations as a healthcare provider.
      To make a request, contact the clinic's Data Protection Officer, its Administrator, using the details below.`,
  },
];

/**
 * [1.202.0] The clinic's answer: its Data Protection Officer is the clinic's Administrator. Named by role,
 * with the clinic's live contact details (useClinic), so a corrected number reaches this page too.
 */
function dpoSection(clinic) {
  return {
    id: 'data-protection-officer',
    icon: UserCheck,
    title: 'Data Protection Officer',
    body: (
      <span data-testid="privacy-dpo">
        The clinic&apos;s Data Protection Officer is its <strong>Administrator</strong>. Write to them at{' '}
        <a className="font-semibold text-brand-700 underline [overflow-wrap:anywhere]" href={`mailto:${clinic.email}`}>{clinic.email}</a>, call{' '}
        <a className="font-semibold text-brand-700 underline" href={`tel:${String(clinic.phone || '').replace(/\s+/g, '')}`}>{clinic.phone}</a>,
        or ask at the clinic: {clinic.address}.
      </span>
    ),
  };
}

const PrivacyPolicy = ({ onNavigate }) => {
  const clinic = useClinic();
  return (
  <div className="flex min-h-screen flex-col bg-canvas">
    <PublicHeader overlay currentTab="privacy" onNavigate={onNavigate} />
    <PageHero
      id="privacy-title"
      eyebrow="Your data"
      title={<>Privacy <span className="text-gradient-aurora">policy</span></>}
      subtitle="How Enlogada Ultrasound & Diagnostic Clinic collects, uses, and protects your personal and medical information."
    />
    <LegalDocument sections={[...SECTIONS, dpoSection(clinic)]} contactPrompt="Questions about this policy? Email us at" />
    <PublicFooter onNavigate={onNavigate} />
  </div>
  );
};

export default PrivacyPolicy;
