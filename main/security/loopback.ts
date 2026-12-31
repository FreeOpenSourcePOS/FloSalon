import type { Request } from 'express';
import { isLoopbackAddress } from './local-network';

/** True when the request comes from this computer. Reads the socket, which no header can change. */
export const isFromThisComputer = (req: Request): boolean => isLoopbackAddress(req.socket.remoteAddress);
