/**
 * Passwords in the app, offered only when the build says so. Off for now: people sign in with a
 * code sent to their email, and big steps (deleting the account, turning off two-step sign-in, a
 * new phone for encrypted chats) are confirmed with an emailed code too.
 * Build with EXPO_PUBLIC_PASSWORD_SIGN_IN=on to bring every password box back.
 */
export const PASSWORDS_ON = process.env.EXPO_PUBLIC_PASSWORD_SIGN_IN === "on";

/** What confirms a big step: the password, or the code from the email. */
export function confirmWith(password: string, emailCode: string) {
  return PASSWORDS_ON ? { password } : { emailCode };
}

/** What's missing before a big step can be confirmed, or null when it's ready to send. */
export function confirmProblem(password: string, emailCode: string): string | null {
  if (PASSWORDS_ON) return password ? null : "Enter your password first.";
  return /^\d{4}$/.test(emailCode) ? null : "Enter the 4-digit code from your email.";
}
