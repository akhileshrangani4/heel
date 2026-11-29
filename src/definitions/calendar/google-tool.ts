import { z } from "zod";
import { type ToolRow, toolRow } from "../tool-table.ts";
import type { CalendarEvent, GoogleCalendarClient } from "./google-client.ts";

/**
 * What the Google Calendar tools share: their box, argument types, and how
 * an event's times, attendees and calendar are read and shown.
 */

export interface CalendarBox {
  client: GoogleCalendarClient;
  /** The primary calendar's id: the account's address. */
  address: string;
}

export type CalendarTool = ToolRow<CalendarBox>;
export const calendarTool = toolRow<CalendarBox>();

export const CalendarId = z
  .string()
  .regex(/^[^\s/]{1,256}$/, "expected a calendar id")
  .default("primary");
export const EventId = z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/, "expected an event id");

/** A time: a date-time with an offset or a time zone, or an all-day date. */
export const When = z.union([
  z.strictObject({
    date_time: z.iso.datetime({ offset: true }),
    time_zone: z.string().max(64).optional(),
  }),
  z.strictObject({ date: z.iso.date() }),
]);
export type WhenInput = z.output<typeof When>;

export const Text = z.string().max(8_000);

export function toGoogleTime(when: WhenInput) {
  return "date" in when
    ? { date: when.date }
    : {
        dateTime: when.date_time,
        ...(when.time_zone === undefined ? {} : { timeZone: when.time_zone }),
      };
}

export function attendeeEmails(event: CalendarEvent): string[] {
  return event.attendees
    .map((a) => a.email?.toLowerCase())
    .filter((e): e is string => e !== undefined && e !== "");
}

export function resolve(box: CalendarBox, calendarId: string): string {
  return calendarId === "primary" ? box.address : calendarId.toLowerCase();
}

/** An event as the agent reads it. */
export function shown(event: CalendarEvent) {
  return {
    id: event.id,
    status: event.status ?? null,
    summary: event.summary ?? null,
    description: event.description ?? null,
    location: event.location ?? null,
    start: event.start ?? null,
    end: event.end ?? null,
    organizer: event.organizer?.email ?? null,
    attendees: event.attendees.map((a) => ({
      email: a.email ?? null,
      response: a.responseStatus ?? null,
    })),
    link: event.htmlLink ?? null,
  };
}

export const Notify = z
  .boolean()
  .default(true)
  .describe("Whether Google emails the attendees. Rules see the attendees either way.");

export const created = async (_box: CalendarBox, event: unknown) => shown(event as CalendarEvent);
