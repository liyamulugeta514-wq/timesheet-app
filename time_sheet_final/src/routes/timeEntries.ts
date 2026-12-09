import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../database';

const router = Router();

// ---------- Validation ----------
const isoDate = z
  .string()
  .datetime({ message: 'Must be an ISO date-time, e.g. 2026-11-17T09:00:00.000Z' });

const baseFields = {
  taskId: z.number().int().positive(),
  description: z.string().trim().default(''),
  startTime: isoDate,
  endTime: isoDate.nullable().default(null),
};

const endAfterStart = (d: { startTime: string; endTime: string | null }) =>
  d.endTime === null || new Date(d.endTime) >= new Date(d.startTime);
const endAfterStartError = { message: 'endTime must not be before startTime', path: ['endTime'] };

const createSchema = z
  .object({ userId: z.number().int().positive(), ...baseFields })
  .refine(endAfterStart, endAfterStartError);

const updateSchema = z.object(baseFields).refine(endAfterStart, endAfterStartError);

const startSchema = z.object({
  userId: z.number().int().positive(),
  taskId: z.number().int().positive(),
  description: z.string().trim().default(''),
});

// ---------- Helpers ----------
const SELECT_ENTRY = `
  SELECT te.id, te.userId, te.taskId, te.description, te.startTime, te.endTime, te.timesheetId,
         t.name AS taskName, p.id AS projectId, p.name AS projectName,
         CASE WHEN te.endTime IS NULL THEN NULL
              ELSE ROUND((julianday(te.endTime) - julianday(te.startTime)) * 24, 2)
         END AS hours
  FROM timeEntries te
  JOIN tasks t ON t.id = te.taskId
  JOIN projects p ON p.id = t.projectId`;

const getEntry = (id: number) => db.prepare(`${SELECT_ENTRY} WHERE te.id = ?`).get(id);

type RawEntry = {
  id: number; userId: number; taskId: number;
  startTime: string; endTime: string | null;
  timesheetId: number | null; sheetStatus: string | null;
};

const findRaw = (id: number) =>
  db
    .prepare(
      `SELECT te.*, ts.status AS sheetStatus
       FROM timeEntries te LEFT JOIN timesheets ts ON ts.id = te.timesheetId
       WHERE te.id = ?`
    )
    .get(id) as RawEntry | undefined;

const isLocked = (status: string | null) => status === 'submitted' || status === 'approved';

const exists = (table: 'users' | 'tasks', id: number): boolean =>
  db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id) !== undefined;

const hasRunningTimer = (userId: number, exceptId = 0): boolean =>
  db
    .prepare('SELECT 1 FROM timeEntries WHERE userId = ? AND endTime IS NULL AND id != ?')
    .get(userId, exceptId) !== undefined;

// Monday (YYYY-MM-DD, UTC) of the week that contains the given ISO date-time
function weekStartOf(iso: string): string {
  const d = new Date(iso);
  const day = d.getUTCDay(); // 0 = Sunday
  const monday = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + (day === 0 ? -6 : 1 - day))
  );
  return monday.toISOString().slice(0, 10);
}

function getOrCreateTimesheet(userId: number, startIso: string): { id: number; status: string } {
  const weekStart = weekStartOf(startIso);
  db.prepare('INSERT OR IGNORE INTO timesheets (userId, weekStart) VALUES (?, ?)').run(
    userId,
    weekStart
  );
  return db
    .prepare('SELECT id, status FROM timesheets WHERE userId = ? AND weekStart = ?')
    .get(userId, weekStart) as { id: number; status: string };
}

const parseId = (value: unknown): number | null => {
  const id = Number(value);
  return Number.isInteger(id) ? id : null;
};

const qs = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

const validationError = (res: Response, error: z.ZodError) =>
  res.status(400).json({ error: 'Validation failed', details: error.flatten().fieldErrors });

// ---------- Routes ----------

// GET /api/time-entries?userId=4&taskId=2&from=2026-11-01&to=2026-11-30
router.get('/', (req: Request, res: Response) => {
  const where: string[] = [];
  const params: (string | number)[] = [];

  const userId = qs(req.query.userId);
  const taskId = qs(req.query.taskId);
  const from = qs(req.query.from);
  const to = qs(req.query.to);

  if (userId) { where.push('te.userId = ?'); params.push(Number(userId)); }
  if (taskId) { where.push('te.taskId = ?'); params.push(Number(taskId)); }
  if (from) { where.push('date(te.startTime) >= ?'); params.push(from); }
  if (to) { where.push('date(te.startTime) <= ?'); params.push(to); }

  const sql = `${SELECT_ENTRY}
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY te.startTime DESC LIMIT 500`;
  res.json(db.prepare(sql).all(...params));
});

// GET /api/time-entries/running?userId=4  -> the user's running timer (or 404)
// (must be defined before '/:id')
router.get('/running', (req: Request, res: Response) => {
  const userId = parseId(req.query.userId);
  if (userId === null) { res.status(400).json({ error: 'userId query parameter is required' }); return; }

  const entry = db
    .prepare(`${SELECT_ENTRY} WHERE te.userId = ? AND te.endTime IS NULL`)
    .get(userId);
  if (!entry) { res.status(404).json({ error: 'No running timer' }); return; }
  res.json(entry);
});

