import React from 'react';
import PageHeader from '../../components/ui/page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { ShieldCheck } from 'lucide-react';
import RoleMatrix from '../../components/admin/RoleMatrix';
import ElevatedAccountsPanel from '../../components/admin/ElevatedAccountsPanel';
import PaymentMethodsPanel from '../../components/admin/PaymentMethodsPanel';
import CashDrawersPanel from '../../components/admin/CashDrawersPanel';
import RegulatoryReportsPanel from '../../components/admin/RegulatoryReportsPanel';
import TwoStepRolesPanel from '../../components/admin/TwoStepRolesPanel';
import PaymentMethodFormDialog from '../../components/admin/PaymentMethodFormDialog';
import { ConfirmDialog } from '../../components/ui/confirm-dialog';
import { useAccessControl } from '../../hooks/useAccessControl';
import { useWhoSeesWhat } from '../../hooks/useWhoSeesWhat';
import { useElevatedAccounts } from '../../hooks/useElevatedAccounts';
import { usePaymentMethodAdmin } from '../../hooks/usePaymentMethodAdmin';

/**
 * The two capabilities an Admin account deliberately does not have.
 *
 * This file used to hold both screens outright — two components of seventeen and eleven state
 * values each, plus this wrapper, in 774 lines. They are separate screens that happen to share a
 * tab strip, so they are separate files now, and their state is in a hook apiece.
 */
const SuperAdminManagement = ({ intent = null }) => {
  const access = useAccessControl();
  // Held here rather than inside the grid, so switching to another tab and back keeps unsaved
  // changes instead of dropping them with the tab's content.
  const grid = useWhoSeesWhat(access);
  const elevated = useElevatedAccounts();
  const paymentMethods = usePaymentMethodAdmin();

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="SuperAdmin only"
        icon={ShieldCheck}
        title="Super Admin"
        description="Who sees what, elevated accounts, the clinic's own payment accounts and the regulatory reports — the capabilities an Admin account deliberately does not have."
      />

      {/* Today's "Publish an account" arrives on its tab. [1.153.0] */}
      <Tabs defaultValue={intent?.tab || 'matrix'} className="w-full space-y-4">
        {/* Wraps on a phone: four tabs are wider than 390 px, and a fixed strip cut the last one to
            "Payment M". */}
        <TabsList className="max-w-full flex-wrap">
          <TabsTrigger value="matrix">Who sees what</TabsTrigger>
          <TabsTrigger value="person">One person</TabsTrigger>
          <TabsTrigger value="accounts">Elevated Accounts</TabsTrigger>
          <TabsTrigger value="payments">Payment Methods</TabsTrigger>
          {/* [1.197.0] */}
          <TabsTrigger value="regulatory">Regulatory Reports</TabsTrigger>
        </TabsList>
        <TabsContent value="matrix" className="m-0 space-y-5">
          <RoleMatrix access={access} grid={grid} mode="role" />
          {/* [1.198.0] */}
          <TwoStepRolesPanel />
        </TabsContent>
        <TabsContent value="person" className="m-0">
          <RoleMatrix access={access} grid={grid} mode="person" />
        </TabsContent>
        <TabsContent value="accounts" className="m-0">
          <ElevatedAccountsPanel elevated={elevated} />
        </TabsContent>
        <TabsContent value="payments" className="m-0">
          <PaymentMethodsPanel paymentMethods={paymentMethods} />
          <CashDrawersPanel />
        </TabsContent>
        <TabsContent value="regulatory" className="m-0">
          <RegulatoryReportsPanel />
        </TabsContent>
      </Tabs>

      <PaymentMethodFormDialog paymentMethods={paymentMethods} />
      <ConfirmDialog
        open={!!paymentMethods.confirmTarget}
        onOpenChange={(open) => { if (!open) paymentMethods.dismissToggle(); }}
        title={paymentMethods.confirmTarget?.is_active ? 'Hide from patients' : 'Offer to patients'}
        description={paymentMethods.confirmTarget && (
          paymentMethods.confirmTarget.is_active
            ? `Stop offering "${paymentMethods.confirmTarget.label}"? Patients will no longer be shown this account. Payments already verified against it are untouched.${
              // [1.153.0] The last one closes online booking, which should not be a surprise.
              paymentMethods.methods.filter((m) => m.is_active).length === 1
                ? ' This is the only account offered, so patients will not be able to book online until one is offered again.'
                : ''
            }`
            : `Offer "${paymentMethods.confirmTarget.label}" again? Patients will be shown this account when they pay online.`
        )}
        confirmLabel={paymentMethods.confirmTarget?.is_active ? 'Hide it' : 'Offer it'}
        onConfirm={paymentMethods.confirmToggle}
        loading={paymentMethods.toggling}
        error={paymentMethods.toggleError}
      />
    </div>
  );
};

export default SuperAdminManagement;
