/**
 * Parts of docs/design/money.md that have their place but do not work yet. The package that builds one
 * switches it on here.
 */
export const SHOWN: Record<'cash' | 'pay' | 'audit' | 'discounts' | 'commission' | 'newRoles', boolean> = {
  cash: false, // day close
  pay: false, // commission and tips
  audit: false, // activity log
  discounts: false, // settings tab
  commission: false, // settings tab
  newRoles: false, // Assistant and Accountant in the sign-in form
};
