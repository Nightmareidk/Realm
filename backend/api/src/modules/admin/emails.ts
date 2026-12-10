import { brandedMail, formatWhen, type Mail } from "@realm/server-core";

// What someone is told by email when Realm's staff act on their account.

export function warningEmail(o: { to: string; rule: string; message: string | null }): Mail {
  return brandedMail(o.to, "A warning about your Realm account", {
    preheader: `It's about: ${o.rule}.`,
    heading: "You got a warning",
    intro: [
      "Something on your account broke Realm's rules. Your account still works as normal.",
      ...(o.message ? [o.message] : []),
    ],
    details: [{ label: "What it was", value: o.rule }],
    outro: ["If it happens again, your account may be banned for a while, or for good."],
    reason: "You got this because Realm's staff gave this account a warning.",
  });
}

export function banEmail(o: {
  to: string;
  rule: string;
  message: string | null;
  until: Date | null;
}): Mail {
  return brandedMail(o.to, "Your Realm account is banned", {
    preheader: `It's about: ${o.rule}.`,
    heading: o.until ? "Your account is banned for a while" : "Your account is banned",
    intro: [
      "Your account broke Realm's rules. Nobody can see it, and you can't sign in. Nothing was deleted.",
      ...(o.message ? [o.message] : []),
    ],
    details: [
      { label: "What it was", value: o.rule },
      { label: "Ends", value: o.until ? formatWhen(o.until) : "It has no end date" },
    ],
    outro: ["Think it's a mistake? Sign in to Realm and you'll see a place to appeal."],
    reason: "You got this because Realm's staff banned this account.",
  });
}

export function unbanEmail(o: { to: string; answer: string | null }): Mail {
  return brandedMail(o.to, "Your Realm account is back", {
    preheader: "The ban is over. Everything is as you left it.",
    heading: "Your account is back",
    intro: [
      "The ban on your account is over. Everything is as you left it.",
      ...(o.answer ? [o.answer] : []),
    ],
    button: { label: "Sign in", href: "/login", last: true },
    reason: "You got this because a ban on this account ended.",
  });
}

export function appealRejectedEmail(o: { to: string; answer: string | null }): Mail {
  return brandedMail(o.to, "About your appeal to Realm", {
    preheader: "We looked again, and the decision stays.",
    heading: "The decision stays",
    intro: [
      "Someone on Realm's staff looked at your appeal. The decision stays as it was.",
      ...(o.answer ? [o.answer] : []),
    ],
    reason: "You got this because you appealed a decision about your account.",
  });
}

export function wipeEmail(o: { to: string; when: Date }): Mail {
  return brandedMail(o.to, "Your Realm account will be deleted", {
    preheader: "It will be deleted for good.",
    heading: "Your account will be deleted",
    intro: [
      "Realm's staff have decided to delete your account for breaking Realm's rules. Everything you posted goes with it.",
    ],
    details: [{ label: "Deleted on", value: formatWhen(o.when) }],
    outro: ["Think it's a mistake? Sign in to Realm before then and you'll see a place to appeal."],
    reason: "You got this because Realm's staff decided to delete this account.",
  });
}
