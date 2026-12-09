import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../database';

const router = Router();

const projectSchema = z.object({
  name: z.string().trim().min(2, 'Name must have at least 2 characters'),
  client: z.string().trim().min(2, 'Client must have at least 2 characters'),
  hourlyRate: z.number().min(0, 'Hourly rate cannot be negative'),
  isActive: z.boolean().default(true),
});

const taskSchema = z.object({
  name: z.string().trim().min(2, 'Name must have at least 2 characters'),
  isBillable: z.boolean().default(true),
});

type ProjectRow = {
  id: number; name: string; client: string;
  hourlyRate: number; isActive: number; createdAt: string;
};
type TaskRow = { id: number; projectId: number; name: string; isBillable: number };

// SQLite stores booleans as 0/1, so we convert them for the client
const toProject = (r: ProjectRow) => ({ ...r, isActive: r.isActive === 1 });
const toTask = (r: TaskRow) => ({ ...r, isBillable: r.isBillable === 1 });

const parseId = (value: unknown): number | null => {
  const id = Number(value);
  return Number.isInteger(id) ? id : null;
};

const findProject = (id: number) =>
  db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined;

// GET /api/projects              -> all projects
// GET /api/projects?active=true  -> only active projects
router.get('/', (req: Request, res: Response) => {
  const onlyActive = req.query.active === 'true';
  const rows = db
    .prepare(`SELECT * FROM projects ${onlyActive ? 'WHERE isActive = 1' : ''} ORDER BY name`)
    .all() as ProjectRow[];
  res.json(rows.map(toProject));
});

// GET /api/projects/:id  -> project with its tasks
router.get('/:id', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }

  const project = findProject(id);
  if (!project) { res.status(404).json({ error: 'Project not found' }); return; }

  const tasks = db
    .prepare('SELECT * FROM tasks WHERE projectId = ? ORDER BY name')
    .all(id) as TaskRow[];
  res.json({ ...toProject(project), tasks: tasks.map(toTask) });
});

// POST /api/projects
router.post('/', (req: Request, res: Response) => {
  const parsed = projectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }
  const { name, client, hourlyRate, isActive } = parsed.data;
  const result = db
    .prepare('INSERT INTO projects (name, client, hourlyRate, isActive) VALUES (?, ?, ?, ?)')
    .run(name, client, hourlyRate, isActive ? 1 : 0);
  res.status(201).json(toProject(findProject(Number(result.lastInsertRowid))!));
});

// PUT /api/projects/:id
router.put('/:id', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }

  const parsed = projectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }
  const { name, client, hourlyRate, isActive } = parsed.data;
  const result = db
    .prepare('UPDATE projects SET name = ?, client = ?, hourlyRate = ?, isActive = ? WHERE id = ?')
    .run(name, client, hourlyRate, isActive ? 1 : 0, id);
  if (result.changes === 0) { res.status(404).json({ error: 'Project not found' }); return; }
  res.json(toProject(findProject(id)!));
});

// DELETE /api/projects/:id  (its tasks and their time entries are deleted too)
router.delete('/:id', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }

  const result = db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  if (result.changes === 0) { res.status(404).json({ error: 'Project not found' }); return; }
  res.status(204).send();
});

// GET /api/projects/:id/tasks
router.get('/:id/tasks', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }
  if (!findProject(id)) { res.status(404).json({ error: 'Project not found' }); return; }

  const tasks = db
    .prepare('SELECT * FROM tasks WHERE projectId = ? ORDER BY name')
    .all(id) as TaskRow[];
  res.json(tasks.map(toTask));
});

// POST /api/projects/:id/tasks
router.post('/:id/tasks', (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) { res.status(400).json({ error: 'Invalid id' }); return; }
  if (!findProject(id)) { res.status(404).json({ error: 'Project not found' }); return; }

  const parsed = taskSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }
  const { name, isBillable } = parsed.data;
  const result = db
    .prepare('INSERT INTO tasks (projectId, name, isBillable) VALUES (?, ?, ?)')
    .run(id, name, isBillable ? 1 : 0);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(result.lastInsertRowid) as TaskRow;
  res.status(201).json(toTask(task));
});

export default router;