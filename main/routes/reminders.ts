/** Reminders, follow-ups and the message texts (docs/design/daily-running.md 1 and 4). Mounted for `appointments.manage`. */
import { Router } from 'express';
import { requirePermission } from '../services/authorization';
import {
  listFollowUps, listReminders, messageSettings, recordMessage, removeMessage, saveMessageSettings, setNoFollowUp,
} from '../services/reminders';
import { actorId, handle } from './appointments';

const router = Router();

router.get('/', handle((req) => listReminders(req.query)));
router.get('/follow-ups', handle(() => listFollowUps()));
router.post('/messages', handle((req) => recordMessage(req.body, actorId(req)), 201));
router.delete('/messages/:id', handle((req) => removeMessage(String(req.params.id))));
router.get('/settings', handle(() => ({ settings: messageSettings() })));
router.put('/settings', requirePermission('settings.manage'), handle((req) => saveMessageSettings(req.body)));
router.put('/clients/:id/no-follow-up', handle((req) => setNoFollowUp(String(req.params.id), req.body)));

export const reminderRoutes = router;
