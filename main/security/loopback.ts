import type { Request } from 'express';

/** True when the request comes from this computer. Reads the socket, which no header can change. */
export function isFromThisComputer(req: Request): boolean {
  const address = req.socket.remoteAddress ?? '';
  return address === '::1' || /^(::ffff:)?127\./.test(address);
}
