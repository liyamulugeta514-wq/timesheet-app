import { faker } from '@faker-js/faker';
import { db, initDatabase } from './database';
import type { UserRole, TimesheetStatus } from './types';

faker.seed(42); // same fake data every run (remove this line for random data)

const DAY_MS = 24 * 60 * 60 * 1000;

const toDateStr = (d: Date): string => d.toISOString().slice(0, 10);

// Returns the Monday (00:00 UTC) of the week that contains the given date
function getMonday(d: Date): Date {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = date.getUTCDay(); // 0 = Sunday
  date.setUTCDate(date.getUTCDate() + (day === 0 ? -6 : 1 - day));
  return date;
}

const TASK_NAMES = [
  'Design', 'Development', 'Code review', 'Testing',
  'Meetings', 'Documentation', 'Bug fixing', 'Planning',
];

function seed(): void {
  initDatabase();

  const run = db.transaction(() => {
    // 1. Clear old data (children first) and reset the id counters
    db.exec(`
      DELETE FROM timeEntries;
      DELETE FROM timesheets;
      DELETE FROM tasks;
      DELETE FROM projects;
      DELETE FROM users;
      DELETE FROM sqlite_sequence;
    `);

    // 2. Users
    const insertUser = db.prepare(
      'INSERT INTO users (name, email, role, createdAt) VALUES (?, ?, ?, ?)'
    );
    let userCounter = 0;
    const addUser = (role: UserRole): number => {
      userCounter++;
      const first = faker.person.firstName();
      const last = faker.person.lastName();
      const email = `${first}.${last}${userCounter}@example.com`
        .toLowerCase()
        .replace(/[^a-z0-9.@]/g, '');
      const createdAt = faker.date.past({ years: 1 }).toISOString();
      return Number(insertUser.run(`${first} ${last}`, email, role, createdAt).lastInsertRowid);
    };

    addUser('admin');
    const managerIds = [addUser('manager'), addUser('manager')];
    const employeeIds = Array.from({ length: 8 }, () => addUser('employee'));

    // 3. Projects and tasks
    const insertProject = db.prepare(
      'INSERT INTO projects (name, client, hourlyRate, isActive, createdAt) VALUES (?, ?, ?, ?, ?)'
    );
    const insertTask = db.prepare(
      'INSERT INTO tasks (projectId, name, isBillable) VALUES (?, ?, ?)'
    );
    const taskIds: number[] = [];

    for (let i = 0; i < 5; i++) {
      const projectId = Number(
        insertProject.run(
          faker.commerce.productName(),
          faker.company.name(),
          faker.number.int({ min: 40, max: 150 }),
          i === 4 ? 0 : 1, // last project is inactive
          faker.date.past({ years: 1 }).toISOString()
        ).lastInsertRowid
      );
      const names = faker.helpers.arrayElements(TASK_NAMES, faker.number.int({ min: 3, max: 5 }));
      for (const name of names) {
        const isBillable = name === 'Meetings' ? 0 : 1;
        taskIds.push(Number(insertTask.run(projectId, name, isBillable).lastInsertRowid));
      }
    }

    // 4. Timesheets and time entries for the last 4 weeks
    const insertTimesheet = db.prepare(
      `INSERT INTO timesheets (userId, weekStart, status, submittedAt, reviewedBy)
       VALUES (?, ?, ?, ?, ?)`
    );
    const insertEntry = db.prepare(
      `INSERT INTO timeEntries (userId, taskId, description, startTime, endTime, timesheetId)
       VALUES (?, ?, ?, ?, ?, ?)`
    );

    const now = new Date();
    const today = toDateStr(now);
    const thisMonday = getMonday(now);
    const currentTimesheetByUser = new Map<number, number>();

    for (const userId of employeeIds) {
      for (let weeksAgo = 0; weeksAgo < 4; weeksAgo++) {
        const monday = new Date(thisMonday.getTime() - weeksAgo * 7 * DAY_MS);

        let status: TimesheetStatus;
        if (weeksAgo === 0) status = 'draft';
        else if (weeksAgo === 1) status = 'submitted';
        else status = faker.helpers.weightedArrayElement<TimesheetStatus>([
          { weight: 9, value: 'approved' },
          { weight: 1, value: 'rejected' },
        ]);

        const submittedAt =
          status === 'draft'
            ? null
            : new Date(monday.getTime() + 4 * DAY_MS + 17.5 * 3600 * 1000).toISOString();
        const reviewedBy =
          status === 'approved' || status === 'rejected'
            ? faker.helpers.arrayElement(managerIds)
            : null;

        const timesheetId = Number(
          insertTimesheet.run(userId, toDateStr(monday), status, submittedAt, reviewedBy)
            .lastInsertRowid
        );
        if (weeksAgo === 0) currentTimesheetByUser.set(userId, timesheetId);

        // Monday to Friday, only days before today
        for (let d = 0; d < 5; d++) {
          const day = new Date(monday.getTime() + d * DAY_MS);
          if (toDateStr(day) >= today) continue;
          if (faker.number.int({ min: 1, max: 100 }) <= 8) continue; // occasional day off

          let cursor = 8 * 60 + faker.number.int({ min: 0, max: 60 }); // minutes after midnight
          const blocks = faker.number.int({ min: 2, max: 4 });

          for (let b = 0; b < blocks; b++) {
            const duration = faker.helpers.arrayElement([30, 45, 60, 90, 120, 150]);
            if (cursor + duration > 18 * 60) break;

            const start = new Date(day.getTime() + cursor * 60_000);
            const end = new Date(start.getTime() + duration * 60_000);

            insertEntry.run(
              userId,
              faker.helpers.arrayElement(taskIds),
              faker.lorem.words({ min: 3, max: 6 }),
              start.toISOString(),
              end.toISOString(),
              timesheetId
            );
            cursor += duration + faker.helpers.arrayElement([0, 15, 30]);
          }
        }
      }
    }

    // 5. One running timer (endTime = NULL) so the "stop timer" feature can be tested
    const firstEmployee = employeeIds[0];
    insertEntry.run(
      firstEmployee,
      taskIds[0],
      'Running timer example',
      new Date(now.getTime() - 40 * 60_000).toISOString(),
      null,
      currentTimesheetByUser.get(firstEmployee)!
    );
  });

  run();

  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  console.log('Seed complete:');
  for (const t of ['users', 'projects', 'tasks', 'timesheets', 'timeEntries']) {
    console.log(`  ${t}: ${count(t)}`);
  }
}

seed();