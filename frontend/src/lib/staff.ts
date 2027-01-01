import type { Product, StaffMember } from '@/lib/types';

/** Whether this person is offered for a service; their own choice wins over their categories. */
export function offers(person: StaffMember, product: Product): boolean {
  const own = person.services?.find((row) => row.service_id === product.id);
  if (own) return own.offered;
  return !person.category_ids?.length || (product.category_id !== null && person.category_ids.includes(product.category_id));
}

/** Price and length of a service with this person. The API decides what is charged. */
export function termsFor(person: StaffMember | undefined, product: Product) {
  const own = product.kind === 'service' ? person?.services?.find((row) => row.service_id === product.id && row.offered) : undefined;
  return { price: own?.price ?? product.price, duration_minutes: own?.duration_minutes ?? (product.service_duration_minutes || 0) };
}
