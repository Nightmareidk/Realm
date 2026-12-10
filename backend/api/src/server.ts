import { loadConfig } from "@realm/server-core";
import { buildApp } from "./app";
import { createDeps } from "./deps";
import { attachGateway, type Gateway } from "./gateway/gateway";
import { AccountService } from "./modules/account/service";
import { BanService } from "./modules/admin/bans";
import { SocialService } from "./modules/social/service";
import { MessagesService } from "./modules/spaces/messages";

const config = loadConfig();
const deps = await createDeps(config);
const app = await buildApp(deps);

// Without Redis there's no way to hear the API from another process, so in single-process
// development the realtime gateway rides on the API's own server at /gateway. With Redis it runs
// on its own (gateway-main.ts), so socket load never slows the API.
const gateway: Gateway | null = config.REDIS_URL ? null : attachGateway(app.server, deps);

/**
 * Stops taking requests, lets the ones in flight finish, closes the database and Redis, then
 * exits. If that hangs, it gives up after ten seconds rather than leaving a half-dead process
 * behind (the process manager starts a fresh one).
 */
let stopping = false;
const shutdown = async (reason: string, code: number) => {
  if (stopping) return;
  stopping = true;
  app.log.info({ reason }, "shutting down");
  const force = setTimeout(() => {
    app.log.error("shutdown timed out; exiting");
    process.exit(code || 1);
  }, 10_000);
  force.unref();
  try {
    await gateway?.close();
    await app.close();
    await deps.close();
  } catch (err) {
    app.log.error({ err }, "error while shutting down");
    code ||= 1;
  }
  process.exit(code);
};
process.on("SIGINT", () => void shutdown("SIGINT", 0));
process.on("SIGTERM", () => void shutdown("SIGTERM", 0));

// Anything that escapes every handler leaves the process in an unknown state: log it, shut down
// cleanly, and let the process manager restart the API.
process.on("unhandledRejection", (err) => {
  app.log.fatal({ err }, "unhandled promise rejection");
  void shutdown("unhandledRejection", 1);
});
process.on("uncaughtException", (err) => {
  app.log.fatal({ err }, "uncaught exception");
  void shutdown("uncaughtException", 1);
});

// Accounts whose 30 days to change their mind are up get deleted: now, then every hour.
const account = new AccountService(deps);
const sweep = () =>
  account.sweepDeletions().catch((err) => app.log.error({ err }, "deletion sweep failed"));
void sweep();
setInterval(sweep, 60 * 60 * 1000).unref();

// Bans whose time is up end: now, then every minute.
const bans = new BanService(deps);
const endBans = () => bans.sweep().catch((err) => app.log.error({ err }, "ban sweep failed"));
void endBans();
setInterval(endBans, 60 * 1000).unref();

// Disappearing messages whose time is up are deleted: now, then every minute.
const chats = new MessagesService(deps);
const sweepMessages = async () => {
  try {
    // A busy minute takes a few rounds, not all night.
    for (let i = 0; i < 20 && (await chats.sweepExpired()) > 0; i++);
  } catch (err) {
    app.log.error({ err }, "disappearing messages sweep failed");
  }
};
void sweepMessages();
setInterval(sweepMessages, 60 * 1000).unref();

// Time capsules whose moment has come are announced: now, then every minute.
const social = new SocialService(deps);
const openCapsules = () =>
  social.openCapsules().catch((err) => app.log.error({ err }, "time capsule sweep failed"));
void openCapsules();
setInterval(openCapsules, 60 * 1000).unref();

try {
  const host = config.REALM_API_HOST ?? (config.isProduction ? "0.0.0.0" : "127.0.0.1");
  await app.listen({ port: config.REALM_API_PORT, host });
} catch (err) {
  app.log.fatal({ err }, "couldn't start the API");
  await deps.close().catch(() => {});
  process.exit(1);
}
