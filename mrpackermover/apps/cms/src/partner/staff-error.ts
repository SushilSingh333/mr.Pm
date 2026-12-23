import { APIError } from 'payload';

/**
 * A save the CMS refuses, with the reason staff need to put it right. Payload hides a plain
 * Error's message ("Something went wrong") because it counts as a server fault, so these go
 * out as a 400 with the message shown on the form.
 */
export class StaffError extends APIError {
  constructor(message: string) {
    super(message, 400, undefined, true);
  }
}
