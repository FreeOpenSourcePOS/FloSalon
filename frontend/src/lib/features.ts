/**
 * Parts of docs/design/money.md that have their place but do not work yet. The package that builds one
 * switches it on here.
 */
export const SHOWN: Record<'cash' | 'pay' | 'audit' | 'discounts' | 'commission', boolean> = {
  cash: true, // day close
  pay: true, // commission and tips
  audit: false, // activity log
  discounts: true, // settings tab
  commission: true, // settings tab
};
