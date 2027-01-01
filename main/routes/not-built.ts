import type { Request, Response } from 'express';

/** Holds the place of a route of docs/design/money.md 12, with its permission, until it is built. */
export function notBuilt(_req: Request, res: Response): void {
  res.status(501).json({ error: 'This part of FloSalon is not built yet' });
}
