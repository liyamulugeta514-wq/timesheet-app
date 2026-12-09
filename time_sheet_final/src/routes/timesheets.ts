import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../database';

const router = Router();

type SheetRow = {
  id: number; 
  userId: number;
  weekStart: string;
  status: 'draft' | 'submitted' | 'approved' | 'rejected';
  submittedAt: string | null;
  reviewedBy: number | null;
};

const reviewSchema = z.object({ reviewerId: z.number().int().positive() });

// Hours of one time entry, calculated by SQLite from the two timestamps
const HOURS = '(julianday(te.endTime) - julianday(te.startTime)) * 24';

const SELECT_SHEET = `
  SELECT ts.id, ts.userId, u.name AS userName, ts.weekStart, ts.status,
         ts.submittedAt, ts.reviewedBy, r.name AS reviewerName,
         COUNT(te.id) AS entryCount,
         ROUND(COALESCE(SUM(CASE WHEN te.endTime IS NOT NULL THEN ${HOURS} END), 0), 2) AS totalHours
  FROM timesheets ts
  JOIN users u ON u.id = ts.userId
  LEFT JOIN users r ON r.id = ts.reviewedBy
  LEFT JOIN timeEntries te ON te.timesheetId = ts.id`;

const getSheet = (id: number) =>
  db.prepare(`${SELECT_SHEET} WHERE ts.id = ? GROUP BY ts.id`).get(id);

const findRaw = (id: number) =>
  db.prepare('SELECT * FROM timesheets WHERE id = ?').get(id) as SheetRow | undefined;

const parseId = (value: unknown): number | null => {
  const id = Number(value);
  return Number.isInteger(id) ? id : null;
};

const qs = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

// GET /api/timesheets?userId=4&status=submitted&weekStart=2026-11-16
router.get('/', (req: Request, res: Response) => {
  const where: string[] = [];
  const params: (string | number)[] = [];

  const userId = qs(req.query.userId);
  const status = qs(req.query.status);
  const weekStart = qs(req.query.weekStart);

  if (userId) { where.push('ts.userId = ?'); params.push(Number(userId)); }
  if (status) { where.push('ts.status = ?'); params.push(status); }
  if (weekStart) { where.push('ts.weekStart = ?'); params.push(weekStart); }

  const sql = `${SELECT_SHEET}
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    GROUP BY ts.id
    ORDER BY ts.weekStart DESC, u.name`;
  res.json(db.prepare(sql).all(...params));
});

// GET /api/timesheets/:id  -> timesheet + entries + billing summary
router.get('/:id', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }

  const sheet = getSheet(id);
  if (!sheet) { res.status(404).json({ error: 'Timesheet not found' }); return; }

  const entries = db
    .prepare(
      `SELECT te.id, te.taskId, t.name AS taskName, p.name AS projectName,
              t.isBillable = 1 AS isBillable, te.description, te.startTime, te.endTime,
              CASE WHEN te.endTime IS NULL THEN NULL ELSE ROUND(${HOURS}, 2) END AS hours
       FROM timeEntries te
       JOIN tasks t ON t.id = te.taskId
       JOIN projects p ON p.id = t.projectId
       WHERE te.timesheetId = ?
       ORDER BY te.startTime`
    )
    .all(id) as { isBillable: number }[];

  const summary = db
    .prepare(
      `SELECT ROUND(COALESCE(SUM(CASE WHEN t.isBillable = 1 THEN ${HOURS} END), 0), 2) AS billableHours,
              ROUND(COALESCE(SUM(CASE WHEN t.isBillable = 1 THEN ${HOURS} * p.hourlyRate END), 0), 2) AS billableAmount
       FROM timeEntries te
       JOIN tasks t ON t.id = te.taskId
       JOIN projects p ON p.id = t.projectId
              WHERE te.timesheetId = ? AND te.endTime IS NOT NULL`
    )
    .get(id) as { billableHours: number; billableAmount: number };

  res.json({
    ...sheet,
    ...summary,
    entries: entries.map((e) => ({ ...e, isBillable: e.isBillable === 1 })),
  });
});

// POST /api/timesheets/:id/submit
router.post('/:id/submit', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }

  const sheet = findRaw(id);
  if (!sheet) { res.status(404).json({ error: 'Timesheet not found' }); return; }

  if (sheet.status !== 'draft' && sheet.status !== 'rejected') {
    res.status(409).json({ error: `A ${sheet.status} timesheet cannot be submitted` });
    return;
  }

  const running = db
    .prepare('SELECT 1 FROM timeEntries WHERE timesheetId = ? AND endTime IS NULL')
    .get(id);
  if (running) {
    res.status(409).json({ error: 'Stop the running timer before submitting' });
    return;
  }

  const { n } = db
    .prepare('SELECT COUNT(*) AS n FROM timeEntries WHERE timesheetId = ?')
    .get(id) as { n: number };
  if (n === 0) {
    res.status(409).json({ error: 'Cannot submit an empty timesheet' });
    return;
  }

  db.prepare(
    "UPDATE timesheets SET status = 'submitted', submittedAt = ?, reviewedBy = NULL WHERE id = ?"
  ).run(new Date().toISOString(), id);
  res.json(getSheet(id));
});

// Shared logic for approve and reject
const review =
  (newStatus: 'approved' | 'rejected') =>
  (req: Request, res: Response): void => {
    const id = parseId(req.params.id);
    if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }

    const parsed = reviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { reviewerId } = parsed.data;

    const sheet = findRaw(id);
    if (!sheet) { res.status(404).json({ error: 'Timesheet not found' }); return; }
    if (sheet.status !== 'submitted') {
      res.status(409).json({ error: `Only submitted timesheets can be reviewed (this one is ${sheet.status})` });
      return;
    }

    const reviewer = db
      .prepare('SELECT id, role FROM users WHERE id = ?')
      .get(reviewerId) as { id: number; role: string } | undefined;
    if (!reviewer) { res.status(400).json({ error: 'Reviewer does not exist' }); return; }
    if (reviewer.role !== 'manager' && reviewer.role !== 'admin') {
      res.status(403).json({ error: 'Only managers and admins can review timesheets' });
      return;
    }
    if (reviewer.id === sheet.userId) {
      res.status(403).json({ error: 'You cannot review your own timesheet' });
      return;
    }

    db.prepare('UPDATE timesheets SET status = ?, reviewedBy = ? WHERE id = ?').run(
      newStatus,
      reviewerId,
      id
    );
    res.json(getSheet(id));
  };

// POST /api/timesheets/:id/approve   { reviewerId }
router.post('/:id/approve', review('approved'));

// POST /api/timesheets/:id/reject    { reviewerId }
router.post('/:id/reject', review('rejected'));

export default router;