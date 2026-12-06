import { integer, pgTable, text } from 'drizzle-orm/pg-core';

export const teams = pgTable('teams', { id: integer().primaryKey(), name: text().notNull() });
export const staff = pgTable('staff', { teamId: integer('team_id').references(() => teams.id) });
