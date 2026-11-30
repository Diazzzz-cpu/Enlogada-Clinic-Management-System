import React from 'react';
import PreparationField from './PreparationField';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { OFFERED_CATEGORIES } from '../../lib/categories';
import { SEX_LIMIT_OPTIONS } from '../../lib/sexLimit';

/**
 * Adding or editing a service.
 *
 * Lifted out of ServicesCatalog, which held the service list, the provider list and their
 * four dialogs in one 688-line file.
 * 
 * The preparation field is the point of this form as much as the price: it is the sentence
 * the day-before reminder carries, and the only place anyone can write it.
 */
export default function ServiceFormDialog({ catalogue }) {
  return (
      <Dialog open={catalogue.showModal} onOpenChange={(open) => { if (!open) catalogue.closeModal(); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900">
              {catalogue.editingTest ? 'Edit Diagnostic Service' : 'Add New Diagnostic Service'}
            </DialogTitle>
            <DialogDescription className="text-xs text-gray-500">
              {catalogue.editingTest
                ? 'Update service details and price. Changes will take effect immediately.'
                : 'Add a new service to the clinic catalog and public website.'}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={catalogue.save} className="space-y-4 pt-2">
            {catalogue.modalError && (
              <div className="bg-red-50 border border-red-100 text-red-600 rounded-xl p-3 flex items-center space-x-2 text-xs">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{catalogue.modalError}</span>
              </div>
            )}

            {catalogue.modalSuccess && (
              <div className="bg-emerald-50 border border-emerald-100 text-emerald-700 rounded-xl p-3 flex items-center space-x-2 text-xs">
                <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                <span>{catalogue.modalSuccess}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-gray-700" htmlFor="servicescatalog-diagnostic-category">Diagnostic Category</label>
              <Select
                value={catalogue.form.categoryId}
                onValueChange={val => catalogue.setForm({...catalogue.form, categoryId: val})}
              >
                <SelectTrigger className="rounded-xl" id="servicescatalog-diagnostic-category">
                  <SelectValue placeholder="Select category" />
                </SelectTrigger>
                <SelectContent>
                  {/* Only the departments the clinic runs, plus the one a service being edited is
                      already in, so an old ECG entry still shows where it is. [1.124.0] */}
                  {catalogue.categories
                    .filter(cat => OFFERED_CATEGORIES.includes(cat.name) || String(cat.id) === String(catalogue.form.categoryId))
                    .map(cat => (
                    <SelectItem key={cat.id} value={cat.id.toString()}>{cat.name}</SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="servicescatalog-service-name" className="text-xs font-semibold text-gray-700">Service Name</label>
              <Input id="servicescatalog-service-name"
                type="text"
                placeholder="e.g. Abdominal Ultrasound"
                value={catalogue.form.name}
                onChange={e => catalogue.setForm({...catalogue.form, name: e.target.value})}
                className="rounded-xl"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="servicescatalog-price-php" className="text-xs font-semibold text-gray-700">Price (PHP ₱)</label>
              <Input id="servicescatalog-price-php"
                type="number"
                step="0.01"
                placeholder="e.g. 1500.00"
                value={catalogue.form.price}
                onChange={e => catalogue.setForm({...catalogue.form, price: e.target.value})}
                className="rounded-xl"
                required
              />
            </div>

            {/* [1.24.0] The one field that stops a wasted trip. It reaches the patient in the
                booking confirmation email and while they are choosing tests, so it is written
                to them directly — "Nothing to eat…", not "Patient must fast". */}
            <PreparationField
              value={catalogue.form.preparation}
              onChange={(next) => catalogue.setForm({ ...catalogue.form, preparation: next })}
            />

            {/* [1.183.0] Who it can be done for. A package holding it takes the same limit. */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-gray-700" htmlFor="servicescatalog-sex-limit">Who it is for</label>
              <Select
                value={catalogue.form.sexLimit || 'any'}
                onValueChange={(val) => catalogue.setForm({ ...catalogue.form, sexLimit: val === 'any' ? '' : val })}
              >
                <SelectTrigger className="rounded-xl" id="servicescatalog-sex-limit">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SEX_LIMIT_OPTIONS.map((o) => (
                    <SelectItem key={o.value || 'any'} value={o.value || 'any'}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="m-0 text-fine text-slate-500">
                A patient cannot book it for the other sex; the desk can, with a reason. A package holding it is for the same patients only.
              </p>
            </div>

            {/* [1.192.0] How long it takes, for booking capacity and for telling a patient how long their
                tests take; [1.202.0] beside it, how long until the RESULT is ready, labelled so the two are
                never confused; and which arrival windows it can be booked in. */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-gray-700" htmlFor="servicescatalog-minutes">Time in the room (minutes)</label>
                <Input
                  id="servicescatalog-minutes"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={480}
                  step={1}
                  value={catalogue.form.estimatedMinutes ?? ''}
                  onChange={(e) => catalogue.setForm({ ...catalogue.form, estimatedMinutes: e.target.value })}
                  className="rounded-xl"
                />
                <p className="m-0 text-fine text-slate-500">How long the test itself takes. Empty uses the department&apos;s usual time. A booking takes this from its window&apos;s minutes.</p>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-gray-700" htmlFor="servicescatalog-result-minutes">Result ready in (minutes)</label>
                <Input
                  id="servicescatalog-result-minutes"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={1440}
                  step={1}
                  value={catalogue.form.resultMinutes ?? ''}
                  onChange={(e) => catalogue.setForm({ ...catalogue.form, resultMinutes: e.target.value })}
                  className="rounded-xl"
                />
                <p className="m-0 text-fine text-slate-500">How long after the test until the result is ready. Patients are told &ldquo;usually about&rdquo; this; a test past it with no result raises the alert.</p>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-gray-700" htmlFor="servicescatalog-window-limit">When it can be booked</label>
                <Select
                  value={catalogue.form.windowLimit || 'any'}
                  onValueChange={(val) => catalogue.setForm({ ...catalogue.form, windowLimit: val === 'any' ? '' : val })}
                >
                  <SelectTrigger className="rounded-xl" id="servicescatalog-window-limit">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Any window</SelectItem>
                    <SelectItem value="morning">Morning windows only</SelectItem>
                    <SelectItem value="first">The first window only</SelectItem>
                  </SelectContent>
                </Select>
                <p className="m-0 text-fine text-slate-500">For a fasting test. A package holding it takes the same rule.</p>
              </div>
            </div>

            {/* [1.188.0] A result given at the clinic only: never in the portal, never emailed. */}
            <label className="flex cursor-pointer items-start gap-2 pt-1" htmlFor="servicescatalog-clinic-only">
              <input
                type="checkbox"
                id="servicescatalog-clinic-only"
                checked={Boolean(catalogue.form.releaseInPersonOnly)}
                onChange={(e) => catalogue.setForm({ ...catalogue.form, releaseInPersonOnly: e.target.checked })}
                className="mt-0.5 rounded text-brand-600 focus:ring-brand-500"
              />
              <span className="text-xs text-gray-700">
                <span className="font-semibold">Result given at the clinic only</span>
                <span className="block text-fine text-slate-500">Never shown in the patient portal or emailed. For a patient under 18 it is booked at the desk.</span>
              </span>
            </label>

            {catalogue.editingTest && (
              <div className="flex items-center space-x-2 pt-1">
                <input
                  type="checkbox"
                  id="isActive"
                  checked={catalogue.form.isActive}
                  onChange={e => catalogue.setForm({...catalogue.form, isActive: e.target.checked})}
                  className="rounded text-brand-600 focus:ring-brand-500"
                />
                <label htmlFor="isActive" className="text-xs font-semibold text-gray-700 cursor-pointer">
                  Active Service (Visible on website & patient booking)
                </label>
              </div>
            )}

            <div className="flex justify-end space-x-2 pt-3 border-t border-line">
              <Button type="button" variant="outline" onClick={catalogue.closeModal}>Cancel</Button>
              <Button
                type="submit"
                disabled={catalogue.submitting}
                className="bg-primary hover:bg-primary-hover text-primary-foreground"
              >
                {catalogue.submitting ? 'Saving…' : catalogue.editingTest ? 'Update Service' : 'Add Service'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
  );
}
