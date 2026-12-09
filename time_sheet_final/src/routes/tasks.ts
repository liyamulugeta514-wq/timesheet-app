import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../database';

const router = Router();

const taskUpdateSchema = z.object({
  name: z.string().trim().min(2, 'Name must have at least 2 characters'),
  isBillable: z.boolean(),
});

type TaskRow = { id: number; projectId: number; name: string; isBillable: number };
const toTask = (r: TaskRow) => ({ ...r, isBillable: r.isBillable === 1 });

// PUT /api/tasks/:id
router.put('/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(400).json({ error: 'Invalid id' }); return; }

  const parsed = taskUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }
  const { name, isBillable } = parsed.data;
  const result = db
    .prepare('UPDATE tasks SET name = ?, isBillable = ? WHERE id = ?')
    .run(name, isBillable ? 1 : 0, id);
  if (result.changes === 0) { res.status(404).json({ error: 'Task not found' }); return; }

  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow;
  res.json(toTask(task));
});

// DELETE /api/tasks/:id
router.delete('/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(400).json({ error: 'Invalid id' }); return; }

  const result = db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  if (result.changes === 0) { res.status(404).json({ error: 'Task not found' }); return; }
  res.status(204).send();
});

export default router;