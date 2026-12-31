/** The service board (docs/design/scheduler.md 5.1 and 6.2). */
import { Router } from 'express';
import { notBuilt } from './not-built';

const router = Router();

router.get('/', notBuilt);

export const boardRoutes = router;
