# Time Tracking and Timesheet System (backend)

Express + TypeScript + SQLite (built-in `node:sqlite`) API for tracking work time,
with weekly timesheets that employees submit and managers approve.

## Run it

Requires **Node.js 22.13 or newer** (uses the built-in `node:sqlite` module, so nothing needs to be compiled).

```bash
npm install
npm run seed   # creates timesheets.db and fills it with fake data (Faker)
npm run dev    # starts the API at http://localhost:3000
```

## Files

| File              | Purpose                                                    |
| ----------------- | ---------------------------------------------------------- |
| `src/types.ts`    | Basic types: User, Project, Task, TimeEntry, Timesheet     |
| `src/database.ts` | Creates the SQLite database and tables (`npm run db:init`) |
| `src/seed.ts`     | Generates fake data with Faker (`npm run seed`)            |
| `src/routes/*.ts` | Express routers                                            |
| `src/server.ts`   | Starts the server and mounts the routers                   |

## API

| Route                                                             | Description                                |
| ----------------------------------------------------------------- | ------------------------------------------ |
| `GET/POST /api/users`, `GET/PUT/DELETE /api/users/:id`            | Users                                      |
| `GET/POST /api/projects`, `GET/PUT/DELETE /api/projects/:id`      | Projects                                   |
| `GET/POST /api/projects/:id/tasks`, `PUT/DELETE /api/tasks/:id`   | Tasks                                      |
| `GET /api/time-entries?userId=&taskId=&from=&to=`                 | List entries                               |
| `POST /api/time-entries/start`, `POST /api/time-entries/:id/stop` | Start / stop timer                         |
| `GET /api/time-entries/running?userId=`                           | A user's running timer                     |
| `GET /api/timesheets`, `GET /api/timesheets/:id`                  | Timesheets with totals and billable amount |
| `POST /api/timesheets/:id/submit`                                 | Submit a week                              |
| `POST /api/timesheets/:id/approve`, `.../reject`                  | Manager review (`{ "reviewerId": 2 }`)     |

## Business rules

- A user can have only one running timer.
- Entries are attached automatically to that week's timesheet.
- Submitted and approved timesheets are locked.
- Only managers and admins can review, and never their own timesheet.