// GET /api/time-entries/:id
router.get('/:id', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }
  const entry = getEntry(id);
  if (!entry) { res.status(404).json({ error: 'Time entry not found' }); return; }
  res.json(entry);
});

// POST /api/time-entries/start  { userId, taskId, description }
router.post('/start', (req: Request, res: Response) => {
  const parsed = startSchema.safeParse(req.body);
  if (!parsed.success) { validationError(res, parsed.error); return; }
  const { userId, taskId, description } = parsed.data;

  if (!exists('users', userId)) { res.status(400).json({ error: 'User does not exist' }); return; }
  if (!exists('tasks', taskId)) { res.status(400).json({ error: 'Task does not exist' }); return; }
  if (hasRunningTimer(userId)) {
    res.status(409).json({ error: 'This user already has a running timer. Stop it first.' });
    return;
  }

  const startTime = new Date().toISOString();
  const sheet = getOrCreateTimesheet(userId, startTime);
  if (isLocked(sheet.status)) {
    res.status(409).json({ error: `This week's timesheet is already ${sheet.status}` });
    return;
  }

  const result = db
    .prepare(
      `INSERT INTO timeEntries (userId, taskId, description, startTime, endTime, timesheetId)
       VALUES (?, ?, ?, ?, NULL, ?)`
    )
    .run(userId, taskId, description, startTime, sheet.id);
  res.status(201).json(getEntry(Number(result.lastInsertRowid)));
});

// POST /api/time-entries/:id/stop
router.post('/:id/stop', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }

  const entry = findRaw(id);
  if (!entry) { res.status(404).json({ error: 'Time entry not found' }); return; }
  if (entry.endTime !== null) { res.status(409).json({ error: 'This timer is already stopped' }); return; }
  if (isLocked(entry.sheetStatus)) {
    res.status(409).json({ error: `Timesheet is already ${entry.sheetStatus}` });
    return;
  }

  db.prepare('UPDATE timeEntries SET endTime = ? WHERE id = ?').run(new Date().toISOString(), id);
  res.json(getEntry(id));
});

// POST /api/time-entries  (manual entry)
router.post('/', (req: Request, res: Response) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) { validationError(res, parsed.error); return; }
  const { userId, taskId, description, startTime, endTime } = parsed.data;

  if (!exists('users', userId)) { res.status(400).json({ error: 'User does not exist' }); return; }
  if (!exists('tasks', taskId)) { res.status(400).json({ error: 'Task does not exist' }); return; }
  if (endTime === null && hasRunningTimer(userId)) {
    res.status(409).json({ error: 'This user already has a running timer' });
    return;
  }

  const sheet = getOrCreateTimesheet(userId, startTime);
  if (isLocked(sheet.status)) {
    res.status(409).json({ error: `That week's timesheet is already ${sheet.status}` });
    return;
  }

  const result = db
    .prepare(
      `INSERT INTO timeEntries (userId, taskId, description, startTime, endTime, timesheetId)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(userId, taskId, description, startTime, endTime, sheet.id);
  res.status(201).json(getEntry(Number(result.lastInsertRowid)));
});

// PUT /api/time-entries/:id
router.put('/:id', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }

  const existing = findRaw(id);
  if (!existing) { res.status(404).json({ error: 'Time entry not found' }); return; }
  if (isLocked(existing.sheetStatus)) {
    res.status(409).json({ error: `Timesheet is already ${existing.sheetStatus}` });
    return;
  }

  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) { validationError(res, parsed.error); return; }
  const { taskId, description, startTime, endTime } = parsed.data;

  if (!exists('tasks', taskId)) { res.status(400).json({ error: 'Task does not exist' }); return; }
  if (endTime === null && hasRunningTimer(existing.userId, id)) {
    res.status(409).json({ error: 'This user already has another running timer' });
    return;
  }

  // The start time may have moved into another week
  const sheet = getOrCreateTimesheet(existing.userId, startTime);
  if (isLocked(sheet.status)) {
    res.status(409).json({ error: `That week's timesheet is already ${sheet.status}` });
    return;
  }

  db.prepare(
    `UPDATE timeEntries
     SET taskId = ?, description = ?, startTime = ?, endTime = ?, timesheetId = ?
     WHERE id = ?`
  ).run(taskId, description, startTime, endTime, sheet.id, id);
  res.json(getEntry(id));
});

// DELETE /api/time-entries/:id
router.delete('/:id', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }

  const existing = findRaw(id);
  if (!existing) { res.status(404).json({ error: 'Time entry not found' }); return; }
  if (isLocked(existing.sheetStatus)) {
    res.status(409).json({ error: `Timesheet is already ${existing.sheetStatus}` });
    return;
  }

  db.prepare('DELETE FROM timeEntries WHERE id = ?').run(id);
  res.status(204).send();
});

export default router;