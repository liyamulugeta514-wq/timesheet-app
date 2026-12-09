// ---------- Enums (allowed values) ----------
export type UserRole = 'employee' | 'manager' | 'admin';
export type TimesheetStatus = 'draft' | 'submitted' | 'approved' | 'rejected';

// ---------- Main entities (match the database tables) ----------
export interface User {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  createdAt: string; // ISO date string
}

export interface Project {
  id: number;
  name: string;
  client: string;
  hourlyRate: number;
  isActive: boolean;
  createdAt: string;
}

export interface Task {
  id: number;
  projectId: number;
  name: string;
  isBillable: boolean;
}

export interface TimeEntry {
  id: number;
  userId: number;
  taskId: number;
  description: string;
  startTime: string;       // ISO datetime
  endTime: string | null;  // null means the timer is still running
  timesheetId: number | null;
}

export interface Timesheet {
  id: number;
  userId: number;
  weekStart: string;       // ISO date of the Monday of that week
  status: TimesheetStatus;
  submittedAt: string | null;
  reviewedBy: number | null; // id of the manager who reviewed it
}

// ---------- Input types (what the client sends when creating things) ----------
export type NewUser = Omit<User, 'id' | 'createdAt'>;
export type NewProject = Omit<Project, 'id' | 'createdAt'>;
export type NewTask = Omit<Task, 'id'>;
export type NewTimeEntry = Omit<TimeEntry, 'id' | 'timesheetId'>;
export type NewTimesheet = Pick<Timesheet, 'userId' | 'weekStart'>;