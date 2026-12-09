import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { initDatabase } from './database';
import usersRouter from './routes/users';
import projectsRouter from './routes/projects';
import tasksRouter from './routes/tasks';
import timeEntriesRouter from './routes/timeEntries';
import timesheetsRouter from './routes/timesheets';
const app = express();
const PORT = 3000;

initDatabase(); // make sure the tables exist

app.use(cors());
app.use(express.json()); // lets us read JSON request bodies

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

app.use('/api/users', usersRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/tasks', tasksRouter);
app.use('/api/time-entries', timeEntriesRouter);
app.use('/api/timesheets', timesheetsRouter);
// Unknown URL
app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Not found' });
});

// Unexpected errors
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});