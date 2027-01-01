/** The waitlist (docs/design/daily-running.md 3 and 4). Mounted for `appointments.manage`. */
import { Router } from 'express';
import {
  closeEntry, createEntry, listWaitlist, matchesFor, openingsFor, reopenEntry, updateEntry,
} from '../services/waitlist';
import { actorId, handle } from './appointments';

const router = Router();

router.get('/', handle(() => listWaitlist()));
router.get('/matches', handle((req) => matchesFor(req.query)));
router.post('/', handle((req) => createEntry(req.body, actorId(req)), 201));
router.put('/:id', handle((req) => updateEntry(String(req.params.id), req.body)));
router.post('/:id/close', handle((req) => closeEntry(String(req.params.id), req.body)));
router.post('/:id/reopen', handle((req) => reopenEntry(String(req.params.id), req.body)));
router.get('/:id/openings', handle((req) => openingsFor(String(req.params.id))));

export const waitlistRoutes = router;
