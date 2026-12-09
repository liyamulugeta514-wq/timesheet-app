import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../database';
import type { User } from '../types';

const router = Router();

// Validation rules for creating / updating a user
const userSchema = z.object({
  name: z.string().trim().min(2, 'Name must have at least 2 characters'),
  email: z.string().trim().email('Invalid email'),
  role: z.enum(['employee', 'manager', 'admin']),
});

const errorCode = (err: unknown): string | undefined =>
  (err as { code?: string }).code;

// GET /api/users            -> all users
// GET /api/users?role=manager -> only managers
router.get('/', (req: Request, res: Response) => {
  const role = req.query.role;
  const users =
    typeof role === 'string'
      ? db.prepare('SELECT * FROM users WHERE role = ? ORDER BY name').all(role)
      : db.prepare('SELECT * FROM users ORDER BY name').all();
  res.json(users as User[]);
});

// GET /api/users/:id
router.get('/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Invalid id' });
    return;
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as User | undefined;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  res.json(user);
});

// POST /api/users
router.post('/', (req: Request, res: Response) => {
  const parsed = userSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }
  const { name, email, role } = parsed.data;
  try {
    const result = db
      .prepare('INSERT INTO users (name, email, role) VALUES (?, ?, ?)')
      .run(name, email, role);
    const created = db.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json(created);
  } catch (err) {
    if (errorCode(err) === 'SQLITE_CONSTRAINT_UNIQUE') {
      res.status(409).json({ error: 'A user with this email already exists' });
      return;
    }
    throw err;
  }
});

// PUT /api/users/:id
router.put('/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Invalid id' });
    return;
  }
  const parsed = userSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }
  const { name, email, role } = parsed.data;
  try {
    const result = db
      .prepare('UPDATE users SET name = ?, email = ?, role = ? WHERE id = ?')
      .run(name, email, role, id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.json(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  } catch (err) {
    if (errorCode(err) === 'SQLITE_CONSTRAINT_UNIQUE') {
      res.status(409).json({ error: 'A user with this email already exists' });
      return;
    }
    throw err;
  }
});

// DELETE /api/users/:id
router.delete('/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Invalid id' });
    return;
  }
  try {
    const result = db.prepare('DELETE FROM users WHERE id = ?').run(id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.status(204).send();
  } catch (err) {
    if (errorCode(err) === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      res.status(409).json({ error: 'User is referenced by other records and cannot be deleted' });
      return;
    }
    throw err;
  }
});

export default router;