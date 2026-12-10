import { and, gt, isNull, or, schema } from "@realm/db";

const { messages } = schema;

/**
 * A message that's still there: not deleted, and (in a chat with disappearing messages) not past
 * its time. Its time counts from the moment it's up, even before the sweep has removed it.
 */
export const alive = () =>
  and(
    isNull(messages.deletedAt),
    or(isNull(messages.expiresAt), gt(messages.expiresAt, new Date())),
  );

/** The same, for a row already read. */
export const isAlive = (m: { deletedAt: Date | null; expiresAt: Date | null }) =>
  !m.deletedAt && (!m.expiresAt || m.expiresAt > new Date());
