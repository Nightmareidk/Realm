/**
 * For the course, remove after it. Run from backend/api:
 *
 *   pnpm course-demo seed     clean the Demo account's old test Spaces, then add the example
 *                             "Study Group" Space (needs COURSE_DEMO_MODE=on; safe to run again)
 *   pnpm course-demo remove   take the example Space and the demo people away again
 */
import { loadConfig } from "@realm/server-core";
import { removeCourseDemo, seedCourseDemo } from "./course-demo";
import { createDeps } from "./deps";

const say = (line: string) => process.stdout.write(`${line}\n`);
const command = process.argv[2];

const deps = await createDeps(loadConfig());
try {
  if (command === "seed") {
    const r = await seedCourseDemo(deps);
    say(
      r.cleaned.length
        ? `Cleaned old test Spaces: ${r.cleaned.join(", ")}`
        : "No old test Spaces left.",
    );
    say(
      `Space "${r.space}": ${r.members} members, ${r.messages} new messages, invite ${r.inviteCode}.`,
    );
  } else if (command === "remove") {
    const r = await removeCourseDemo(deps);
    say(
      `${r.spaceClosed ? "Closed the demo Space" : "No demo Space was open"}; removed ${r.peopleRemoved} demo people.`,
    );
  } else {
    say("Use: pnpm course-demo seed | remove");
    process.exitCode = 1;
  }
} catch (err) {
  say((err as Error).message);
  process.exitCode = 1;
} finally {
  await deps.close();
}
